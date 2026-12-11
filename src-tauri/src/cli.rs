//! 命令列界面（headless，对齐 Navicat 17 第 21 章「命令列界面」）。
//!
//! 设计要点：
//! - **不启动 Tauri**。`main.rs` 在进入 GUI 之前先判断是不是 CLI 调用，
//!   是就直接跑完退出，不创建窗口、不注册插件。
//! - **复用同一套元数据库**。连接配置、密码（系统密钥库）和 GUI 完全共享，
//!   CLI 里能用的连接就是 GUI 里配好的连接，不需要第二份配置。
//! - **输出格式纯函数化**。`format_table` / `format_csv` / `format_tsv` /
//!   `format_json` 都不碰 IO，便于单测。
//! - **参数解析手写**。不引入 clap：只有 6 个命令、十来个开关，
//!   手写解析器反而更小更可控，也省一个依赖。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::driver::CellValue;
use crate::error::{AppError, Result};
use crate::session::SessionManager;
use crate::store::Store;

/// 支持的子命令
const COMMANDS: &[&str] = &[
    "query",
    "exec",
    "list-connections",
    "list-databases",
    "list-tables",
    "help",
];

const HELP: &str = "\
DB Studio 命令列界面

用法:
  dbstudio <命令> [选项]

命令:
  query              执行查询并输出结果
  exec               执行 DDL / DML，只输出影响行数
  list-connections   列出已保存的连接
  list-databases     列出某个连接的数据库
  list-tables        列出某个库的表
  help               显示本帮助

通用选项:
  --conn <名称|ID>   连接名或连接 ID（必填，list-connections 除外）
  --db <库名>        覆盖连接里配置的默认库
  --sql <SQL>        要执行的 SQL
  --file <路径>      从文件读 SQL（与 --sql 二选一）
  --format <格式>    table | csv | json | tsv（默认 table）
  --out <路径>       写到文件而不是标准输出
  --max-rows <N>     最多取多少行（默认 10000）
  -h, --help         显示帮助
  -V, --version      显示版本

示例:
  dbstudio list-connections
  dbstudio query --conn 本地MySQL --sql \"SELECT * FROM users LIMIT 10\"
  dbstudio query --conn 本地MySQL --db shop --sql \"SELECT 1\" --format json
  dbstudio exec  --conn 本地MySQL --file migrate.sql
";

// ---------------------------------------------------------------- 参数解析

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CliArgs {
    pub command: String,
    pub flags: HashMap<String, String>,
    pub positional: Vec<String>,
}

/// 需要取值的开关
const VALUE_FLAGS: &[&str] = &["conn", "db", "sql", "file", "format", "out", "max-rows"];

/// 布尔开关。未列出的 `--xxx` 一律报错，避免把 `--formt json` 这种拼写错误静默吞掉。
const BOOL_FLAGS: &[&str] = &["help", "version"];

/// 解析 `--key value` / `--key=value` / `-h` / `-V`。
///
/// 规则：
/// - 第一个非开关参数是子命令
/// - 其余非开关参数进 `positional`
/// - 取值开关后面缺值 → 报错（不静默当空串）
pub fn parse_args(args: &[String]) -> Result<CliArgs> {
    let mut out = CliArgs::default();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if let Some(rest) = a.strip_prefix("--") {
            let (key, inline) = match rest.split_once('=') {
                Some((k, v)) => (k.to_string(), Some(v.to_string())),
                None => (rest.to_string(), None),
            };
            if VALUE_FLAGS.contains(&key.as_str()) {
                let v = match inline {
                    Some(v) => v,
                    None => {
                        i += 1;
                        args.get(i)
                            .cloned()
                            .ok_or_else(|| AppError::BadInput(format!("--{key} 缺少取值")))?
                    }
                };
                out.flags.insert(key, v);
            } else if BOOL_FLAGS.contains(&key.as_str()) {
                out.flags
                    .insert(key, inline.unwrap_or_else(|| "true".into()));
            } else {
                return Err(AppError::BadInput(format!("未知选项: --{key}")));
            }
        } else if a == "-h" {
            out.flags.insert("help".into(), "true".into());
        } else if a == "-V" {
            out.flags.insert("version".into(), "true".into());
        } else if a.starts_with('-') && a.len() > 1 {
            return Err(AppError::BadInput(format!("未知选项: {a}")));
        } else if out.command.is_empty() {
            out.command = a.clone();
        } else {
            out.positional.push(a.clone());
        }
        i += 1;
    }
    Ok(out)
}

