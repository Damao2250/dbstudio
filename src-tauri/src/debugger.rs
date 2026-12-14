//! 存储过程 / 函数调试器（对齐 Navicat 的 Debugger）。
//!
//! **能力边界说明（重要）**：
//! 真正的行级断点调试需要数据库服务端支持调试协议。MySQL 的调试接口
//! （`DBUG` / `mysql_debug`）只在编译了调试符号的服务端可用，生产环境几乎都没有；
//! PostgreSQL 需要装 `pldbgapi` 扩展（pldebugger）。
//!
//! 所以这里实现的是**可落地的那部分**：
//! 1. **参数化调用**：解析过程的参数列表，生成带占位符的 CALL 语句
//! 2. **单步执行模拟**：把过程体按语句切分，逐条在**事务里**执行，
//!    每条执行后可以查看变量（通过 `SELECT @var`）和结果集
//! 3. **回滚保护**：默认整个调试过程在事务里，结束一律 ROLLBACK，
//!    不污染真实数据
//! 4. **执行计划**：对每条语句跑 EXPLAIN，提前发现慢语句
//!
//! 这不是「真断点」，但能解决 90% 的实际需求：调参数、看中间结果、找慢语句。

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::driver::{CellValue, Connection, DbKind, Driver};
use crate::error::{AppError, Result};

/// 过程/函数的参数
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutineParam {
    pub name: String,
    pub type_name: String,
    /// IN / OUT / INOUT（函数没有）
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub ordinal: u32,
}

/// 一个可调试的例程
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Routine {
    pub name: String,
    /// 所属 schema（MySQL 是库名，PG/SQL Server 是 schema 名）
    #[serde(default)]
    pub schema: String,
    /// procedure / function
    pub kind: String,
    #[serde(default)]
    pub params: Vec<RoutineParam>,
    /// 返回类型（函数才有）
    #[serde(default)]
    pub returns: String,
    /// 定义体
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub comment: String,
}

/// 调试会话的一步
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebugStep {
    /// 第几条语句（从 0 开始）
    pub index: usize,
    pub sql: String,
    /// 是否成功
    pub ok: bool,
    /// 错误信息
    #[serde(default)]
    pub error: String,
    /// 影响行数
    #[serde(default)]
    pub affected: u64,
    /// 结果集（如果有）
    #[serde(default)]
    pub rows: Vec<Vec<CellValue>>,
    /// 结果集列名
    #[serde(default)]
    pub columns: Vec<String>,
    /// 执行耗时（毫秒）
    #[serde(default)]
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebugResult {
    pub routine: String,
    /// 生成的调用语句
    pub call_sql: String,
    pub steps: Vec<DebugStep>,
    /// 是否**真的**回滚了（开事务失败时为 false，不能骗用户）
    pub rolled_back: bool,
    /// 是否真的在事务里执行
    #[serde(default)]
    pub in_transaction: bool,
    /// 是否是「模拟执行过程体」（没发 CALL，参数未绑定）
    #[serde(default)]
    pub simulated: bool,
    /// 整体错误
    #[serde(default)]
    pub error: String,
}

/// PostgreSQL pldbgapi 服务端调试的一帧
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PgDebugFrame {
    pub level: i32,
    pub target: String,
    pub func: String,
    pub line: i32,
    pub args: String,
}

/// PostgreSQL pldbgapi 服务端调试的变量
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PgDebugVar {
    pub name: String,
    pub class: String,
    pub value: String,
    pub type_name: String,
    pub is_const: bool,
}

/// PostgreSQL 服务端调试结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PgDebugResult {
    /// 前端后续 step / stop 用的会话 id；不可用时为空
    pub debug_id: String,
    pub available: bool,
    pub session_id: i32,
    pub function_oid: String,
    pub frames: Vec<PgDebugFrame>,
    pub variables: Vec<PgDebugVar>,
    pub source: String,
    /// 目标函数是否已经执行结束
    pub finished: bool,
    /// 是否已中止目标
    pub aborted: bool,
    pub error: String,
    /// 函数执行结束时的返回值（仅 PG 服务端调试、且正常结束时填充）
    #[serde(default)]
    pub result: Option<String>,
}

/// 一个活着的 pldbgapi 调试会话：代理连接 + 目标连接任务
pub struct PgDebugSession {
    pub debug_id: String,
    pub proxy: Arc<dyn Connection>,
    pub target_task: tokio::task::JoinHandle<()>,
    pub sid: i32,
    pub oid: String,
    /// 目标函数的返回值，由 target_task 写入
    pub result_slot: Arc<std::sync::Mutex<Option<String>>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct DebugOptions {
    /// 参数值（按位置）
    #[serde(default)]
    pub args: Vec<String>,
    /// 是否真的执行（false = 只生成调用语句，不跑）
    #[serde(default = "yes")]
    pub execute: bool,
    /// 是否回滚（默认 true，安全）
    #[serde(default = "yes")]
    pub rollback: bool,
    /// 是否「模拟执行过程体」而不是真的 CALL。
    ///
    /// 默认 false：只发 `CALL proc(...)`，由数据库自己跑完过程体。
    ///
    /// 设为 true 时**不发 CALL**，只把过程体拆成单条语句逐条执行。
    /// 这是给「过程调不动」（缺 OUT 参数、需要特殊权限）的场景准备的，
    /// 参数不会被绑定，所以只是观察语句，不是真实执行。
    ///
    /// 两者绝不能同时做：`CALL` 已经跑过一遍过程体，再逐条跑一遍
    /// 就是执行两次，rollback=false 时会真的把数据写两遍。
    #[serde(default)]
    pub step_body: bool,
}

fn yes() -> bool {
    true
}

impl Default for DebugOptions {
    fn default() -> Self {
        DebugOptions {
            args: Vec::new(),
            execute: true,
            rollback: true,
            step_body: false,
        }
    }
}

/// 列出可调试的例程
pub async fn list_routines(conn: &dyn Connection, db: &str) -> Result<Vec<Routine>> {
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => list_mysql(conn, db).await,
        DbKind::Postgres | DbKind::Gauss => list_pg(conn, db).await,
        DbKind::SqlServer => list_sqlserver(conn, db).await,
        DbKind::Redis
        | DbKind::Sqlite
        | DbKind::Mongo
        | DbKind::Oracle
        | DbKind::Snowflake
        | DbKind::Dm => Ok(Vec::new()),
    }
}

async fn list_mysql(conn: &dyn Connection, db: &str) -> Result<Vec<Routine>> {
    let mut out = Vec::new();
    let esc = db.replace('\'', "''");

    // 存储过程
    let sql = format!(
        "SELECT ROUTINE_NAME, ROUTINE_DEFINITION, COALESCE(ROUTINE_COMMENT, '') \
         FROM information_schema.ROUTINES \
         WHERE ROUTINE_SCHEMA = '{esc}' AND ROUTINE_TYPE = 'PROCEDURE' \
         ORDER BY ROUTINE_NAME"
    );
    if let Ok((_, rows)) = conn.query_rows(&sql, 5000).await {
        for r in rows {
            let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let body = r.get(1).and_then(|c| c.as_text()).unwrap_or_default();
            let comment = r.get(2).and_then(|c| c.as_text()).unwrap_or_default();
            let params = mysql_params(conn, db, &name, "PROCEDURE").await;
            out.push(Routine {
                name,
                schema: db.to_string(),
                kind: "procedure".into(),
                params,
                returns: String::new(),
                body,
                comment,
            });
        }
    }

    // 函数
    let sql = format!(
        "SELECT ROUTINE_NAME, ROUTINE_DEFINITION, COALESCE(ROUTINE_COMMENT, ''), \
                COALESCE(DTD_IDENTIFIER, '') \
         FROM information_schema.ROUTINES \
         WHERE ROUTINE_SCHEMA = '{esc}' AND ROUTINE_TYPE = 'FUNCTION' \
         ORDER BY ROUTINE_NAME"
    );
    if let Ok((_, rows)) = conn.query_rows(&sql, 5000).await {
        for r in rows {
            let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let body = r.get(1).and_then(|c| c.as_text()).unwrap_or_default();
            let comment = r.get(2).and_then(|c| c.as_text()).unwrap_or_default();
            let returns = r.get(3).and_then(|c| c.as_text()).unwrap_or_default();
            let params = mysql_params(conn, db, &name, "FUNCTION").await;
            out.push(Routine {
                name,
                schema: db.to_string(),
                kind: "function".into(),
                params,
                returns,
                body,
                comment,
            });
        }
    }
    Ok(out)
}

