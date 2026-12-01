//! 模式分析（对齐 Navicat 的 Schema Analysis）。
//!
//! 检查库结构的健康度，输出可执行的改进建议：
//! - 表没有主键
//! - 表没有索引（但行数不小）
//! - 冗余索引（一个索引的列是另一个的前缀）
//! - 重复索引（列完全相同）
//! - 未使用的外键列没有索引
//! - 列名不符合命名规范（驼峰/中文/保留字）
//! - 可空列占比过高
//! - 大文本列（TEXT/BLOB）与常用列混在一起
//!
//! 设计取舍：**只读分析，不自动改**。每条建议都带「为什么」和「怎么改」，
//! 让用户自己判断——自动改结构风险太高。

use serde::{Deserialize, Serialize};

use crate::driver::{Connection, DbKind};
use crate::error::Result;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    /// 必须修（正确性问题）
    Error,
    /// 建议修（性能问题）
    Warning,
    /// 可选（风格问题）
    Info,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Issue {
    pub severity: Severity,
    /// 规则 id，便于前端分组/过滤
    pub rule: String,
    pub table: String,
    /// 涉及的列/索引，空表示整表
    pub target: String,
    pub message: String,
    /// 怎么改
    pub suggestion: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableSummary {
    pub table: String,
    pub columns: usize,
    pub indexes: usize,
    pub has_pk: bool,
    pub nullable_columns: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalysisResult {
    pub db: String,
    pub tables: Vec<TableSummary>,
    pub issues: Vec<Issue>,
    /// 健康分 0~100
    pub score: u8,
    pub errors: usize,
    pub warnings: usize,
    pub infos: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct AnalysisOptions {
    /// 行数超过这个才检查「缺索引」
    #[serde(default = "default_big_rows")]
    pub big_table_rows: u64,
    /// 可空列占比超过这个就提示
    #[serde(default = "default_nullable")]
    pub nullable_ratio: f64,
    /// 是否检查命名规范
    #[serde(default = "yes")]
    pub check_naming: bool,
}

fn default_big_rows() -> u64 {
    10_000
}
fn default_nullable() -> f64 {
    0.8
}
fn yes() -> bool {
    true
}

impl Default for AnalysisOptions {
    fn default() -> Self {
        AnalysisOptions {
            big_table_rows: default_big_rows(),
            nullable_ratio: default_nullable(),
            check_naming: yes(),
        }
    }
}

/// 一个索引的列是否是另一个索引列的前缀（且更短）
pub fn is_prefix_of(a: &[String], b: &[String]) -> bool {
    a.len() < b.len() && b.iter().take(a.len()).eq(a.iter())
}

/// 索引列完全相同
pub fn same_columns(a: &[String], b: &[String]) -> bool {
    a.len() == b.len() && a.iter().eq(b.iter())
}

/// 列名是否像驼峰（含大写字母但不在开头）
pub fn looks_camel_case(name: &str) -> bool {
    let mut prev_lower = false;
    for ch in name.chars() {
        if ch.is_uppercase() && prev_lower {
            return true;
        }
        prev_lower = ch.is_lowercase() || ch.is_ascii_digit();
    }
    false
}

/// 列名是否含非 ASCII（中文等）
pub fn has_non_ascii(name: &str) -> bool {
    !name.is_ascii()
}

/// SQL 保留字（**按方言**）。
///
/// 为什么必须分方言：`date` / `time` / `user` / `end` 在 PostgreSQL 和 SQLite 是
/// 保留字，在 MySQL 不是；`rank` / `window` / `recursive` 在 MySQL 8 是保留字，
/// 老版本不是。用一份混合表会两头出错 —— 要么漏报（用户 SQL 报语法错），
/// 要么误报（几乎每个库都刷一屏假警告，用户直接忽略整个模式分析）。
///
/// MySQL 那份直接来自 `information_schema.KEYWORDS WHERE RESERVED = 1`（262 个）。
pub fn reserved_words(kind: DbKind) -> &'static [&'static str] {
    match kind {
        DbKind::Mysql | DbKind::Mariadb => MYSQL_RESERVED,
        DbKind::Postgres | DbKind::Gauss => PG_RESERVED,
        DbKind::SqlServer => SQLSERVER_RESERVED,
        DbKind::Redis => REDIS_RESERVED,
        DbKind::Mongo => MONGO_RESERVED,
        DbKind::Oracle | DbKind::Snowflake | DbKind::Dm => PG_RESERVED,
        DbKind::Sqlite => SQLITE_RESERVED,
    }
}

/// MySQL 8.0 保留字（262 个，来自 information_schema.KEYWORDS）
const MYSQL_RESERVED: &[&str] = &[
    "accessible",
    "add",
    "all",
    "alter",
    "analyze",
    "and",
    "as",
    "asc",
    "asensitive",
    "before",
    "between",
    "bigint",
    "binary",
    "blob",
    "both",
    "by",
    "call",
    "cascade",
    "case",
    "change",
    "char",
    "character",
    "check",
    "collate",
    "column",
    "condition",
    "constraint",
    "continue",
    "convert",
    "create",
    "cross",
    "cube",
    "cume_dist",
    "current_date",
    "current_time",
    "current_timestamp",
    "current_user",
    "cursor",
    "database",
    "databases",
    "day_hour",
    "day_microsecond",
    "day_minute",
    "day_second",
    "dec",
    "decimal",
    "declare",
    "default",
    "delayed",
    "delete",
    "dense_rank",
    "desc",
    "describe",
    "deterministic",
    "distinct",
    "distinctrow",
    "div",
    "double",
    "drop",
    "dual",
    "each",
    "else",
    "elseif",
    "empty",
    "enclosed",
    "escaped",
    "except",
    "exists",
    "exit",
    "explain",
    "false",
    "fetch",
    "first_value",
    "float",
    "float4",
    "float8",
    "for",
    "force",
    "foreign",
    "from",
    "fulltext",
    "function",
    "generated",
    "get",
    "grant",
    "group",
    "grouping",
    "groups",
    "having",
    "high_priority",
    "hour_microsecond",
    "hour_minute",
    "hour_second",
    "if",
    "ignore",
    "in",
    "index",
    "infile",
    "inner",
    "inout",
    "insensitive",
    "insert",
    "int",
    "int1",
    "int2",
    "int3",
    "int4",
    "int8",
    "integer",
    "intersect",
    "interval",
    "into",
    "io_after_gtids",
    "io_before_gtids",
    "is",
    "iterate",
    "join",
    "json_table",
    "key",
    "keys",
    "kill",
    "lag",
    "last_value",
    "lateral",
    "lead",
    "leading",
    "leave",
    "left",
    "like",
    "limit",
    "linear",
    "lines",
    "load",
    "localtime",
    "localtimestamp",
    "lock",
    "long",
    "longblob",
    "longtext",
    "loop",
    "low_priority",
    "master_bind",
    "master_ssl_verify_server_cert",
    "match",
    "maxvalue",
    "mediumblob",
    "mediumint",
    "mediumtext",
    "middleint",
    "minute_microsecond",
    "minute_second",
    "mod",
    "modifies",
    "natural",
    "no_write_to_binlog",
    "not",
    "nth_value",
    "ntile",
    "null",
    "numeric",
    "of",
    "on",
    "optimize",
    "optimizer_costs",
    "option",
    "optionally",
    "or",
    "order",
    "out",
    "outer",
    "outfile",
    "over",
    "partition",
    "percent_rank",
    "precision",
    "primary",
    "procedure",
    "purge",
    "range",
    "rank",
    "read",
    "read_write",
    "reads",
    "real",
    "recursive",
    "references",
    "regexp",
    "release",
    "rename",
    "repeat",
    "replace",
    "require",
    "resignal",
    "restrict",
    "return",
    "revoke",
    "right",
    "rlike",
    "row",
    "row_number",
    "rows",
    "schema",
    "schemas",
    "second_microsecond",
    "select",
    "sensitive",
    "separator",
    "set",
    "show",
    "signal",
    "smallint",
    "spatial",
    "specific",
    "sql",
    "sql_big_result",
    "sql_calc_found_rows",
    "sql_small_result",
    "sqlexception",
    "sqlstate",
    "sqlwarning",
    "ssl",
    "starting",
    "stored",
    "straight_join",
    "system",
    "table",
    "terminated",
    "then",
    "tinyblob",
    "tinyint",
    "tinytext",
    "to",
    "trailing",
    "trigger",
    "true",
    "undo",
    "union",
    "unique",
    "unlock",
    "unsigned",
    "update",
    "usage",
    "use",
    "using",
    "utc_date",
    "utc_time",
    "utc_timestamp",
    "values",
    "varbinary",
    "varchar",
    "varcharacter",
    "varying",
    "virtual",
    "when",
    "where",
    "while",
    "window",
    "with",
    "write",
    "xor",
    "year_month",
    "zerofill",
];

/// PostgreSQL 保留字
const PG_RESERVED: &[&str] = &[
    "all",
    "analyse",
    "analyze",
    "and",
    "any",
    "array",
    "as",
    "asc",
    "asymmetric",
    "both",
    "case",
    "cast",
    "check",
    "collate",
    "column",
    "constraint",
    "create",
    "current_catalog",
    "current_date",
    "current_role",
    "current_time",
    "current_timestamp",
    "current_user",
    "default",
    "deferrable",
    "desc",
    "distinct",
    "do",
    "else",
    "end",
    "except",
    "false",
    "fetch",
    "for",
    "foreign",
    "from",
    "grant",
    "group",
    "having",
    "in",
    "initially",
    "inner",
    "intersect",
    "into",
    "lateral",
    "leading",
    "limit",
    "localtime",
    "localtimestamp",
    "not",
    "null",
    "offset",
    "on",
    "only",
    "or",
    "order",
    "outer",
    "overlaps",
    "placing",
    "primary",
    "references",
    "returning",
    "select",
    "session_user",
    "some",
    "symmetric",
    "table",
    "then",
    "to",
    "trailing",
    "true",
    "union",
    "unique",
    "user",
    "using",
    "variadic",
    "when",
    "where",
    "window",
    "with",
];

/// SQLite 保留字
/// Redis 没有 SQL 保留字
const REDIS_RESERVED: &[&str] = &[];

/// MongoDB 没有 SQL 保留字
const MONGO_RESERVED: &[&str] = &[];

/// SQL Server 常用保留字（T-SQL）
const SQLSERVER_RESERVED: &[&str] = &[
    "add",
    "all",
    "alter",
    "and",
    "any",
    "as",
    "asc",
    "authorization",
    "backup",
    "begin",
    "between",
    "break",
    "browse",
    "bulk",
    "by",
    "cascade",
    "case",
    "check",
    "checkpoint",
    "close",
    "clustered",
    "coalesce",
    "collate",
    "column",
    "commit",
    "compute",
    "constraint",
    "contains",
    "containstable",
    "continue",
    "convert",
    "create",
    "cross",
    "current",
    "current_date",
    "current_time",
    "current_timestamp",
    "current_user",
    "cursor",
    "database",
    "dbcc",
    "deallocate",
    "declare",
    "default",
    "delete",
    "deny",
    "desc",
    "disk",
    "distinct",
    "distributed",
    "double",
    "drop",
    "dump",
    "else",
    "end",
    "errlvl",
    "escape",
    "except",
    "exec",
    "execute",
    "exists",
    "exit",
    "external",
    "fetch",
    "file",
    "fillfactor",
    "for",
    "foreign",
    "freetext",
    "freetexttable",
    "from",
    "full",
    "function",
    "goto",
    "grant",
    "group",
    "having",
    "holdlock",
    "identity",
    "identity_insert",
    "identitycol",
    "if",
    "in",
    "index",
    "inner",
    "insert",
    "intersect",
    "into",
    "is",
    "join",
    "key",
    "kill",
    "left",
    "like",
    "lineno",
    "load",
    "merge",
    "national",
    "nocheck",
    "nonclustered",
    "not",
    "null",
    "nullif",
    "of",
    "off",
    "offsets",
    "on",
    "open",
    "opendatasource",
    "openquery",
    "openrowset",
    "openxml",
    "option",
    "or",
    "order",
    "outer",
    "over",
    "percent",
    "pivot",
    "plan",
    "precision",
    "primary",
    "print",
    "proc",
    "procedure",
    "public",
    "raiserror",
    "read",
    "readtext",
    "reconfigure",
    "references",
    "replication",
    "restore",
    "restrict",
    "return",
    "revert",
    "revoke",
    "right",
    "rollback",
    "rowcount",
    "rowguidcol",
    "rule",
    "save",
    "schema",
    "securityaudit",
    "select",
    "semantickeyphrasetable",
    "semanticsimilaritydetailstable",
    "semanticsimilaritytable",
    "session_user",
    "set",
    "setuser",
    "shutdown",
    "some",
    "statistics",
    "system_user",
    "table",
    "tablesample",
    "textsize",
    "then",
    "to",
    "top",
    "tran",
    "transaction",
    "trigger",
    "truncate",
    "try_convert",
    "tsequal",
    "union",
    "unique",
    "unpivot",
    "update",
    "updatetext",
    "use",
    "user",
    "values",
    "varying",
    "view",
    "waitfor",
    "when",
    "where",
    "while",
    "with",
    "within group",
    "writetext",
];

const SQLITE_RESERVED: &[&str] = &[
    "abort",
    "action",
    "add",
    "after",
    "all",
    "alter",
    "always",
    "analyze",
    "and",
    "as",
    "asc",
    "attach",
    "autoincrement",
    "before",
    "begin",
    "between",
    "by",
    "cascade",
    "case",
    "cast",
    "check",
    "collate",
    "column",
    "commit",
    "conflict",
    "constraint",
    "create",
    "cross",
    "current",
    "current_date",
    "current_time",
    "current_timestamp",
    "database",
    "default",
    "deferrable",
    "deferred",
    "delete",
    "desc",
    "detach",
    "distinct",
    "do",
    "drop",
    "each",
    "else",
    "end",
    "escape",
    "except",
    "exclude",
    "exclusive",
    "exists",
    "explain",
    "fail",
    "filter",
    "first",
    "following",
    "for",
    "foreign",
    "from",
    "full",
    "generated",
    "glob",
    "group",
    "groups",
    "having",
    "if",
    "ignore",
    "immediate",
    "in",
    "index",
    "indexed",
    "initially",
    "inner",
    "insert",
    "instead",
    "intersect",
    "into",
    "is",
    "isnull",
    "join",
    "key",
    "last",
    "left",
    "like",
    "limit",
    "match",
    "materialized",
    "natural",
    "no",
    "not",
    "nothing",
    "notnull",
    "null",
    "nulls",
    "of",
    "offset",
    "on",
    "or",
    "order",
    "others",
    "outer",
    "over",
    "partition",
    "plan",
    "pragma",
    "preceding",
    "primary",
    "query",
    "raise",
    "range",
    "recursive",
    "references",
    "regexp",
    "reindex",
    "release",
    "rename",
    "replace",
    "restrict",
    "returning",
    "right",
    "rollback",
    "row",
    "rows",
    "savepoint",
    "select",
    "set",
    "table",
    "temp",
    "temporary",
    "then",
    "ties",
    "to",
    "transaction",
    "trigger",
    "unbounded",
    "union",
    "unique",
    "update",
    "using",
    "vacuum",
    "values",
    "view",
    "virtual",
    "when",
    "where",
    "window",
    "with",
    "without",
];

/// 这个名字在指定方言里是不是保留字
pub fn is_reserved(name: &str, kind: DbKind) -> bool {
    let lower = name.to_lowercase();
    reserved_words(kind).contains(&lower.as_str())
}

/// 分析一个库
pub async fn analyze(
    conn: &dyn Connection,
    db: &str,
    opts: &AnalysisOptions,
) -> Result<AnalysisResult> {
    let tables = conn.list_tables(db).await?;
    // 外键只查一次。之前放在表循环里，N 张表就要全量拉 N 次外键，
    // 100 张表的库会多跑 100 次查询。
    let all_fks = conn.list_foreign_keys(db).await.unwrap_or_default();
    let mut summaries = Vec::new();
    let mut issues = Vec::new();

    for t in tables.iter().filter(|t| t.kind == "table") {
        let cols = match conn.list_columns(db, &t.name).await {
            Ok(c) => c,
            Err(_) => continue,
        };
        let idxs = conn.list_indexes(db, &t.name).await.unwrap_or_default();
        let has_pk = idxs.iter().any(|i| i.primary) || cols.iter().any(|c| c.key == "PRI");
        let nullable = cols.iter().filter(|c| c.nullable).count();

        summaries.push(TableSummary {
            table: t.name.clone(),
            columns: cols.len(),
            indexes: idxs.len(),
            has_pk,
            nullable_columns: nullable,
        });

        // ---- 规则 1：没有主键
        if !has_pk {
            issues.push(Issue {
                severity: Severity::Error,
                rule: "no_primary_key".into(),
                table: t.name.clone(),
                target: String::new(),
                message: format!("表 {} 没有主键", t.name),
                suggestion: "加一个自增主键或业务唯一键。没有主键会导致行编辑、数据同步、\
                             主从复制都出问题。"
                    .into(),
            });
        }

        // ---- 规则 2：大表没有索引
        let rows = t.rows.unwrap_or(0);
        let non_pk_idx = idxs.iter().filter(|i| !i.primary).count();
        if rows >= opts.big_table_rows && non_pk_idx == 0 {
            issues.push(Issue {
                severity: Severity::Warning,
                rule: "no_index".into(),
                table: t.name.clone(),
                target: String::new(),
                message: format!("表 {} 约 {rows} 行，但只有主键索引", t.name),
                suggestion: "给常用查询条件（WHERE / JOIN / ORDER BY）的列加索引。".into(),
            });
        }

        // ---- 规则 3：冗余索引（前缀）
        for i in 0..idxs.len() {
            for j in 0..idxs.len() {
                if i == j {
                    continue;
                }
                let (a, b) = (&idxs[i], &idxs[j]);
                if a.primary {
                    continue;
                }
                if is_prefix_of(&a.columns, &b.columns) {
                    issues.push(Issue {
                        severity: Severity::Warning,
                        rule: "redundant_index".into(),
                        table: t.name.clone(),
                        target: a.name.clone(),
                        message: format!(
                            "索引 {} ({}) 是 {} ({}) 的前缀，可以删除",
                            a.name,
                            a.columns.join(", "),
                            b.name,
                            b.columns.join(", ")
                        ),
                        suggestion: format!(
                            "删除索引 {}。前缀索引不会带来额外查询能力，只增加写入开销。",
                            a.name
                        ),
                    });
                }
            }
        }

        // ---- 规则 4：重复索引（列完全相同）
        for i in 0..idxs.len() {
            for j in (i + 1)..idxs.len() {
                let (a, b) = (&idxs[i], &idxs[j]);
                if a.primary || b.primary {
                    continue;
                }
                if same_columns(&a.columns, &b.columns) && a.unique == b.unique {
                    issues.push(Issue {
                        severity: Severity::Warning,
                        rule: "duplicate_index".into(),
                        table: t.name.clone(),
                        target: a.name.clone(),
                        message: format!(
                            "索引 {} 和 {} 的列完全相同（{}）",
                            a.name,
                            b.name,
                            a.columns.join(", ")
                        ),
                        suggestion: format!("保留一个即可，删除 {}", a.name),
                    });
                }
            }
        }

        // ---- 规则 5：外键列没有索引
        {
            for fk in all_fks.iter().filter(|f| f.table == t.name) {
                let covered = idxs.iter().any(|i| i.columns.first() == Some(&fk.column));
                if !covered {
                    issues.push(Issue {
                        severity: Severity::Warning,
                        rule: "fk_without_index".into(),
                        table: t.name.clone(),
                        target: fk.column.clone(),
                        message: format!(
                            "外键列 {}.{} 没有索引（引用 {}.{}）",
                            t.name, fk.column, fk.ref_table, fk.ref_column
                        ),
                        suggestion: format!(
                            "给 {} 加索引。没有索引时父表删除/更新会全表扫描子表。",
                            fk.column
                        ),
                    });
                }
            }
        }

        // ---- 规则 6：可空列占比过高
        if !cols.is_empty() {
            let ratio = nullable as f64 / cols.len() as f64;
            if ratio >= opts.nullable_ratio && cols.len() >= 3 {
                issues.push(Issue {
                    severity: Severity::Info,
                    rule: "too_many_nullable".into(),
                    table: t.name.clone(),
                    target: String::new(),
                    message: format!(
                        "表 {} 有 {}/{} 列可空（{:.0}%）",
                        t.name,
                        nullable,
                        cols.len(),
                        ratio * 100.0
                    ),
                    suggestion: "能确定非空的列改成 NOT NULL，能让优化器做出更好的计划。".into(),
                });
            }
        }

        // ---- 规则 7：命名规范
        if opts.check_naming {
            for c in &cols {
                if looks_camel_case(&c.name) {
                    issues.push(Issue {
                        severity: Severity::Info,
                        rule: "camel_case_column".into(),
                        table: t.name.clone(),
                        target: c.name.clone(),
                        message: format!("列名 {} 是驼峰式", c.name),
                        suggestion: "数据库列名通常用下划线式（snake_case），避免大小写敏感问题。"
                            .into(),
                    });
                }
                if has_non_ascii(&c.name) {
                    issues.push(Issue {
                        severity: Severity::Info,
                        rule: "non_ascii_column".into(),
                        table: t.name.clone(),
                        target: c.name.clone(),
                        message: format!("列名 {} 含非 ASCII 字符", c.name),
                        suggestion: "中文列名在不同客户端/ORM 下容易出问题，建议用英文。".into(),
                    });
                }
                if is_reserved(&c.name, conn.kind()) {
                    issues.push(Issue {
                        severity: Severity::Warning,
                        rule: "reserved_word_column".into(),
                        table: t.name.clone(),
                        target: c.name.clone(),
                        message: format!("列名 {} 是 SQL 保留字", c.name),
                        suggestion: "改名，或在所有 SQL 里都加引号。不加引号会报语法错误。".into(),
                    });
                }
            }
        }

        // ---- 规则 8：大文本列
        for c in &cols {
            let ty = c.type_name.to_lowercase();
            if ty.contains("longtext") || ty.contains("mediumtext") || ty.contains("longblob") {
                issues.push(Issue {
                    severity: Severity::Info,
                    rule: "large_text_column".into(),
                    table: t.name.clone(),
                    target: c.name.clone(),
                    message: format!("列 {} 是 {}（大对象类型）", c.name, c.type_name),
                    suggestion: "大对象列会让 SELECT * 变慢。查询时显式列出需要的列，\
                                 或把大字段拆到单独的扩展表。"
                        .into(),
                });
            }
        }
    }

    let errors = issues
        .iter()
        .filter(|i| i.severity == Severity::Error)
        .count();
    let warnings = issues
        .iter()
        .filter(|i| i.severity == Severity::Warning)
        .count();
    let infos = issues
        .iter()
        .filter(|i| i.severity == Severity::Info)
        .count();

    // 评分：错误扣 15，警告扣 4，提示扣 1，最低 0
    let raw = 100i32 - (errors as i32 * 15) - (warnings as i32 * 4) - (infos as i32);
    let score = raw.clamp(0, 100) as u8;

    Ok(AnalysisResult {
        db: db.into(),
        tables: summaries,
        issues,
        score,
        errors,
        warnings,
        infos,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn prefix_detected() {
        assert!(is_prefix_of(&v(&["a"]), &v(&["a", "b"])));
        assert!(is_prefix_of(&v(&["a", "b"]), &v(&["a", "b", "c"])));
    }

    #[test]
    fn prefix_not_when_same_length() {
        assert!(!is_prefix_of(&v(&["a", "b"]), &v(&["a", "b"])));
    }

    #[test]
    fn prefix_not_when_longer() {
        assert!(!is_prefix_of(&v(&["a", "b", "c"]), &v(&["a", "b"])));
    }

    #[test]
    fn prefix_not_when_different() {
        assert!(!is_prefix_of(&v(&["a"]), &v(&["b", "c"])));
    }

    #[test]
    fn same_columns_detected() {
        assert!(same_columns(&v(&["a", "b"]), &v(&["a", "b"])));
        assert!(!same_columns(&v(&["a", "b"]), &v(&["b", "a"])));
        assert!(!same_columns(&v(&["a"]), &v(&["a", "b"])));
    }

    #[test]
    fn camel_case_detected() {
        assert!(looks_camel_case("userName"));
        assert!(looks_camel_case("orderItemId"));
        assert!(!looks_camel_case("user_name"));
        // PascalCase 也是驼峰（N 跟在 r 后面）
        assert!(looks_camel_case("UserName"));
        // 只有首字母大写、后面全小写的不算
        assert!(!looks_camel_case("Name"));
        assert!(!looks_camel_case("id"));
    }

    #[test]
    fn camel_case_with_digits() {
        assert!(looks_camel_case("col1Name"));
    }

    #[test]
    fn non_ascii_detected() {
        assert!(has_non_ascii("用户名"));
        assert!(!has_non_ascii("user_name"));
    }

    #[test]
    fn reserved_word_detected() {
        assert!(is_reserved("select", DbKind::Mysql));
        assert!(is_reserved("SELECT", DbKind::Mysql));
        assert!(is_reserved("order", DbKind::Mysql));
        assert!(!is_reserved("user_name", DbKind::Mysql));
    }

    #[test]
    fn reserved_list_covers_common() {
        for w in [
            "select", "from", "where", "table", "index", "key", "order", "group",
        ] {
            assert!(is_reserved(w, DbKind::Mysql), "{w} 应在 MySQL 保留字表里");
        }
    }

    /// 回归：这些是极常见的业务列名，在 MySQL 里**不是**保留字。
    /// 早期版本把它们全收进了一张混合表，导致几乎每个库都刷一屏假警告。
    #[test]
    fn common_column_names_not_reserved_in_mysql() {
        for name in [
            "status",
            "type",
            "level",
            "size",
            "value",
            "data",
            "text",
            "date",
            "time",
            "timestamp",
            "year",
            "month",
            "day",
            "hour",
            "minute",
            "second",
            "count",
            "sum",
            "avg",
            "min",
            "max",
            "user",
            "end",
            "view",
            "begin",
            "commit",
            "rollback",
            "current",
            "offset",
            "full",
            "escape",
            "merge",
            "auto_increment",
            "boolean",
        ] {
            assert!(
                !is_reserved(name, DbKind::Mysql),
                "「{name}」在 MySQL 里不是保留字，不该报警告"
            );
        }
    }

    /// 但同样的名字在 PG / SQLite 里确实是保留字，必须报
    #[test]
    fn pg_and_sqlite_reserve_more() {
        // PG 官方 "reserved" 分类里的
        for name in [
            "user",
            "end",
            "offset",
            "current_user",
            "current_date",
            "all",
            "any",
        ] {
            assert!(
                is_reserved(name, DbKind::Postgres),
                "「{name}」在 PG 是保留字"
            );
        }
        // SQLite 关键字表里的（注意是 autoincrement，没有下划线）
        for name in [
            "begin",
            "commit",
            "rollback",
            "view",
            "escape",
            "autoincrement",
        ] {
            assert!(
                is_reserved(name, DbKind::Sqlite),
                "「{name}」在 SQLite 是保留字"
            );
        }
    }

    #[test]
    fn reserved_lists_are_nonempty_and_deduped() {
        for kind in [DbKind::Mysql, DbKind::Postgres, DbKind::Sqlite] {
            let words = reserved_words(kind);
            assert!(words.len() > 50, "{kind:?} 保留字表太小：{}", words.len());
            let mut sorted: Vec<_> = words.to_vec();
            sorted.sort();
            let before = sorted.len();
            sorted.dedup();
            assert_eq!(before, sorted.len(), "{kind:?} 保留字表有重复");
        }
    }

    #[test]
    fn default_options() {
        let o = AnalysisOptions::default();
        assert_eq!(o.big_table_rows, 10_000);
        assert!((o.nullable_ratio - 0.8).abs() < 1e-9);
        assert!(o.check_naming);
    }

    #[test]
    fn severity_serializes() {
        let s = serde_json::to_string(&Severity::Warning).unwrap();
        assert_eq!(s, "\"warning\"");
    }
}