/// 这次启动是不是 CLI 调用（而不是 GUI）。
///
/// 判据：第一个非开关参数是已知子命令，或者带了 `--help` / `--version`。
/// `dbstudio://connect?...` 这种 URI 参数不算，它要走 GUI。
pub fn is_cli_invocation(args: &[String]) -> bool {
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "-h" || a == "--help" || a == "-V" || a == "--version" {
            return true;
        }
        if a.starts_with("--") {
            // 取值开关要跳过它的值，避免把值当成子命令
            let key = a.trim_start_matches("--").split('=').next().unwrap_or("");
            if VALUE_FLAGS.contains(&key) && !a.contains('=') {
                i += 1;
            }
            i += 1;
            continue;
        }
        if a.starts_with('-') {
            i += 1;
            continue;
        }
        return COMMANDS.contains(&a.as_str());
    }
    false
}

// ---------------------------------------------------------------- 输出格式

/// 终端显示宽度：CJK 字符按 2 列算，否则表格会错位
fn display_width(s: &str) -> usize {
    s.chars()
        .map(|c| if (c as u32) > 0x2e80 { 2 } else { 1 })
        .sum()
}

fn pad(s: &str, width: usize) -> String {
    let w = display_width(s);
    format!("{s}{}", " ".repeat(width.saturating_sub(w)))
}

/// 单元格转显示文本；NULL 显示成 `NULL`（和 Navicat 网格一致）
pub fn cell_text(v: &CellValue) -> String {
    match v {
        CellValue::Null => "NULL".into(),
        CellValue::Bytes { len, .. } => format!("<BLOB {len} bytes>"),
        other => other.as_text().unwrap_or_default(),
    }
}

/// 单元格转 JSON；NULL 是 `null`，数字保持数字类型
pub fn cell_json(v: &CellValue) -> serde_json::Value {
    use serde_json::Value as J;
    match v {
        CellValue::Null => J::Null,
        CellValue::Int(i) => J::from(*i),
        CellValue::UInt(u) => J::from(*u),
        CellValue::Float(f) => {
            if f.is_finite() {
                serde_json::Number::from_f64(*f)
                    .map(J::Number)
                    .unwrap_or(J::Null)
            } else {
                J::Null
            }
        }
        CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => J::String(s.clone()),
        CellValue::Bytes { len, preview, .. } => J::String(format!("<BLOB {len} bytes> {preview}")),
    }
}

/// 对齐表格（表头 + 分隔线 + 数据行）
pub fn format_table(headers: &[String], rows: &[Vec<String>]) -> String {
    if headers.is_empty() {
        return String::new();
    }
    let mut widths: Vec<usize> = headers.iter().map(|h| display_width(h)).collect();
    for r in rows {
        for (i, c) in r.iter().enumerate() {
            if i < widths.len() {
                widths[i] = widths[i].max(display_width(c));
            }
        }
    }
    let mut out = String::new();
    out.push_str(
        &headers
            .iter()
            .enumerate()
            .map(|(i, h)| pad(h, widths[i]))
            .collect::<Vec<_>>()
            .join("  "),
    );
    out.push('\n');
    out.push_str(
        &widths
            .iter()
            .map(|w| "-".repeat(*w))
            .collect::<Vec<_>>()
            .join("  "),
    );
    out.push('\n');
    for r in rows {
        out.push_str(
            &r.iter()
                .enumerate()
                .map(|(i, c)| pad(c, widths.get(i).copied().unwrap_or(0)))
                .collect::<Vec<_>>()
                .join("  "),
        );
        out.push('\n');
    }
    out
}