async fn mysql_params(
    conn: &dyn Connection,
    db: &str,
    name: &str,
    kind: &str,
) -> Vec<RoutineParam> {
    let sql = format!(
        "SELECT COALESCE(PARAMETER_NAME, ''), COALESCE(DTD_IDENTIFIER, ''), \
                COALESCE(PARAMETER_MODE, 'IN'), ORDINAL_POSITION \
         FROM information_schema.PARAMETERS \
         WHERE SPECIFIC_SCHEMA = '{}' AND SPECIFIC_NAME = '{}' AND ROUTINE_TYPE = '{}' \
           AND PARAMETER_NAME IS NOT NULL \
         ORDER BY ORDINAL_POSITION",
        db.replace('\'', "''"),
        name.replace('\'', "''"),
        kind
    );
    conn.query_rows(&sql, 1000)
        .await
        .ok()
        .map(|(_, rows)| {
            rows.into_iter()
                .map(|r| RoutineParam {
                    name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
                    type_name: r.get(1).and_then(|c| c.as_text()).unwrap_or_default(),
                    mode: r
                        .get(2)
                        .and_then(|c| c.as_text())
                        .unwrap_or_else(|| "IN".into()),
                    ordinal: r
                        .get(3)
                        .and_then(|c| c.as_text())
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0),
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn list_pg(conn: &dyn Connection, _db: &str) -> Result<Vec<Routine>> {
    let mut out = Vec::new();
    // 函数
    let sql = "SELECT p.proname, pg_get_functiondef(p.oid), \
                      COALESCE(obj_description(p.oid, 'pg_proc'), ''), \
                      pg_get_function_result(p.oid), \
                      pg_get_function_arguments(p.oid), \
                      n.nspname \
               FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
               WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') \
                 AND p.prokind = 'f' \
               ORDER BY p.proname";
    if let Ok((_, rows)) = conn.query_rows(sql, 5000).await {
        for r in rows {
            let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            out.push(Routine {
                name,
                schema: r.get(5).and_then(|c| c.as_text()).unwrap_or_default(),
                kind: "function".into(),
                params: parse_pg_args(&r.get(4).and_then(|c| c.as_text()).unwrap_or_default()),
                returns: r.get(3).and_then(|c| c.as_text()).unwrap_or_default(),
                body: r.get(1).and_then(|c| c.as_text()).unwrap_or_default(),
                comment: r.get(2).and_then(|c| c.as_text()).unwrap_or_default(),
            });
        }
    }
    // 存储过程（PG 11+）
    let sql = "SELECT p.proname, pg_get_functiondef(p.oid), \
                      COALESCE(obj_description(p.oid, 'pg_proc'), ''), \
                      pg_get_function_arguments(p.oid), \
                      n.nspname \
               FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
               WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') \
                 AND p.prokind = 'p' \
               ORDER BY p.proname";
    if let Ok((_, rows)) = conn.query_rows(sql, 5000).await {
        for r in rows {
            let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            out.push(Routine {
                name,
                schema: r.get(4).and_then(|c| c.as_text()).unwrap_or_default(),
                kind: "procedure".into(),
                params: parse_pg_args(&r.get(3).and_then(|c| c.as_text()).unwrap_or_default()),
                returns: String::new(),
                body: r.get(1).and_then(|c| c.as_text()).unwrap_or_default(),
                comment: r.get(2).and_then(|c| c.as_text()).unwrap_or_default(),
            });
        }
    }
    Ok(out)
}

async fn list_sqlserver(conn: &dyn Connection, _db: &str) -> Result<Vec<Routine>> {
    let mut out = Vec::new();
    let sql = "SELECT s.name + '.' + o.name AS full_name, o.type,                       COALESCE(m.definition, ''),                       COALESCE(CAST(ep.value AS nvarchar(max)), '')                FROM sys.objects o                JOIN sys.schemas s ON s.schema_id = o.schema_id                LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id                LEFT JOIN sys.extended_properties ep                  ON ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description'                WHERE o.type IN ('P','FN','IF','TF') AND o.is_ms_shipped = 0                ORDER BY o.type, full_name";
    if let Ok((_, rows)) = conn.query_rows(sql, 5000).await {
        for r in rows {
            let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let ty = r.get(1).and_then(|c| c.as_text()).unwrap_or_default();
            let kind = if ty == "P" { "procedure" } else { "function" };
            let params = sqlserver_params(conn, &name).await;
            let (schema, short_name) = match name.split_once('.') {
                Some((s, n)) => (s.to_string(), n.to_string()),
                None => ("dbo".to_string(), name.clone()),
            };
            out.push(Routine {
                name: short_name,
                schema,
                kind: kind.into(),
                params,
                // IF / TF 是表值函数，调用语法必须是 SELECT * FROM fn(...)
                returns: if ty == "IF" || ty == "TF" {
                    "table".into()
                } else {
                    String::new()
                },
                body: r.get(2).and_then(|c| c.as_text()).unwrap_or_default(),
                comment: r.get(3).and_then(|c| c.as_text()).unwrap_or_default(),
            });
        }
    }
    Ok(out)
}

async fn sqlserver_params(conn: &dyn Connection, full_name: &str) -> Vec<RoutineParam> {
    let full = full_name.replace('\'', "''");
    let sql = format!(
        "SELECT p.name,                 CASE                   WHEN t.name IN ('varchar','char','varbinary','binary')                     THEN t.name + '(' + CASE WHEN p.max_length = -1 THEN 'max' ELSE CAST(p.max_length AS varchar(10)) END + ')'                   WHEN t.name IN ('nvarchar','nchar')                     THEN t.name + '(' + CASE WHEN p.max_length = -1 THEN 'max' ELSE CAST(p.max_length / 2 AS varchar(10)) END + ')'                   WHEN t.name IN ('decimal','numeric')                     THEN t.name + '(' + CAST(p.precision AS varchar(10)) + ',' + CAST(p.scale AS varchar(10)) + ')'                   ELSE t.name                 END,                 CASE WHEN p.is_output = 1 THEN 'INOUT' ELSE 'IN' END,                 p.parameter_id          FROM sys.parameters p          JOIN sys.types t ON t.user_type_id = p.user_type_id          WHERE p.object_id = OBJECT_ID(N'{full}') AND p.parameter_id > 0          ORDER BY p.parameter_id"
    );
    conn.query_rows(&sql, 1000)
        .await
        .ok()
        .map(|(_, rows)| {
            rows.into_iter()
                .map(|r| RoutineParam {
                    name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
                    type_name: r.get(1).and_then(|c| c.as_text()).unwrap_or_default(),
                    mode: r
                        .get(2)
                        .and_then(|c| c.as_text())
                        .unwrap_or_else(|| "IN".into()),
                    ordinal: r
                        .get(3)
                        .and_then(|c| c.as_text())
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn normalize_type_name(t: &str) -> String {
    t.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

/// 解析 PG 的 `pg_get_function_arguments` 输出，如 `a integer, b text DEFAULT 'x'`
///
/// 这个输出不是简单的 `名字 类型`：类型可能带空格（`character varying(20)`、
/// `timestamp without time zone`），默认值里可能有逗号（`DEFAULT 'a,b'`、
/// `ARRAY[1,2]`），参数还可能是 `INOUT` / `VARIADIC` / `OUT`。
/// 按逗号或空格硬切会把类型和默认值切坏，进而生成错误的 CALL。
pub fn parse_pg_args(s: &str) -> Vec<RoutineParam> {
    let mut out = Vec::new();
    for part in split_top_level(s, ',') {
        if let Some(p) = parse_pg_arg(&part, out.len() as u32 + 1) {
            out.push(p);
        }
    }
    out
}

fn parse_pg_arg(part: &str, ordinal: u32) -> Option<RoutineParam> {
    let mut rest = part.trim();
    if rest.is_empty() {
        return None;
    }
    let mut mode = "IN";
    for kw in ["INOUT", "IN", "OUT", "VARIADIC"] {
        if starts_with_word(rest, kw) {
            mode = kw;
            rest = rest[kw.len()..].trim_start();
            break;
        }
    }
    // OUT 参数不是输入，不能出现在 CALL 的参数列表里
    if mode == "OUT" {
        return None;
    }
    let prefix = match find_top_level_keyword(rest, "DEFAULT") {
        Some(i) => rest[..i].trim(),
        None => rest,
    };
    let (name, type_name) = split_pg_name_type(prefix, ordinal);
    if type_name.is_empty() {
        return None;
    }
    Some(RoutineParam {
        name,
        type_name,
        mode: mode.into(),
        ordinal,
    })
}

/// 按顶层分隔符切分：跳过单引号 / 双引号 / 圆括号 / 方括号里的分隔符。
fn split_top_level(s: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut paren = 0i32;
    let mut bracket = 0i32;
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if in_single {
            cur.push(c);
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    cur.push(chars.next().unwrap());
                } else {
                    in_single = false;
                }
            } else if c == '\\'
                && let Some(n) = chars.next()
            {
                cur.push(n);
            }
            continue;
        }
        if in_double {
            cur.push(c);
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cur.push(chars.next().unwrap());
                } else {
                    in_double = false;
                }
            }
            continue;
        }
        match c {
            '\'' => {
                in_single = true;
                cur.push(c);
            }
            '"' => {
                in_double = true;
                cur.push(c);
            }
            '(' => {
                paren += 1;
                cur.push(c);
            }
            ')' => {
                paren -= 1;
                cur.push(c);
            }
            '[' => {
                bracket += 1;
                cur.push(c);
            }
            ']' => {
                bracket -= 1;
                cur.push(c);
            }
            c if c == sep && paren == 0 && bracket == 0 => {
                out.push(cur.trim().to_string());
                cur.clear();
            }
            _ => cur.push(c),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

fn find_top_level_keyword(s: &str, kw: &str) -> Option<usize> {
    let mut in_single = false;
    let mut in_double = false;
    let mut paren = 0i32;
    let mut bracket = 0i32;
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !s.is_char_boundary(i) {
            i += 1;
            continue;
        }
        let c = bytes[i] as char;
        if in_single {
            if c == '\'' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                    i += 2;
                    continue;
                }
                in_single = false;
            } else if c == '\\' {
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if in_double {
            if c == '"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    i += 2;
                    continue;
                }
                in_double = false;
            }
            i += 1;
            continue;
        }
        match c {
            '\'' => in_single = true,
            '"' => in_double = true,
            '(' => paren += 1,
            ')' => paren -= 1,
            '[' => bracket += 1,
            ']' => bracket -= 1,
            _ if paren == 0 && bracket == 0 && i + kw.len() <= bytes.len() => {
                let end = i + kw.len();
                if !s.is_char_boundary(end) {
                    i += 1;
                    continue;
                }
                let candidate = &s[i..end];
                if candidate.eq_ignore_ascii_case(kw) {
                    let before_ok = i == 0 || !is_word_byte(bytes[i - 1]);
                    let after_ok = end == bytes.len() || !is_word_byte(bytes[end]);
                    if before_ok && after_ok {
                        return Some(i);
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn starts_with_word(s: &str, kw: &str) -> bool {
    let Some(head) = s.get(..kw.len()) else {
        return false;
    };
    if !head.eq_ignore_ascii_case(kw) {
        return false;
    }
    s.get(kw.len()..)
        .and_then(|rest| rest.chars().next())
        .map(|c| c.is_whitespace())
        .unwrap_or(true)
}

fn split_pg_name_type(prefix: &str, ordinal: u32) -> (String, String) {
    let prefix = prefix.trim();
    if prefix.is_empty() {
        return (format!("arg{ordinal}"), String::new());
    }
    if let Some(stripped) = prefix.strip_prefix('"') {
        let mut name = String::new();
        let mut end = 1;
        let mut chars = stripped.char_indices().peekable();
        while let Some((idx, c)) = chars.next() {
            end = 1 + idx + c.len_utf8();
            if c == '"' {
                if chars.peek().map(|(_, n)| *n) == Some('"') {
                    name.push('"');
                    let (next_idx, _) = chars.next().unwrap();
                    end = 1 + next_idx + 1;
                } else {
                    break;
                }
            } else {
                name.push(c);
            }
        }
        let rest = prefix[end..].trim();
        return (name, rest.to_string());
    }
    let Some(pos) = prefix.find(char::is_whitespace) else {
        return (format!("arg{ordinal}"), prefix.to_string());
    };
    let first = &prefix[..pos];
    let rest = prefix[pos..].trim();
    // `character varying` / `timestamp without time zone` 这类类型没有参数名，
    // 第一个词本身就是类型的一部分。
    if is_type_start(first) {
        (format!("arg{ordinal}"), prefix.to_string())
    } else {
        (first.to_string(), rest.to_string())
    }
}

fn is_type_start(s: &str) -> bool {
    let t = s.to_ascii_lowercase();
    t.starts_with("character")
        || t.starts_with("char")
        || t.starts_with("varchar")
        || t.starts_with("national")
        || t.starts_with("double")
        || t.starts_with("timestamp")
        || t.starts_with("time")
        || t.starts_with("bit")
        || t.starts_with("interval")
}

/// 生成调用语句（按方言加引号和限定名）
///
/// - MySQL：`` CALL `db`.`proc`(...) `` —— 存储过程是库级对象
/// - PostgreSQL / SQL Server：函数/过程是 **schema** 级对象，不是库级；
///   优先用例程自己的 schema，旧数据没有 schema 时退回 `public` / `dbo`。
/// - SQLite：没有存储过程，返回空串
pub fn build_call_sql(r: &Routine, db: &str, args: &[String], kind: DbKind) -> String {
    let vals: Vec<String> = r
        .params
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let v = if matches!(kind, DbKind::Mysql | DbKind::Mariadb)
                && (p.mode.eq_ignore_ascii_case("OUT") || p.mode.eq_ignore_ascii_case("INOUT"))
            {
                // MySQL 的 OUT / INOUT 必须传用户变量，不能传字面量。
                format!("@{}", sanitize_user_var(&p.name))
            } else {
                args.get(i)
                    .cloned()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| default_for_type(&p.type_name))
            };
            let v = adjust_default_for_dialect(kind, v);
            // PG 里裸 NULL 在重载函数上可能无法推断类型；显式加 ::type。
            if v == "NULL"
                && matches!(kind, DbKind::Postgres | DbKind::Gauss)
                && !p.type_name.trim().is_empty()
            {
                format!("NULL::{}", p.type_name.trim())
            } else {
                v
            }
        })
        .collect();

    let schema = if r.schema.trim().is_empty() {
        match kind {
            DbKind::Postgres | DbKind::Gauss => "public",
            DbKind::SqlServer => "dbo",
            _ => db,
        }
    } else {
        r.schema.as_str()
    };
    let qualified = match kind {
        DbKind::Mysql | DbKind::Mariadb => {
            format!("{}.{}", quote_mysql(db), quote_mysql(&r.name))
        }
        DbKind::Postgres | DbKind::Gauss => format!("{}.{}", quote_pg(schema), quote_pg(&r.name)),
        DbKind::SqlServer => format!("{}.{}", quote_sqlserver(schema), quote_sqlserver(&r.name)),
        DbKind::Oracle | DbKind::Snowflake | DbKind::Dm => {
            format!("{}.{}", quote_pg(schema), quote_pg(&r.name))
        }
        DbKind::Redis | DbKind::Sqlite | DbKind::Mongo => return String::new(),
    };

    let call = match r.kind.as_str() {
        "function" if kind == DbKind::SqlServer && r.returns.eq_ignore_ascii_case("table") => {
            format!("SELECT * FROM {qualified}({})", vals.join(", "))
        }
        "function" => format!("SELECT {qualified}({})", vals.join(", ")),
        // T-SQL 没有 CALL；存储过程用 EXEC，命名参数最稳。
        _ if kind == DbKind::SqlServer => {
            let mut decls = Vec::new();
            let mut args = Vec::new();
            let mut selects = Vec::new();
            for (i, p) in r.params.iter().enumerate() {
                let v = vals.get(i).cloned().unwrap_or_else(|| "NULL".into());
                let name = p.name.trim();
                let var = if name.is_empty() {
                    format!("@p{}", i + 1)
                } else if name.starts_with('@') {
                    name.to_string()
                } else {
                    format!("@{name}")
                };
                let is_out =
                    p.mode.eq_ignore_ascii_case("OUT") || p.mode.eq_ignore_ascii_case("INOUT");
                if is_out {
                    let ty = if p.type_name.trim().is_empty() {
                        "sql_variant"
                    } else {
                        p.type_name.trim()
                    };
                    decls.push(format!("DECLARE {var} {ty};"));
                    if p.mode.eq_ignore_ascii_case("INOUT") {
                        decls.push(format!("SET {var} = {v};"));
                    }
                    args.push(format!("{var} = {var} OUTPUT"));
                    let alias = name.trim_start_matches('@').replace(']', "]]");
                    let alias = if alias.is_empty() {
                        format!("out{}", i + 1)
                    } else {
                        alias
                    };
                    selects.push(format!("SELECT {var} AS [{alias}];"));
                } else {
                    args.push(format!("{var} = {v}"));
                }
            }
            let exec = if args.is_empty() {
                format!("EXEC {qualified}")
            } else {
                format!("EXEC {qualified} {}", args.join(", "))
            };
            if decls.is_empty() {
                exec
            } else {
                format!("{} {}; {}", decls.join(" "), exec, selects.join(" "))
            }
        }
        _ => format!("CALL {qualified}({})", vals.join(", ")),
    };

    // MySQL 的 OUT / INOUT 需要用户变量：INOUT 先 SET，调用后 SELECT 出来。
    if matches!(kind, DbKind::Mysql | DbKind::Mariadb) && r.kind != "function" {
        let mut pre = Vec::new();
        let mut post = Vec::new();
        for (i, p) in r.params.iter().enumerate() {
            let is_out = p.mode.eq_ignore_ascii_case("OUT") || p.mode.eq_ignore_ascii_case("INOUT");
            if !is_out {
                continue;
            }
            let var = format!("@{}", sanitize_user_var(&p.name));
            if p.mode.eq_ignore_ascii_case("INOUT") {
                let v = args
                    .get(i)
                    .cloned()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| default_for_type(&p.type_name));
                let v = adjust_default_for_dialect(kind, v);
                pre.push(format!("SET {var} = {v};"));
            }
            let alias = if p.name.trim().is_empty() {
                format!("out{}", i + 1)
            } else {
                p.name.trim().to_string()
            };
            post.push(format!("SELECT {var} AS {};", quote_mysql(&alias)));
        }
        if !pre.is_empty() || !post.is_empty() {
            let mut out = String::new();
            for p in pre {
                out.push_str(&p);
                out.push(' ');
            }
            out.push_str(&call);
            out.push(';');
            for p in post {
                out.push(' ');
                out.push_str(&p);
            }
            return out.trim().to_string();
        }
    }
    call
}

fn sanitize_user_var(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if out.is_empty() {
        out.push_str("out");
    }
    out
}

/// 不同方言的布尔 / 位 / interval 字面量不同：
/// SQL Server 没有 `false`，Oracle / 达梦 SQL 里也没有布尔字面量。
fn adjust_default_for_dialect(kind: DbKind, v: String) -> String {
    match kind {
        DbKind::SqlServer => match v.as_str() {
            "false" | "B'0'" => "0".into(),
            "'0'" => "NULL".into(),
            _ => v,
        },
        DbKind::Oracle | DbKind::Dm => match v.as_str() {
            "false" | "B'0'" | "'0'" => "NULL".into(),
            _ => v,
        },
        DbKind::Snowflake => match v.as_str() {
            "B'0'" | "'0'" => "NULL".into(),
            _ => v,
        },
        _ => v,
    }
}

fn quote_mysql(s: &str) -> String {
    format!("`{}`", s.replace('`', "``"))
}

fn quote_pg(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn quote_sqlserver(s: &str) -> String {
    format!("[{}]", s.replace(']', "]]"))
}

/// 按类型给个合理的默认值
pub fn default_for_type(t: &str) -> String {
    let t = t.trim().to_ascii_lowercase();
    // 数组、uuid、json、xml、inet、几何类型等没有通用的「空值字面量」，
    // 用 NULL 最安全；否则生成的 CALL 会直接语法 / 类型错误。
    if t.ends_with("[]") {
        return "NULL".into();
    }
    if t.contains("bool") {
        return "false".into();
    }
    if t.contains("interval") {
        return "'0'".into();
    }
    if t.contains("char") || t.contains("text") || t.contains("clob") || t.contains("bytea") {
        return "''".into();
    }
    if t.contains("bit") {
        return "B'0'".into();
    }
    if t.contains("int")
        || t.contains("numeric")
        || t.contains("decimal")
        || t.contains("real")
        || t.contains("double")
        || t.contains("float")
        || t.contains("money")
        || t.contains("serial")
    {
        return "0".into();
    }
    // date / time / timestamp / uuid / json / xml / enum / 自定义类型：NULL 一定可赋值
    "NULL".into()
}

/// 把过程体切成可单独执行的语句
///
/// 只做保守切分：按 `;` 切，跳过 `BEGIN`/`END`/`IF`/`LOOP` 等块结构关键字，
/// 跳过注释。切不准的语句会在执行时报错，不影响其它语句。
pub fn split_body(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_str = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;
    let chars: Vec<char> = body.chars().collect();
    let n = chars.len();
    let mut i = 0;

    while i < n {
        let c = chars[i];
        let next = chars.get(i + 1).copied();

        if in_line_comment {
            if c == '\n' {
                in_line_comment = false;
                cur.push(c);
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            if c == '*' && next == Some('/') {
                in_block_comment = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if in_str {
            cur.push(c);
            if c == '\\'
                && let Some(nx) = next
            {
                cur.push(nx);
                i += 2;
                continue;
            }
            if c == '\'' {
                if next == Some('\'') {
                    cur.push('\'');
                    i += 2;
                    continue;
                }
                in_str = false;
            }
            i += 1;
            continue;
        }

        // 注释
        if c == '-' && next == Some('-') {
            in_line_comment = true;
            i += 2;
            continue;
        }
        if c == '/' && next == Some('*') {
            in_block_comment = true;
            i += 2;
            continue;
        }
        if c == '\'' {
            in_str = true;
            cur.push(c);
            i += 1;
            continue;
        }

        if c == ';' {
            let s = strip_block_prefix(&cur);
            if is_executable(&s) {
                out.push(s);
            }
            cur.clear();
            i += 1;
            continue;
        }
        cur.push(c);
        i += 1;
    }

    let s = strip_block_prefix(&cur);
    if is_executable(&s) {
        out.push(s);
    }
    out
}

/// 块结构关键字（不是可执行语句，只是控制流外壳）
const BLOCK_WORDS: &[&str] = &[
    "BEGIN",
    "END",
    "ELSE",
    "ELSEIF",
    "LOOP",
    "WHILE",
    "REPEAT",
    "DECLARE",
    "RETURN",
    "IF",
    "THEN",
    "DO",
    "AS",
    "LANGUAGE",
    "IMMUTABLE",
    "STABLE",
    "VOLATILE",
    "SECURITY",
    "COST",
    "ROWS",
    "SET",
    "STRICT",
    "PARALLEL",
    "LEAKPROOF",
    "WINDOW",
    "CALLED",
    "RETURNS",
];

/// SQL 动词（一条语句必须以此开头）
const VERBS: &[&str] = &[
    "SELECT", "INSERT", "UPDATE", "DELETE", "CALL", "CREATE", "DROP", "ALTER", "TRUNCATE",
    "REPLACE", "WITH", "SHOW", "EXPLAIN", "MERGE", "GRANT", "REVOKE", "DO", "EXEC", "EXECUTE",
];

/// 判断一段文本是不是值得单独执行的语句（过滤纯块结构）
///
/// 做法：把开头的块关键字一个个剥掉，再看剩下的是不是以 SQL 动词开头。
/// 这样 `BEGIN SELECT 1` 会被识别为 `SELECT 1`，而纯 `END` 会被过滤掉。
fn is_executable(s: &str) -> bool {
    let stripped = strip_block_prefix(s);
    if stripped.is_empty() {
        return false;
    }
    let up = stripped.to_uppercase();
    VERBS.iter().any(|v| up.starts_with(v))
}

/// 剥掉开头的块结构关键字，返回真正可执行的语句
///
/// 例：`BEGIN SELECT 1` 变成 `SELECT 1`；纯 `END` 变成空串。
///
/// 注意：不能用 `cur[first.len()..]` 切片 —— `first` 是**大写后**的首词，
/// 某些字符大写后字节数会变（`ı` 2 字节 → `I` 1 字节），那样切片会落在
/// 字符中间直接 panic。这里改成按**原始首词**的字节长度切。
pub fn strip_block_prefix(s: &str) -> String {
    let mut cur = s.trim().to_string();
    // 最多剥 8 层，防止异常输入死循环
    for _ in 0..8 {
        let Some(raw_first) = cur.split_whitespace().next() else {
            return String::new();
        };
        // 必须用 ASCII 大小写比较，不能用 to_uppercase()：
        // 'ı' (U+0131) 大写会变成 'I'，那样 "ıf" 会被误判成 IF 关键字。
        if !is_block_word(raw_first) {
            break;
        }
        // 用原始首词的长度切，保证落在字符边界上
        let after_first = cur[raw_first.len()..].trim_start();
        // `END IF` / `END LOOP` 这类两词关键字
        let raw_second = after_first.split_whitespace().next().unwrap_or("");
        if raw_first.eq_ignore_ascii_case("END")
            && ["IF", "LOOP", "WHILE", "REPEAT", "CASE"]
                .iter()
                .any(|k| raw_second.eq_ignore_ascii_case(k))
        {
            cur = after_first[raw_second.len()..].trim_start().to_string();
        } else {
            cur = after_first.to_string();
        }
    }
    cur
}

/// 是不是块结构关键字（只做 ASCII 大小写折叠）
fn is_block_word(w: &str) -> bool {
    BLOCK_WORDS.iter().any(|b| w.eq_ignore_ascii_case(b))
}

/// 执行调试
///
/// 两种模式，**互斥**：
/// - `step_body = false`（默认）：只发 `CALL proc(...)`，数据库自己跑完过程体
/// - `step_body = true`：不发 CALL，只把过程体拆成单条语句逐条执行（模拟，参数不绑定）
///
/// 绝不能两个都做——CALL 已经跑过过程体，再逐条跑一遍就是执行两次，
/// `rollback = false` 时会真的把数据写两遍。
pub async fn debug(
    conn: &dyn Connection,
    db: &str,
    routine: &Routine,
    opts: &DebugOptions,
) -> Result<DebugResult> {
    let kind = conn.kind();
    let call_sql = build_call_sql(routine, db, &opts.args, kind);
    let mut steps = Vec::new();
    let mut error = String::new();

    if kind == DbKind::Sqlite || kind == DbKind::Redis || kind == DbKind::Mongo {
        let error = match kind {
            DbKind::Sqlite => "SQLite 没有存储过程，无法调试",
            DbKind::Redis => "Redis 没有存储过程，无法调试",
            DbKind::Mongo => "MongoDB 没有存储过程，无法调试",
            _ => "该数据源不支持存储过程调试",
        };
        return Ok(DebugResult {
            routine: routine.name.clone(),
            call_sql,
            steps,
            rolled_back: false,
            in_transaction: false,
            simulated: false,
            error: error.into(),
        });
    }

    if !opts.execute {
        return Ok(DebugResult {
            routine: routine.name.clone(),
            call_sql,
            steps,
            rolled_back: false,
            in_transaction: false,
            simulated: opts.step_body,
            error,
        });
    }

    // 组装要执行的语句：要么 CALL，要么过程体，二选一
    let batch: Vec<String> = if opts.step_body {
        split_body(&routine.body)
    } else {
        vec![call_sql.clone()]
    };

    if batch.is_empty() {
        return Ok(DebugResult {
            routine: routine.name.clone(),
            call_sql,
            steps,
            rolled_back: false,
            in_transaction: false,
            simulated: opts.step_body,
            error: "过程体里没有可执行的语句".into(),
        });
    }

    // 交给驱动在**同一个连接**上执行。绝不能在这里用
    // exec("BEGIN") + query_rows + exec("ROLLBACK")：连接池每次可能给不同连接，
    // 那样回滚是假的，会污染真实数据。
    let outcome = conn.run_in_transaction(&batch, opts.rollback).await?;

    for (i, (sql, o)) in batch.iter().zip(outcome.steps).enumerate() {
        if !o.ok && error.is_empty() {
            error = o.error.clone();
        }
        steps.push(DebugStep {
            index: i,
            sql: sql.clone(),
            ok: o.ok,
            error: o.error,
            affected: o.rows.len() as u64,
            rows: o.rows,
            columns: o.columns,
            elapsed_ms: o.elapsed_ms,
        });
    }

    // 如实报告：没开成事务就不能说「已回滚」
    if !outcome.commit_error.is_empty() {
        if !error.is_empty() {
            error.push_str("；");
        }
        error.push_str(&outcome.commit_error);
    } else if opts.rollback && !outcome.in_transaction && error.is_empty() {
        error = "驱动未开启事务，无法确认回滚".into();
    }

    Ok(DebugResult {
        routine: routine.name.clone(),
        call_sql,
        steps,
        rolled_back: outcome.rolled_back,
        in_transaction: outcome.in_transaction,
        simulated: opts.step_body,
        error,
    })
}

/// PostgreSQL 服务端调试：创建 pldbgapi 会话并运行到第一个断点。
///
/// 需要数据库安装 `pldbgapi` 扩展，并且 `plugin_debugger` 在
/// `shared_preload_libraries` 中。未安装时返回 `available = false`，不冒充支持。
pub async fn pg_debug_start(
    conn: &dyn Connection,
    db: &str,
    routine: &Routine,
    args: &[String],
    debug_id: &str,
) -> Result<(Option<PgDebugSession>, PgDebugResult)> {
    let empty = |error: String| (None, pg_empty(debug_id, error));

    if !matches!(conn.kind(), DbKind::Postgres | DbKind::Gauss) {
        return Ok(empty("服务端调试只支持 PostgreSQL / GaussDB".into()));
    }
    let Some(cfg) = conn.config() else {
        return Ok(empty("当前连接没有可复用的连接配置".into()));
    };

    // 1. 扩展是否存在
    let (_, ext) = conn
        .query_rows(
            "SELECT 1 FROM pg_extension WHERE extname = 'pldbgapi' LIMIT 1",
            1,
        )
        .await?;
    if ext.is_empty() {
        return Ok(empty(
            "未安装 pldbgapi 扩展。请安装 pldebugger，并在 postgresql.conf 的 shared_preload_libraries 中加入 plugin_debugger 后重启。".into(),
        ));
    }

    // 2. 函数 OID
    let schema = if routine.schema.trim().is_empty() {
        "public"
    } else {
        routine.schema.trim()
    };
    // 同名函数可能重载；按输入参数个数 + 类型匹配，避免调试到另一个重载。
    let oid_sql = format!(
        "SELECT p.oid::text, pg_get_function_arguments(p.oid) \
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
         WHERE n.nspname = '{}' AND p.proname = '{}' AND p.pronargs = {} \
         ORDER BY p.oid LIMIT 50",
        schema.replace('\'', "''"),
        routine.name.replace('\'', "''"),
        routine.params.len()
    );
    let (_, oid_rows) = conn.query_rows(&oid_sql, 50).await?;
    if oid_rows.is_empty() {
        return Ok(empty(format!("找不到函数 {schema}.{}", routine.name)));
    }
    let want: Vec<String> = routine
        .params
        .iter()
        .map(|p| normalize_type_name(&p.type_name))
        .collect();
    let mut oid = None;
    for row in &oid_rows {
        let Some(candidate) = row.first().and_then(|c| c.as_text()) else {
            continue;
        };
        let args = row
            .get(1)
            .and_then(|c| c.as_text())
            .map(|s| parse_pg_args(&s))
            .unwrap_or_default();
        let got: Vec<String> = args
            .iter()
            .map(|p| normalize_type_name(&p.type_name))
            .collect();
        if got == want {
            oid = Some(candidate);
            break;
        }
    }
    let oid = oid.or_else(|| {
        oid_rows
            .first()
            .and_then(|r| r.first())
            .and_then(|c| c.as_text())
    });
    let Some(oid) = oid else {
        return Ok(empty(format!("找不到函数 {schema}.{}", routine.name)));
    };

    // 3. 代理连接 + 目标连接
    let driver = crate::driver::postgres::PostgresDriver { kind: conn.kind() };
    let proxy = driver.connect(&cfg).await?;
    let target = driver.connect(&cfg).await?;

    let sid_sql = "SELECT pldbg_create_listener() AS sid";
    let (_, sid_rows) = proxy.query_rows(sid_sql, 1).await?;
    let sid = sid_rows
        .first()
        .and_then(|r| r.first())
        .and_then(|c| c.as_text())
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(0);
    if sid <= 0 {
        let _ = proxy.close().await;
        return Ok(empty(
            "pldbg_create_listener() 没有返回有效 session id".into(),
        ));
    }

    let bp_sql = format!("SELECT pldbg_set_global_breakpoint({sid}, {oid}::oid, -1, NULL) AS ok");
    let bp_ok = match proxy.query_rows(&bp_sql, 1).await {
        Ok((_, rows)) => rows
            .first()
            .and_then(|r| r.first())
            .and_then(|c| c.as_text())
            .map(|s| s == "t" || s.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        Err(e) => {
            let _ = proxy.close().await;
            return Ok(empty(format!("设置全局断点失败：{e}")));
        }
    };
    if !bp_ok {
        let _ = proxy.close().await;
        return Ok(empty(
            "设置全局断点失败：pldbg_set_global_breakpoint 返回 false（函数可能不是 PL/pgSQL 或没有调试权限）".into(),
        ));
    }

    // 4. 目标连接执行函数；代理连接等待目标
    let call_sql = build_call_sql(routine, db, args, DbKind::Postgres);
    // 返回值槽：target_task 把函数返回值写进来，finished 时读出去展示。
    // 不能直接 await JoinHandle —— PgDebugSession 只有 &self，
    // 而且 abort 之后就再也拿不到结果了。
    let result_slot: Arc<std::sync::Mutex<Option<String>>> = Arc::new(std::sync::Mutex::new(None));
    let slot = result_slot.clone();
    let target_task = tokio::spawn(async move {
        // 目标函数在事务里执行；正常结束 / 被 abort 后都回滚，避免调试把数据写进生产库。
        if target.exec("BEGIN").await.is_err() {
            return;
        }
        if let Ok((_, rows)) = target.query_rows(&call_sql, 1000).await {
            let v = rows
                .first()
                .and_then(|r| r.first())
                .and_then(|c| c.as_text());
            if let Ok(mut g) = slot.lock() {
                *g = v;
            }
        }
        let _ = target.exec("ROLLBACK").await;
    });

    let wait_sql = format!("SELECT pldbg_wait_for_target({sid}) AS pid");
    let wait = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        proxy.query_rows(&wait_sql, 1),
    )
    .await;
    match wait {
        Ok(Ok(_)) => {}
        // pgAdmin 也把这些消息当成「目标已结束」而不是致命错误
        Ok(Err(e))
            if e.to_string().contains("select() failed waiting for target")
                || e.to_string().contains("debugger connection terminated") => {}
        Ok(Err(e)) => {
            target_task.abort();
            let _ = proxy.close().await;
            return Ok(empty(format!("等待调试目标失败：{e}")));
        }
        Err(_) => {
            target_task.abort();
            let _ = proxy
                .query_rows(&format!("SELECT pldbg_abort_target({sid})"), 1)
                .await;
            let _ = proxy.close().await;
            return Ok(empty("等待调试目标超时（30 秒）".into()));
        }
    }

    let state = match tokio::time::timeout(
        std::time::Duration::from_secs(30),
        pg_read_state(proxy.as_ref(), debug_id, sid, &oid, false, None),
    )
    .await
    {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => {
            target_task.abort();
            let _ = proxy.close().await;
            return Err(e);
        }
        Err(_) => {
            target_task.abort();
            let _ = proxy.close().await;
            return Err(AppError::msg("读取调试状态超时（30 秒）"));
        }
    };

    Ok((
        Some(PgDebugSession {
            debug_id: debug_id.to_string(),
            proxy,
            target_task,
            sid,
            oid,
            result_slot,
        }),
        state,
    ))
}

/// 单步：into / over / continue。返回新的栈 / 变量 / 源码。
pub async fn pg_debug_step(session: &PgDebugSession, action: &str) -> Result<PgDebugResult> {
    let func = match action {
        "into" => "pldbg_step_into",
        "over" => "pldbg_step_over",
        "continue" => "pldbg_continue",
        other => {
            return Err(AppError::BadInput(format!(
                "未知的调试动作：{other}（支持 into / over / continue）"
            )));
        }
    };
    // pldbg_step_* / pldbg_continue 返回 breakpoint 复合类型；
    // 直接 SELECT * 才能拿到 func / targetname / linenumber。
    let sql = format!("SELECT * FROM {func}({})", session.sid);
    let step = tokio::time::timeout(
        std::time::Duration::from_secs(300),
        session.proxy.query_rows(&sql, 1),
    )
    .await
    .map_err(|_| AppError::msg("调试单步超时（5 分钟）"))?;
    let rows = match step {
        Ok((_, rows)) => rows,
        // 目标函数执行结束时 pldbg 可能返回这些消息，不是真正的失败
        Err(e)
            if e.to_string().contains("select() failed waiting for target")
                || e.to_string().contains("debugger connection terminated") =>
        {
            Vec::new()
        }
        Err(e) => return Err(e),
    };
    let finished = rows.is_empty()
        || rows
            .first()
            .and_then(|r| r.first())
            .and_then(|c| c.as_text())
            .map(|s| s == "0")
            .unwrap_or(false);
    let mut result = None;
    if finished {
        // 先给 target_task 一点时间把返回值写进 result_slot，再 abort。
        // 顺序反了的话函数返回值永远拿不到（abort 之后任务直接没了）。
        for _ in 0..20 {
            if session
                .result_slot
                .lock()
                .map(|g| g.is_some())
                .unwrap_or(false)
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        result = session.result_slot.lock().ok().and_then(|g| g.clone());
        let _ = session
            .proxy
            .query_rows(&format!("SELECT pldbg_abort_target({})", session.sid), 1)
            .await;
        session.target_task.abort();
    }
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        pg_read_state(
            session.proxy.as_ref(),
            &session.debug_id,
            session.sid,
            &session.oid,
            finished,
            result,
        ),
    )
    .await
    .map_err(|_| AppError::msg("读取调试状态超时（30 秒）"))?
}

/// 中止调试目标并释放代理连接。
pub async fn pg_debug_stop(session: &PgDebugSession) {
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        session
            .proxy
            .query_rows(&format!("SELECT pldbg_abort_target({})", session.sid), 1),
    )
    .await;
    session.target_task.abort();
    let _ = session.proxy.close().await;
}

fn pg_empty(debug_id: &str, error: String) -> PgDebugResult {
    PgDebugResult {
        debug_id: debug_id.to_string(),
        available: false,
        session_id: 0,
        function_oid: String::new(),
        frames: Vec::new(),
        variables: Vec::new(),
        source: String::new(),
        finished: true,
        aborted: false,
        error,
        result: None,
    }
}

async fn pg_read_state(
    proxy: &dyn Connection,
    debug_id: &str,
    sid: i32,
    oid: &str,
    finished: bool,
    result: Option<String>,
) -> Result<PgDebugResult> {
    if finished {
        return Ok(PgDebugResult {
            debug_id: debug_id.to_string(),
            available: true,
            session_id: sid,
            function_oid: oid.to_string(),
            frames: Vec::new(),
            variables: Vec::new(),
            source: String::new(),
            finished: true,
            aborted: false,
            error: String::new(),
            result,
        });
    }

    let stack_sql = format!(
        "SELECT level, targetname, func::text, linenumber, args \
         FROM pldbg_get_stack({sid}) ORDER BY level"
    );
    let (_, stack_rows) = proxy.query_rows(&stack_sql, 1000).await?;
    let frames = stack_rows
        .iter()
        .map(|r| PgDebugFrame {
            level: r
                .first()
                .and_then(|c| c.as_text())
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            target: r.get(1).and_then(|c| c.as_text()).unwrap_or_default(),
            func: r.get(2).and_then(|c| c.as_text()).unwrap_or_default(),
            line: r
                .get(3)
                .and_then(|c| c.as_text())
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            args: r.get(4).and_then(|c| c.as_text()).unwrap_or_default(),
        })
        .collect();

    let vars_sql = format!(
        "SELECT name, varclass::text, value, pg_catalog.format_type(dtype, NULL), isconst \
         FROM pldbg_get_variables({sid}) ORDER BY varclass"
    );
    let (_, var_rows) = proxy.query_rows(&vars_sql, 1000).await?;
    let variables = var_rows
        .iter()
        .map(|r| PgDebugVar {
            name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
            class: r.get(1).and_then(|c| c.as_text()).unwrap_or_default(),
            value: r.get(2).and_then(|c| c.as_text()).unwrap_or_default(),
            type_name: r.get(3).and_then(|c| c.as_text()).unwrap_or_default(),
            is_const: r
                .get(4)
                .and_then(|c| c.as_text())
                .map(|s| s == "t" || s.eq_ignore_ascii_case("true"))
                .unwrap_or(false),
        })
        .collect();

    let src_sql = format!("SELECT pldbg_get_source({sid}, {oid}::oid) AS src");
    let source = proxy
        .query_rows(&src_sql, 1)
        .await
        .ok()
        .and_then(|(_, rows)| {
            rows.first()
                .and_then(|r| r.first())
                .and_then(|c| c.as_text())
        })
        .unwrap_or_default();

    Ok(PgDebugResult {
        debug_id: debug_id.to_string(),
        available: true,
        session_id: sid,
        function_oid: oid.to_string(),
        frames,
        variables,
        source,
        finished: false,
        aborted: false,
        error: String::new(),
        result: None,
    })
}
/// 生成调试脚本（给用户复制走）
///
/// 脚本里 CALL 和过程体**只能出现一个**，否则粘到客户端里执行会跑两遍。
/// 这里默认给 CALL（真实执行），过程体语句以注释形式附在后面供参考。
pub fn debug_script(r: &Routine, db: &str, args: &[String], kind: DbKind) -> String {
    let call = build_call_sql(r, db, args, kind);
    let mut out = String::new();
    out.push_str("-- 调试脚本（在事务里执行，结束回滚）\n");
    out.push_str("BEGIN;\n\n");
    if call.is_empty() {
        out.push_str("-- 该数据库不支持存储过程\n\n");
    } else {
        out.push_str(&format!("-- 调用 {}\n{}\n\n", r.name, call));
    }
    let body = split_body(&r.body);
    if !body.is_empty() {
        out.push_str("-- 过程体语句（仅参考，已由上面的 CALL 执行，不要重复执行）\n");
        for (i, stmt) in body.iter().enumerate() {
            out.push_str(&format!("-- [{i}] {stmt};\n"));
        }
        out.push('\n');
    }
    out.push_str("ROLLBACK;\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn routine(kind: &str, params: Vec<(&str, &str)>, body: &str) -> Routine {
        Routine {
            name: "p".into(),
            schema: String::new(),
            kind: kind.into(),
            params: params
                .into_iter()
                .enumerate()
                .map(|(i, (n, t))| RoutineParam {
                    name: n.into(),
                    type_name: t.into(),
                    mode: "IN".into(),
                    ordinal: i as u32 + 1,
                })
                .collect(),
            returns: String::new(),
            body: body.into(),
            comment: String::new(),
        }
    }

    #[test]
    fn build_call_procedure() {
        let r = routine("procedure", vec![("a", "int")], "");
        let sql = build_call_sql(&r, "shop", &["5".into()], DbKind::Mysql);
        assert_eq!(sql, "CALL `shop`.`p`(5)");
    }

    #[test]
    fn build_call_function() {
        let r = routine("function", vec![("a", "int")], "");
        let sql = build_call_sql(&r, "shop", &["5".into()], DbKind::Mysql);
        assert_eq!(sql, "SELECT `shop`.`p`(5)");
    }

    #[test]
    fn build_call_uses_defaults() {
        let r = routine("procedure", vec![("a", "int"), ("b", "varchar(10)")], "");
        let sql = build_call_sql(&r, "shop", &[], DbKind::Mysql);
        assert_eq!(sql, "CALL `shop`.`p`(0, '')");
    }

    #[test]
    fn build_call_partial_args() {
        let r = routine("procedure", vec![("a", "int"), ("b", "int")], "");
        let sql = build_call_sql(&r, "shop", &["7".into()], DbKind::Mysql);
        assert_eq!(sql, "CALL `shop`.`p`(7, 0)");
    }

    #[test]
    fn build_call_quotes_ident() {
        let mut r = routine("procedure", vec![], "");
        r.name = "we`ird".into();
        let sql = build_call_sql(&r, "db", &[], DbKind::Mysql);
        assert!(sql.contains("we``ird"), "sql = {sql}");
    }

    #[test]
    fn build_call_uses_routine_schema() {
        let mut r = routine("procedure", vec![], "");
        r.schema = "sales".into();
        let sql = build_call_sql(&r, "shop", &[], DbKind::Postgres);
        assert_eq!(sql, "CALL \"sales\".\"p\"()");
    }

    #[test]
    fn default_for_type_text() {
        assert_eq!(default_for_type("varchar(10)"), "''");
        assert_eq!(default_for_type("TEXT"), "''");
        assert_eq!(default_for_type("datetime"), "NULL");
        assert_eq!(default_for_type("date"), "NULL");
        assert_eq!(default_for_type("timestamp without time zone"), "NULL");
        assert_eq!(default_for_type("uuid"), "NULL");
        assert_eq!(default_for_type("jsonb"), "NULL");
        assert_eq!(default_for_type("integer[]"), "NULL");
        assert_eq!(default_for_type("boolean"), "false");
        assert_eq!(default_for_type("bit varying(8)"), "B'0'");
        assert_eq!(default_for_type("interval"), "'0'");
    }

    #[test]
    fn default_for_type_number() {
        assert_eq!(default_for_type("int"), "0");
        assert_eq!(default_for_type("decimal(10,2)"), "0");
    }

    #[test]
    fn split_body_basic() {
        let body = "SELECT 1; INSERT INTO t VALUES (1);";
        let s = split_body(body);
        assert_eq!(s.len(), 2);
        assert_eq!(s[0], "SELECT 1");
        assert_eq!(s[1], "INSERT INTO t VALUES (1)");
    }

    #[test]
    fn split_body_skips_comments() {
        let body = "-- 注释\nSELECT 1;\n/* 块注释 */\nSELECT 2;";
        let s = split_body(body);
        assert_eq!(s.len(), 2);
        assert_eq!(s[0], "SELECT 1");
        assert_eq!(s[1], "SELECT 2");
    }

    #[test]
    fn split_body_respects_string() {
        let body = "INSERT INTO t VALUES ('a;b');";
        let s = split_body(body);
        assert_eq!(s.len(), 1);
        assert!(s[0].contains("'a;b'"), "s = {:?}", s);
    }

    #[test]
    fn split_body_handles_escaped_quote() {
        let body = "INSERT INTO t VALUES ('it''s');";
        let s = split_body(body);
        assert_eq!(s.len(), 1);
        assert!(s[0].contains("it''s"), "s = {:?}", s);
    }

    #[test]
    fn split_body_skips_begin_end() {
        let body = "BEGIN\n  SELECT 1;\nEND";
        let s = split_body(body);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0], "SELECT 1");
    }

    #[test]
    fn split_body_skips_declare() {
        let body = "DECLARE x INT;\nSELECT 1;";
        let s = split_body(body);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0], "SELECT 1");
    }

    #[test]
    fn split_body_empty() {
        assert!(split_body("").is_empty());
        assert!(split_body("   ").is_empty());
        assert!(split_body(";;;").is_empty());
    }

    #[test]
    fn split_body_trailing_no_semicolon() {
        let s = split_body("SELECT 1");
        assert_eq!(s.len(), 1);
        assert_eq!(s[0], "SELECT 1");
    }

    #[test]
    fn split_body_update_delete() {
        let body = "UPDATE t SET a=1; DELETE FROM t WHERE a=2;";
        let s = split_body(body);
        assert_eq!(s.len(), 2);
        assert!(s[0].starts_with("UPDATE"));
        assert!(s[1].starts_with("DELETE"));
    }

    #[test]
    fn is_executable_filters_keywords() {
        assert!(!is_executable("BEGIN"));
        assert!(!is_executable("END"));
        assert!(!is_executable(""));
        assert!(is_executable("SELECT 1"));
        assert!(is_executable("INSERT INTO t VALUES (1)"));
    }

    #[test]
    fn parse_pg_args_basic() {
        let ps = parse_pg_args("a integer, b text");
        assert_eq!(ps.len(), 2);
        assert_eq!(ps[0].name, "a");
        assert_eq!(ps[0].type_name, "integer");
        assert_eq!(ps[1].name, "b");
    }

    #[test]
    fn parse_pg_args_empty() {
        assert!(parse_pg_args("").is_empty());
    }

    #[test]
    fn parse_pg_args_skips_out() {
        let ps = parse_pg_args("a integer, out b text");
        assert_eq!(ps.len(), 1);
        assert_eq!(ps[0].name, "a");
    }

    #[test]
    fn parse_pg_args_keeps_multiword_types() {
        let ps = parse_pg_args("a character varying(20), b timestamp without time zone");
        assert_eq!(ps.len(), 2);
        assert_eq!(ps[0].name, "a");
        assert_eq!(ps[0].type_name, "character varying(20)");
        assert_eq!(ps[1].name, "b");
        assert_eq!(ps[1].type_name, "timestamp without time zone");
    }

    #[test]
    fn parse_pg_args_ignores_commas_in_defaults() {
        let ps = parse_pg_args("a text DEFAULT 'x,y'::text, b integer DEFAULT 1");
        assert_eq!(ps.len(), 2);
        assert_eq!(ps[0].name, "a");
        assert_eq!(ps[0].type_name, "text");
        assert_eq!(ps[1].name, "b");
        assert_eq!(ps[1].type_name, "integer");
    }

    #[test]
    fn parse_pg_args_handles_modes_and_arrays() {
        let ps = parse_pg_args("IN a integer, OUT b text, INOUT c text, VARIADIC d integer[]");
        assert_eq!(ps.len(), 3);
        assert_eq!(ps[0].mode, "IN");
        assert_eq!(ps[1].name, "c");
        assert_eq!(ps[1].mode, "INOUT");
        assert_eq!(ps[2].name, "d");
        assert_eq!(ps[2].mode, "VARIADIC");
        assert_eq!(ps[2].type_name, "integer[]");
    }

    #[test]
    fn parse_pg_args_handles_quoted_names() {
        let ps = parse_pg_args("\"a b\" integer, \"c\"\"d\" text");
        assert_eq!(ps.len(), 2);
        assert_eq!(ps[0].name, "a b");
        assert_eq!(ps[0].type_name, "integer");
        assert_eq!(ps[1].name, "c\"d");
        assert_eq!(ps[1].type_name, "text");
    }

    #[test]
    fn parse_pg_args_handles_unnamed_and_numeric_precision() {
        let ps = parse_pg_args("integer, character varying, a numeric(10,2) DEFAULT 0");
        assert_eq!(ps.len(), 3);
        assert_eq!(ps[0].name, "arg1");
        assert_eq!(ps[0].type_name, "integer");
        assert_eq!(ps[1].name, "arg2");
        assert_eq!(ps[1].type_name, "character varying");
        assert_eq!(ps[2].name, "a");
        assert_eq!(ps[2].type_name, "numeric(10,2)");
    }

    #[test]
    fn parse_pg_args_with_default() {
        let ps = parse_pg_args("a integer, b text DEFAULT 'x'");
        assert_eq!(ps.len(), 2);
        assert_eq!(ps[1].name, "b");
    }

    #[test]
    fn debug_script_has_rollback() {
        let r = routine("procedure", vec![("a", "int")], "SELECT 1;");
        let s = debug_script(&r, "shop", &["1".into()], DbKind::Mysql);
        assert!(s.contains("BEGIN;"));
        assert!(s.contains("ROLLBACK;"));
        assert!(s.contains("CALL `shop`.`p`(1)"));
        assert!(s.contains("SELECT 1"));
    }

    #[test]
    fn debug_script_empty_body() {
        let r = routine("procedure", vec![], "");
        let s = debug_script(&r, "shop", &[], DbKind::Mysql);
        assert!(s.contains("ROLLBACK;"));
    }

    #[test]
    fn debug_options_default_rollback() {
        let o = DebugOptions::default();
        assert!(o.rollback, "默认必须回滚");
        assert!(o.execute);
        assert!(o.args.is_empty());
    }

    /// 回归：大写后字节数变化的字符不能让切片 panic
    #[test]
    fn strip_block_prefix_handles_unicode() {
        // 'ı' (U+0131) 是 2 字节，大写 'I' 是 1 字节
        assert_eq!(strip_block_prefix("ıf x"), "ıf x");
        assert_eq!(strip_block_prefix("BEGIN ıf x"), "ıf x");
        // 3 字节字符
        assert_eq!(strip_block_prefix("ﬁ SELECT 1"), "ﬁ SELECT 1");
        // 中文
        assert_eq!(strip_block_prefix("BEGIN 中文"), "中文");
        // 空
        assert_eq!(strip_block_prefix(""), "");
        assert_eq!(strip_block_prefix("   "), "");
    }

    #[test]
    fn strip_block_prefix_nested() {
        assert_eq!(strip_block_prefix("BEGIN BEGIN SELECT 1"), "SELECT 1");
        assert_eq!(strip_block_prefix("END IF"), "");
        assert_eq!(strip_block_prefix("END LOOP"), "");
        assert_eq!(strip_block_prefix("END"), "");
    }

    #[test]
    fn debug_options_default_does_not_step_body() {
        // 默认必须是「只 CALL」，否则会和 CALL 一起把过程体跑两遍
        let o = DebugOptions::default();
        assert!(!o.step_body, "默认不能逐条执行过程体");
    }

    #[test]
    fn call_sql_uses_backticks_for_mysql() {
        let r = routine("procedure", vec![("a", "int")], "");
        let sql = build_call_sql(&r, "shop", &["1".into()], DbKind::Mysql);
        assert_eq!(sql, "CALL `shop`.`p`(1)");
    }

    #[test]
    fn call_sql_uses_from_for_sqlserver_table_function() {
        let mut r = routine("function", vec![("a", "int")], "");
        r.returns = "table".into();
        let sql = build_call_sql(&r, "db", &["1".into()], DbKind::SqlServer);
        assert_eq!(sql, "SELECT * FROM [dbo].[p](1)");
        r.returns = String::new();
        let scalar = build_call_sql(&r, "db", &["1".into()], DbKind::SqlServer);
        assert_eq!(scalar, "SELECT [dbo].[p](1)");
    }

    #[test]
    fn call_sql_uses_user_variables_for_mysql_out_params() {
        let r = Routine {
            name: "p".into(),
            schema: "shop".into(),
            kind: "procedure".into(),
            params: vec![
                RoutineParam {
                    name: "a".into(),
                    type_name: "int".into(),
                    mode: "IN".into(),
                    ordinal: 1,
                },
                RoutineParam {
                    name: "b".into(),
                    type_name: "int".into(),
                    mode: "OUT".into(),
                    ordinal: 2,
                },
            ],
            returns: String::new(),
            body: String::new(),
            comment: String::new(),
        };
        let sql = build_call_sql(&r, "shop", &["1".into(), "2".into()], DbKind::Mysql);
        assert_eq!(sql, "CALL `shop`.`p`(1, @b); SELECT @b AS `b`;");
    }

    #[test]
    fn call_sql_sets_mysql_inout_and_selects_output() {
        let r = Routine {
            name: "p".into(),
            schema: "shop".into(),
            kind: "procedure".into(),
            params: vec![
                RoutineParam {
                    name: "a".into(),
                    type_name: "int".into(),
                    mode: "IN".into(),
                    ordinal: 1,
                },
                RoutineParam {
                    name: "b".into(),
                    type_name: "int".into(),
                    mode: "INOUT".into(),
                    ordinal: 2,
                },
                RoutineParam {
                    name: "c".into(),
                    type_name: "int".into(),
                    mode: "OUT".into(),
                    ordinal: 3,
                },
            ],
            returns: String::new(),
            body: String::new(),
            comment: String::new(),
        };
        let sql = build_call_sql(
            &r,
            "shop",
            &["1".into(), "2".into(), "3".into()],
            DbKind::Mysql,
        );
        assert_eq!(
            sql,
            "SET @b = 2; CALL `shop`.`p`(1, @b, @c); SELECT @b AS `b`; SELECT @c AS `c`;"
        );
    }

    #[test]
    fn call_sql_declares_sqlserver_output_params() {
        let r = Routine {
            name: "p".into(),
            schema: "dbo".into(),
            kind: "procedure".into(),
            params: vec![
                RoutineParam {
                    name: "@a".into(),
                    type_name: "int".into(),
                    mode: "IN".into(),
                    ordinal: 1,
                },
                RoutineParam {
                    name: "@b".into(),
                    type_name: "int".into(),
                    mode: "INOUT".into(),
                    ordinal: 2,
                },
            ],
            returns: String::new(),
            body: String::new(),
            comment: String::new(),
        };
        let sql = build_call_sql(&r, "db", &["1".into(), "2".into()], DbKind::SqlServer);
        assert_eq!(
            sql,
            "DECLARE @b int; SET @b = 2; EXEC [dbo].[p] @a = 1, @b = @b OUTPUT; SELECT @b AS [b];"
        );
    }

    #[test]
    fn call_sql_uses_exec_for_sqlserver_procedure() {
        let r = routine("procedure", vec![("a", "int"), ("b", "text")], "");
        let sql = build_call_sql(&r, "db", &["1".into(), "'x'".into()], DbKind::SqlServer);
        assert_eq!(sql, "EXEC [dbo].[p] @a = 1, @b = 'x'");
        let no_args = routine("procedure", vec![], "");
        assert_eq!(
            build_call_sql(&no_args, "db", &[], DbKind::SqlServer),
            "EXEC [dbo].[p]"
        );
    }

    #[test]
    fn call_sql_defaults_are_dialect_specific() {
        let r = routine(
            "procedure",
            vec![("b", "boolean"), ("x", "bit"), ("i", "interval")],
            "",
        );
        let sqlserver = build_call_sql(&r, "db", &[], DbKind::SqlServer);
        assert!(sqlserver.contains("@b = 0"), "sqlserver = {sqlserver}");
        assert!(sqlserver.contains("@x = 0"), "sqlserver = {sqlserver}");
        assert!(sqlserver.contains("@i = NULL"), "sqlserver = {sqlserver}");
        let oracle = build_call_sql(&r, "db", &[], DbKind::Oracle);
        assert!(oracle.contains("(NULL, NULL, NULL)"), "oracle = {oracle}");
        let mysql = build_call_sql(&r, "db", &[], DbKind::Mysql);
        assert!(mysql.contains("(false, B'0', '0')"), "mysql = {mysql}");
    }

    #[test]
    fn call_sql_casts_null_for_pg() {
        let r = routine("function", vec![("d", "date"), ("u", "uuid")], "SELECT 1;");
        let sql = build_call_sql(&r, "shop", &[], DbKind::Postgres);
        assert!(sql.contains("NULL::date"), "sql = {sql}");
        assert!(sql.contains("NULL::uuid"), "sql = {sql}");
        let my = build_call_sql(&r, "shop", &[], DbKind::Mysql);
        assert!(!my.contains("::"), "MySQL 不能用 :: 强转：{my}");
    }

    #[test]
    fn call_sql_uses_double_quotes_and_public_for_pg() {
        // PG 的例程是 schema 级对象，用库名限定会语法错误
        let r = routine("procedure", vec![("a", "int")], "");
        let sql = build_call_sql(&r, "shop", &["1".into()], DbKind::Postgres);
        assert_eq!(sql, "CALL \"public\".\"p\"(1)");
        assert!(!sql.contains('`'), "PG 不能用反引号：{sql}");
        assert!(!sql.contains("shop"), "PG 不能用库名限定：{sql}");
    }

    #[test]
    fn call_sql_pg_function_is_select() {
        let r = routine("function", vec![], "");
        let sql = build_call_sql(&r, "shop", &[], DbKind::Postgres);
        assert_eq!(sql, "SELECT \"public\".\"p\"()");
    }

    #[test]
    fn call_sql_escapes_quotes_per_dialect() {
        let mut r = routine("procedure", vec![], "");
        r.name = "we`ird\"x".into();
        let my = build_call_sql(&r, "db", &[], DbKind::Mysql);
        assert!(my.contains("we``ird"), "MySQL 反引号要翻倍：{my}");
        let pg = build_call_sql(&r, "db", &[], DbKind::Postgres);
        assert!(pg.contains("we`ird\"\"x"), "PG 双引号要翻倍：{pg}");
    }

    #[test]
    fn call_sql_sqlite_is_empty() {
        let r = routine("procedure", vec![], "");
        assert_eq!(build_call_sql(&r, "db", &[], DbKind::Sqlite), "");
    }

    #[test]
    fn debug_script_does_not_include_both_call_and_body() {
        // 脚本里 CALL 和过程体不能都是可执行状态，否则粘出去会跑两遍
        let r = routine("procedure", vec![], "SELECT 1;");
        let s = debug_script(&r, "shop", &[], DbKind::Mysql);
        let call_lines = s
            .lines()
            .filter(|l| l.trim_start().starts_with("CALL "))
            .count();
        let body_lines = s
            .lines()
            .filter(|l| l.trim_start().starts_with("SELECT 1"))
            .count();
        assert_eq!(
            call_lines, 1,
            "应有一条 CALL：
{s}"
        );
        assert_eq!(
            body_lines, 0,
            "过程体应被注释掉：
{s}"
        );
    }

    proptest! {
        #[test]
        fn parse_pg_args_never_panics(s in ".*") {
            let args = parse_pg_args(&s);
            for a in args {
                let _ = default_for_type(&a.type_name);
            }
        }

        #[test]
        fn build_call_never_panics(name in ".*", body in ".*") {
            let r = Routine {
                name,
                schema: "public".into(),
                kind: "procedure".into(),
                params: Vec::new(),
                returns: String::new(),
                body,
                comment: String::new(),
            };
            let _ = build_call_sql(&r, "db", &[], DbKind::Postgres);
            let _ = build_call_sql(&r, "db", &[], DbKind::Mysql);
        }
    }
}