fn csv_field(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// RFC 4180 风格 CSV
pub fn format_csv(headers: &[String], rows: &[Vec<String>]) -> String {
    let mut out = String::new();
    out.push_str(
        &headers
            .iter()
            .map(|h| csv_field(h))
            .collect::<Vec<_>>()
            .join(","),
    );
    out.push('\n');
    for r in rows {
        out.push_str(&r.iter().map(|c| csv_field(c)).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    out
}

/// TSV：制表符和换行会破坏列结构，替换成空格
pub fn format_tsv(headers: &[String], rows: &[Vec<String>]) -> String {
    let clean = |s: &str| s.replace(['\t', '\n', '\r'], " ");
    let mut out = String::new();
    out.push_str(
        &headers
            .iter()
            .map(|h| clean(h))
            .collect::<Vec<_>>()
            .join("\t"),
    );
    out.push('\n');
    for r in rows {
        out.push_str(&r.iter().map(|c| clean(c)).collect::<Vec<_>>().join("\t"));
        out.push('\n');
    }
    out
}

/// JSON 数组（每行一个对象）
pub fn format_json(headers: &[String], rows: &[Vec<serde_json::Value>]) -> String {
    let arr: Vec<serde_json::Value> = rows
        .iter()
        .map(|r| {
            let mut o = serde_json::Map::new();
            for (i, h) in headers.iter().enumerate() {
                o.insert(
                    h.clone(),
                    r.get(i).cloned().unwrap_or(serde_json::Value::Null),
                );
            }
            serde_json::Value::Object(o)
        })
        .collect();
    serde_json::to_string_pretty(&arr).unwrap_or_else(|_| "[]".into())
}

// ---------------------------------------------------------------- 路径

/// 元数据库所在目录。必须和 GUI 的 `app.path().app_data_dir()` 一致，
/// 否则 CLI 看不到 GUI 里配好的连接。
pub fn app_data_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(crate::APP_IDENTIFIER)
}

// ---------------------------------------------------------------- 执行

fn usage_err(msg: impl Into<String>) -> i32 {
    eprintln!("错误: {}", msg.into());
    eprintln!("用 `dbstudio --help` 查看用法");
    2
}

fn fail(e: impl std::fmt::Display) -> i32 {
    eprintln!("错误: {e}");
    1
}

/// CLI 入口。返回进程退出码：0 成功 / 1 运行失败 / 2 用法错误。
pub fn run(args: &[String]) -> i32 {
    #[cfg(windows)]
    attach_console();
    crate::init_crypto_provider();

    let parsed = match parse_args(args) {
        Ok(p) => p,
        Err(e) => return usage_err(e.to_string()),
    };

    if parsed.flags.contains_key("help") || parsed.command == "help" {
        print!("{HELP}");
        return 0;
    }
    if parsed.flags.contains_key("version") {
        println!("DB Studio {}", env!("CARGO_PKG_VERSION"));
        return 0;
    }
    if parsed.command.is_empty() {
        return usage_err("缺少命令");
    }

    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(e) => return fail(e),
    };
    rt.block_on(async_main(&parsed))
}

async fn async_main(a: &CliArgs) -> i32 {
    let db_path = app_data_dir().join("dbstudio.db");
    if !db_path.exists() {
        return fail(format!(
            "找不到元数据库 {}（先用图形界面创建连接）",
            db_path.display()
        ));
    }
    let store = match Store::open(&db_path) {
        Ok(s) => s,
        Err(e) => return fail(e),
    };

    match a.command.as_str() {
        "list-connections" => cmd_list_connections(&store, a),
        "query" | "exec" => cmd_sql(&store, a).await,
        "list-databases" => cmd_list_databases(&store, a).await,
        "list-tables" => cmd_list_tables(&store, a).await,
        other => usage_err(format!("未知命令: {other}")),
    }
}

/// 按 ID 或名称找连接；名称重复时报错而不是随便挑一个
fn resolve_conn(store: &Store, key: &str) -> Result<crate::store::ConnectionRow> {
    let all = store.list_connections()?;
    if let Some(c) = all.iter().find(|c| c.id == key) {
        return Ok(c.clone());
    }
    let hits: Vec<_> = all
        .iter()
        .filter(|c| c.name.eq_ignore_ascii_case(key))
        .collect();
    match hits.len() {
        1 => Ok(hits[0].clone()),
        0 => Err(AppError::BadInput(format!(
            "找不到连接「{key}」，已保存的连接：{}",
            all.iter()
                .map(|c| c.name.as_str())
                .collect::<Vec<_>>()
                .join("、")
        ))),
        _ => Err(AppError::BadInput(format!(
            "连接名「{key}」不唯一，请改用连接 ID"
        ))),
    }
}

fn cmd_list_connections(store: &Store, a: &CliArgs) -> i32 {
    let all = match store.list_connections() {
        Ok(v) => v,
        Err(e) => return fail(e),
    };
    let headers = ["名称", "类型", "主机", "端口", "用户", "默认库", "ID"]
        .map(String::from)
        .to_vec();
    let rows: Vec<Vec<String>> = all
        .iter()
        .map(|c| {
            vec![
                c.name.clone(),
                format!("{:?}", c.kind).to_lowercase(),
                if c.kind == crate::driver::DbKind::Sqlite {
                    c.file.clone().unwrap_or_default()
                } else {
                    c.host.clone()
                },
                if c.kind == crate::driver::DbKind::Sqlite {
                    String::new()
                } else {
                    c.port.to_string()
                },
                c.username.clone(),
                c.database.clone().unwrap_or_default(),
                c.id.clone(),
            ]
        })
        .collect();
    emit(a, &headers, &rows)
}

async fn cmd_list_databases(store: &Store, a: &CliArgs) -> i32 {
    let Some(key) = a.flags.get("conn") else {
        return usage_err("list-databases 需要 --conn");
    };
    let conn = match resolve_conn(store, key) {
        Ok(c) => c,
        Err(e) => return fail(e),
    };
    let (sessions, handle) = match open_session(store, &conn, a).await {
        Ok(v) => v,
        Err(code) => return code,
    };
    let res = handle.list_databases().await;
    sessions.close("cli").await;
    match res {
        Ok(dbs) => {
            let headers = vec!["数据库".to_string()];
            let rows: Vec<Vec<String>> = dbs.into_iter().map(|d| vec![d]).collect();
            emit(a, &headers, &rows)
        }
        Err(e) => fail(e),
    }
}

async fn cmd_list_tables(store: &Store, a: &CliArgs) -> i32 {
    let Some(key) = a.flags.get("conn") else {
        return usage_err("list-tables 需要 --conn");
    };
    let Some(db) = a.flags.get("db") else {
        return usage_err("list-tables 需要 --db");
    };
    let conn = match resolve_conn(store, key) {
        Ok(c) => c,
        Err(e) => return fail(e),
    };
    let (sessions, handle) = match open_session(store, &conn, a).await {
        Ok(v) => v,
        Err(code) => return code,
    };
    let res = handle.list_tables(db).await;
    sessions.close("cli").await;
    match res {
        Ok(tables) => {
            let headers = ["名称", "类型", "行数", "引擎", "注释"]
                .map(String::from)
                .to_vec();
            let rows: Vec<Vec<String>> = tables
                .into_iter()
                .map(|t| {
                    vec![
                        t.name,
                        t.kind,
                        t.rows.map(|n| n.to_string()).unwrap_or_default(),
                        t.engine.unwrap_or_default(),
                        t.comment.unwrap_or_default(),
                    ]
                })
                .collect();
            emit(a, &headers, &rows)
        }
        Err(e) => fail(e),
    }
}

async fn cmd_sql(store: &Store, a: &CliArgs) -> i32 {
    let Some(key) = a.flags.get("conn") else {
        return usage_err("query / exec 需要 --conn");
    };
    let sql = match read_sql(a) {
        Ok(s) => s,
        Err(code) => return code,
    };
    let conn = match resolve_conn(store, key) {
        Ok(c) => c,
        Err(e) => return fail(e),
    };
    let (sessions, handle) = match open_session(store, &conn, a).await {
        Ok(v) => v,
        Err(code) => return code,
    };

    let code = if a.command == "exec" {
        match handle.exec(&sql).await {
            Ok(n) => {
                let headers = vec!["影响行数".to_string()];
                let rows = vec![vec![n.to_string()]];
                emit(a, &headers, &rows)
            }
            Err(e) => fail(e),
        }
    } else {
        let max = a
            .flags
            .get("max-rows")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(10_000);
        match handle.query_rows(&sql, max).await {
            Ok((cols, rows)) => {
                let headers: Vec<String> = cols.into_iter().map(|c| c.name).collect();
                let fmt = a.flags.get("format").map(|s| s.as_str()).unwrap_or("table");
                if fmt == "json" {
                    let jrows: Vec<Vec<serde_json::Value>> = rows
                        .iter()
                        .map(|r| r.iter().map(cell_json).collect())
                        .collect();
                    write_out(a, &format_json(&headers, &jrows))
                } else {
                    let srows: Vec<Vec<String>> = rows
                        .iter()
                        .map(|r| r.iter().map(cell_text).collect())
                        .collect();
                    let text = match fmt {
                        "csv" => format_csv(&headers, &srows),
                        "tsv" => format_tsv(&headers, &srows),
                        "table" => format_table(&headers, &srows),
                        other => {
                            sessions.close("cli").await;
                            return usage_err(format!("未知格式: {other}"));
                        }
                    };
                    write_out(a, &text)
                }
            }
            Err(e) => fail(e),
        }
    };
    sessions.close("cli").await;
    code
}

fn read_sql(a: &CliArgs) -> std::result::Result<String, i32> {
    match (a.flags.get("sql"), a.flags.get("file")) {
        (Some(_), Some(_)) => Err(usage_err("--sql 和 --file 只能给一个")),
        (Some(s), None) => Ok(s.clone()),
        (None, Some(p)) => {
            std::fs::read_to_string(p).map_err(|e| usage_err(format!("读不了 {p}: {e}")))
        }
        (None, None) => Err(usage_err("需要 --sql 或 --file")),
    }
}

/// 建会话；失败时返回退出码
async fn open_session(
    store: &Store,
    conn: &crate::store::ConnectionRow,
    a: &CliArgs,
) -> std::result::Result<
    (
        SessionManager,
        std::sync::Arc<dyn crate::driver::Connection>,
    ),
    i32,
> {
    let mut cfg = match store.conn_config(&conn.id) {
        Ok(c) => c,
        Err(e) => return Err(fail(e)),
    };
    // --db 覆盖连接里配置的默认库
    if let Some(db) = a.flags.get("db") {
        cfg.database = Some(db.clone());
    }
    let sessions = SessionManager::new();
    match sessions.open("cli", cfg).await {
        Ok(h) => Ok((sessions, h)),
        Err(e) => Err(fail(format!("连接「{}」失败: {e}", conn.name))),
    }
}

/// 统一输出：有 --out 写文件，否则打标准输出
fn emit(a: &CliArgs, headers: &[String], rows: &[Vec<String>]) -> i32 {
    let fmt = a.flags.get("format").map(|s| s.as_str()).unwrap_or("table");
    let text = match fmt {
        "csv" => format_csv(headers, rows),
        "tsv" => format_tsv(headers, rows),
        "json" => {
            let jrows: Vec<Vec<serde_json::Value>> = rows
                .iter()
                .map(|r| {
                    r.iter()
                        .map(|c| serde_json::Value::String(c.clone()))
                        .collect()
                })
                .collect();
            format_json(headers, &jrows)
        }
        _ => format_table(headers, rows),
    };
    write_out(a, &text)
}

fn write_out(a: &CliArgs, text: &str) -> i32 {
    // CSV 写文件时加 UTF-8 BOM，Excel 双击打开中文不乱码
    let fmt = a.flags.get("format").map(|s| s.as_str()).unwrap_or("table");
    let with_bom = fmt == "csv" && a.flags.contains_key("out");
    match a.flags.get("out") {
        Some(p) => {
            let path = Path::new(p);
            let res = if with_bom {
                use std::io::Write;
                std::fs::File::create(path).and_then(|mut f| {
                    f.write_all(b"\xEF\xBB\xBF")?;
                    f.write_all(text.as_bytes())
                })
            } else {
                std::fs::write(path, text)
            };
            match res {
                Ok(()) => {
                    eprintln!("已写入 {p}");
                    0
                }
                Err(e) => fail(format!("写不了 {p}: {e}")),
            }
        }
        None => {
            print!("{text}");
            0
        }
    }
}

/// Windows 上 release 版是 `windows_subsystem = "windows"`，没有控制台。
/// CLI 模式下手动挂到父进程的控制台，输出才看得见。
#[cfg(windows)]
fn attach_console() {
    use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    fn args(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn parse_basic_command() {
        let a = parse_args(&args(&["query", "--conn", "本地", "--sql", "SELECT 1"])).unwrap();
        assert_eq!(a.command, "query");
        assert_eq!(a.flags.get("conn").unwrap(), "本地");
        assert_eq!(a.flags.get("sql").unwrap(), "SELECT 1");
    }

    #[test]
    fn parse_inline_value() {
        let a = parse_args(&args(&["query", "--conn=abc", "--format=json"])).unwrap();
        assert_eq!(a.flags.get("conn").unwrap(), "abc");
        assert_eq!(a.flags.get("format").unwrap(), "json");
    }

    #[test]
    fn parse_short_flags() {
        assert!(
            parse_args(&args(&["-h"]))
                .unwrap()
                .flags
                .contains_key("help")
        );
        assert!(
            parse_args(&args(&["-V"]))
                .unwrap()
                .flags
                .contains_key("version")
        );
    }

    #[test]
    fn parse_missing_value_is_error() {
        let e = parse_args(&args(&["query", "--conn"])).unwrap_err();
        assert!(e.to_string().contains("缺少取值"));
    }

    #[test]
    fn parse_unknown_flag_is_error() {
        assert!(parse_args(&args(&["query", "--nope"])).is_err());
        // 拼写错误的取值开关不能被当成布尔开关静默吞掉
        let e = parse_args(&args(&["query", "--formt", "json"])).unwrap_err();
        assert!(e.to_string().contains("未知选项"));
    }

    #[test]
    fn parse_bool_flags() {
        assert!(
            parse_args(&args(&["--help"]))
                .unwrap()
                .flags
                .contains_key("help")
        );
        assert!(
            parse_args(&args(&["--version"]))
                .unwrap()
                .flags
                .contains_key("version")
        );
    }

    #[test]
    fn parse_positional_after_command() {
        let a = parse_args(&args(&["query", "extra", "--conn", "x"])).unwrap();
        assert_eq!(a.command, "query");
        assert_eq!(a.positional, vec!["extra".to_string()]);
    }

    #[test]
    fn cli_detection_by_command() {
        assert!(is_cli_invocation(&args(&["query", "--conn", "x"])));
        assert!(is_cli_invocation(&args(&["list-connections"])));
        assert!(is_cli_invocation(&args(&["--help"])));
        assert!(is_cli_invocation(&args(&["-V"])));
    }

    #[test]
    fn cli_detection_ignores_gui_launch() {
        assert!(!is_cli_invocation(&[]));
        // 连接 URI 要走 GUI，不能被当成 CLI
        assert!(!is_cli_invocation(&args(&[
            "dbstudio://connect?kind=mysql&host=h"
        ])));
        assert!(!is_cli_invocation(&args(&["--conn", "query"])));
    }

    #[test]
    fn cli_detection_skips_flag_values() {
        // --conn 的值恰好叫 query，不能被当成子命令
        assert!(!is_cli_invocation(&args(&["--conn", "query"])));
        // 但后面真的跟了子命令就要认出来
        assert!(is_cli_invocation(&args(&["--conn", "x", "query"])));
    }

    #[test]
    fn table_aligns_cjk() {
        let out = format_table(
            &["名称".into(), "n".into()],
            &[vec!["订单".into(), "1".into()]],
        );
        let lines: Vec<&str> = out.lines().collect();
        // 表头与数据行的显示宽度一致
        assert_eq!(display_width(lines[0]), display_width(lines[2]));
    }

    #[test]
    fn table_empty_headers() {
        assert_eq!(format_table(&[], &[]), "");
    }

    #[test]
    fn csv_quotes_special_fields() {
        let out = format_csv(
            &["a".into(), "b".into()],
            &[vec!["x,y".into(), "he said \"hi\"".into()]],
        );
        assert!(out.contains("\"x,y\""));
        assert!(out.contains("\"he said \"\"hi\"\"\""));
    }

    #[test]
    fn csv_plain_fields_unquoted() {
        let out = format_csv(&["a".into()], &[vec!["plain".into()]]);
        assert_eq!(out, "a\nplain\n");
    }

    #[test]
    fn tsv_strips_tabs_and_newlines() {
        let out = format_tsv(&["a".into()], &[vec!["x\ty\nz".into()]]);
        assert_eq!(out, "a\nx y z\n");
    }

    #[test]
    fn json_keeps_types() {
        let out = format_json(
            &["n".into(), "s".into(), "z".into()],
            &[vec![
                serde_json::json!(42),
                serde_json::json!("hi"),
                serde_json::Value::Null,
            ]],
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v[0]["n"], 42);
        assert_eq!(v[0]["s"], "hi");
        assert!(v[0]["z"].is_null());
    }

    #[test]
    fn cell_text_null_and_blob() {
        assert_eq!(cell_text(&CellValue::Null), "NULL");
        assert_eq!(
            cell_text(&CellValue::Bytes {
                len: 12,
                preview: "AA==".into(),
                raw: vec![]
            }),
            "<BLOB 12 bytes>"
        );
        assert_eq!(cell_text(&CellValue::Int(7)), "7");
    }

    #[test]
    fn cell_json_types() {
        assert!(cell_json(&CellValue::Null).is_null());
        assert_eq!(cell_json(&CellValue::Int(3)), serde_json::json!(3));
        assert_eq!(cell_json(&CellValue::Float(1.5)), serde_json::json!(1.5));
        // NaN / Infinity 不是合法 JSON，退回 null
        assert!(cell_json(&CellValue::Float(f64::NAN)).is_null());
    }

    #[test]
    fn app_data_dir_ends_with_identifier() {
        let d = app_data_dir();
        assert_eq!(
            d.file_name().and_then(|s| s.to_str()),
            Some(crate::APP_IDENTIFIER)
        );
    }

    /// 契约测试：CLI 的目录名必须和 tauri.conf.json 的 identifier 一致，
    /// 否则 CLI 读不到 GUI 建的元数据库。
    #[test]
    fn identifier_matches_tauri_conf() {
        let conf = include_str!("../tauri.conf.json");
        let v: serde_json::Value = serde_json::from_str(conf).unwrap();
        assert_eq!(v["identifier"].as_str().unwrap(), crate::APP_IDENTIFIER);
    }
}
