//! 库内查找（对齐 Navicat 的 Find in Database）。
//!
//! 在**一个库**里同时搜：
//! - 对象名（表 / 视图 / 列 / 函数 / 存储过程 / 触发器 / 事件）
//! - 数据（对文本列做 LIKE，每表限制行数）
//! - DDL（表定义里出现关键字）
//!
//! 设计取舍：
//! - 数据搜索**逐表逐列**发查询，而不是拼一条大 UNION —— 单表失败（权限/锁）
//!   不会让整个搜索挂掉，而且能精确报告「哪张表搜不了」。
//! - 每表最多取 `per_table_limit` 行，避免大表把内存打爆。
//! - 关键字里的 `%` `_` `\` 必须转义，否则用户搜 `100%` 会变成通配符。

use serde::{Deserialize, Serialize};

use crate::driver::{CellValue, Connection, DbKind};
use crate::error::Result;

/// 一条命中
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    /// object | column | data | ddl
    pub kind: String,
    pub db: String,
    pub table: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    /// 命中的内容片段（已截断）
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct SearchOptions {
    pub keyword: String,
    #[serde(default = "yes")]
    pub in_names: bool,
    #[serde(default)]
    pub in_data: bool,
    #[serde(default)]
    pub in_ddl: bool,
    /// 总上限
    #[serde(default = "default_limit")]
    pub limit: usize,
    /// 单表数据命中上限
    #[serde(default = "default_per_table")]
    pub per_table_limit: usize,
}

fn yes() -> bool {
    true
}
fn default_limit() -> usize {
    500
}
fn default_per_table() -> usize {
    20
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
    /// 因为达到上限而提前结束
    pub truncated: bool,
    /// 搜索过程中跳过的表（权限不足 / 表被锁），附原因
    pub skipped: Vec<String>,
}

/// LIKE 模式：转义 `%` `_` 和转义符本身，再包上 `%...%`
pub fn like_pattern(keyword: &str) -> String {
    let mut s = String::with_capacity(keyword.len() + 8);
    s.push('%');
    for ch in keyword.chars() {
        match ch {
            '%' | '_' => {
                s.push('\\');
                s.push(ch);
            }
            '\\' => s.push_str("\\\\"),
            _ => s.push(ch),
        }
    }
    s.push('%');
    s
}

/// 按方言给出 LIKE 的 ESCAPE 子句
pub fn like_escape(kind: DbKind) -> &'static str {
    match kind {
        // MySQL 的字符串字面量里反斜杠本身是转义符，要写两个
        DbKind::Mysql | DbKind::Mariadb => "ESCAPE '\\\\'",
        _ => "ESCAPE '\\'",
    }
}

/// 单引号转义（用于把关键字塞进 SQL 字面量）
fn esc(s: &str) -> String {
    s.replace('\'', "''")
}

/// 把单元格转成可搜索的文本；非文本类型返回 None（不参与数据搜索）
fn text_of(v: &CellValue) -> Option<String> {
    match v {
        CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => Some(s.clone()),
        CellValue::Int(i) => Some(i.to_string()),
        CellValue::UInt(u) => Some(u.to_string()),
        CellValue::Float(f) => Some(f.to_string()),
        _ => None,
    }
}

/// 截取命中位置附近的片段
pub fn snippet_around(hay: &str, needle: &str, radius: usize) -> String {
    let lower_hay = hay.to_lowercase();
    let lower_needle = needle.to_lowercase();
    let Some(pos) = lower_hay.find(&lower_needle) else {
        // 没找到（可能是大小写/编码差异），直接截前面一段
        return truncate_chars(hay, radius * 2);
    };
    // pos 是字节下标，转成字符下标
    let char_pos = hay[..pos].chars().count();
    let total = hay.chars().count();
    let start = char_pos.saturating_sub(radius);
    let end = (char_pos + needle.chars().count() + radius).min(total);
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.extend(hay.chars().skip(start).take(end - start));
    if end < total {
        out.push('…');
    }
    out
}

fn truncate_chars(s: &str, n: usize) -> String {
    let mut out: String = s.chars().take(n).collect();
    if s.chars().count() > n {
        out.push('…');
    }
    out
}

/// 在库里搜索
pub async fn search(conn: &dyn Connection, db: &str, opts: &SearchOptions) -> Result<SearchResult> {
    let keyword = opts.keyword.trim();
    if keyword.is_empty() {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
            skipped: Vec::new(),
        });
    }
    let d = conn.dialect();
    let kind = d.kind();
    if kind == DbKind::Redis || kind == DbKind::Mongo {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
            skipped: vec!["该数据源不支持 SQL 库内查找".into()],
        });
    }
    let kw_lower = keyword.to_lowercase();
    let limit = opts.limit.max(1);
    let per_table = opts.per_table_limit.max(1);

    let mut hits: Vec<SearchHit> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut truncated = false;

    let tables = conn.list_tables(db).await?;

    // ---------------------------------------------------------- 对象名
    if opts.in_names {
        for t in &tables {
            if hits.len() >= limit {
                truncated = true;
                break;
            }
            if t.name.to_lowercase().contains(&kw_lower) {
                hits.push(SearchHit {
                    kind: if t.kind == "table" {
                        "object".to_string()
                    } else {
                        t.kind.clone()
                    },
                    db: db.into(),
                    table: t.name.clone(),
                    column: None,
                    snippet: format!("{} · {}", t.kind, t.name),
                });
            }
        }
        // 列名
        if hits.len() < limit {
            for t in &tables {
                if hits.len() >= limit {
                    truncated = true;
                    break;
                }
                let cols = match conn.list_columns(db, &t.name).await {
                    Ok(c) => c,
                    Err(e) => {
                        skipped.push(format!("{}.{}（列信息：{e}）", db, t.name));
                        continue;
                    }
                };
                for c in cols {
                    if hits.len() >= limit {
                        truncated = true;
                        break;
                    }
                    if c.name.to_lowercase().contains(&kw_lower) {
                        hits.push(SearchHit {
                            kind: "column".into(),
                            db: db.into(),
                            table: t.name.clone(),
                            column: Some(c.name.clone()),
                            snippet: format!("{} · {}", c.name, c.type_name),
                        });
                    }
                }
            }
        }
    }

    // ---------------------------------------------------------- DDL
    if opts.in_ddl && hits.len() < limit {
        for t in &tables {
            if hits.len() >= limit {
                truncated = true;
                break;
            }
            if t.kind != "table" && t.kind != "view" {
                continue;
            }
            let ddl = match conn.table_ddl(db, &t.name).await {
                Ok(x) => x,
                Err(e) => {
                    skipped.push(format!("{}.{}（DDL：{e}）", db, t.name));
                    continue;
                }
            };
            if ddl.to_lowercase().contains(&kw_lower) {
                hits.push(SearchHit {
                    kind: "ddl".into(),
                    db: db.into(),
                    table: t.name.clone(),
                    column: None,
                    snippet: snippet_around(&ddl.replace('\n', " "), keyword, 60),
                });
            }
        }
    }

    // ---------------------------------------------------------- 数据
    if opts.in_data && hits.len() < limit {
        let pattern = like_pattern(keyword);
        let escape = like_escape(kind);
        'outer: for t in &tables {
            if t.kind != "table" {
                continue;
            }
            let cols = match conn.list_columns(db, &t.name).await {
                Ok(c) => c,
                Err(e) => {
                    skipped.push(format!("{}.{}（列信息：{e}）", db, t.name));
                    continue;
                }
            };
            // 只搜文本/数字列，BLOB 跳过
            let searchable: Vec<_> = cols
                .iter()
                .filter(|c| {
                    let t = c.type_name.to_lowercase();
                    !t.contains("blob")
                        && !t.contains("bytea")
                        && !t.contains("binary")
                        && !t.contains("json")
                })
                .collect();
            if searchable.is_empty() {
                continue;
            }

            let conds: Vec<String> = searchable
                .iter()
                .map(|c| {
                    format!(
                        "CAST({} AS CHAR) LIKE '{}' {escape}",
                        d.quote(&c.name),
                        esc(&pattern)
                    )
                })
                .collect();
            // SQLite 不支持 CAST AS CHAR，用 TEXT；SQL Server 的 CHAR 默认长度只有 30
            let conds: Vec<String> =
                if matches!(kind, DbKind::Sqlite | DbKind::Postgres | DbKind::Gauss) {
                    searchable
                        .iter()
                        .map(|c| {
                            format!(
                                "CAST({} AS TEXT) LIKE '{}' {escape}",
                                d.quote(&c.name),
                                esc(&pattern)
                            )
                        })
                        .collect()
                } else if kind == DbKind::SqlServer {
                    searchable
                        .iter()
                        .map(|c| {
                            format!(
                                "CAST({} AS NVARCHAR(MAX)) LIKE '{}' {escape}",
                                d.quote(&c.name),
                                esc(&pattern)
                            )
                        })
                        .collect()
                } else if matches!(kind, DbKind::Oracle | DbKind::Dm | DbKind::Snowflake) {
                    // Oracle 的 CHAR 默认长度只有 1；必须显式给 VARCHAR2/VARCHAR。
                    let cast = match kind {
                        DbKind::Oracle => "VARCHAR2(4000)",
                        DbKind::Dm => "VARCHAR(4000)",
                        _ => "VARCHAR",
                    };
                    searchable
                        .iter()
                        .map(|c| {
                            format!(
                                "CAST({} AS {cast}) LIKE '{}' {escape}",
                                d.quote(&c.name),
                                esc(&pattern)
                            )
                        })
                        .collect()
                } else {
                    conds
                };

            let sql = d.limit_offset(
                &format!(
                    "SELECT * FROM {} WHERE {}",
                    d.qualify(db, &t.name),
                    conds.join(" OR ")
                ),
                per_table as u64,
                0,
            );
            let (columns, rows) = match conn.query_rows(&sql, per_table as u64).await {
                Ok(x) => x,
                Err(e) => {
                    skipped.push(format!("{}.{}（数据：{e}）", db, t.name));
                    continue;
                }
            };

            for row in rows {
                for (i, cell) in row.iter().enumerate() {
                    if hits.len() >= limit {
                        truncated = true;
                        break 'outer;
                    }
                    let Some(text) = text_of(cell) else { continue };
                    if !text.to_lowercase().contains(&kw_lower) {
                        continue;
                    }
                    let col = columns.get(i).map(|c| c.name.clone());
                    hits.push(SearchHit {
                        kind: "data".into(),
                        db: db.into(),
                        table: t.name.clone(),
                        column: col,
                        snippet: snippet_around(&text, keyword, 40),
                    });
                }
            }
        }
    }

    Ok(SearchResult {
        hits,
        truncated,
        skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn like_pattern_wraps() {
        assert_eq!(like_pattern("abc"), "%abc%");
    }

    #[test]
    fn like_pattern_escapes_wildcards() {
        // 用户搜 "100%" 不能变成「以 100 开头」
        assert_eq!(like_pattern("100%"), "%100\\%%");
        assert_eq!(like_pattern("a_b"), "%a\\_b%");
    }

    #[test]
    fn like_pattern_escapes_backslash() {
        assert_eq!(like_pattern("a\\b"), "%a\\\\b%");
    }

    #[test]
    fn like_pattern_keeps_unicode() {
        assert_eq!(like_pattern("订单"), "%订单%");
    }

    #[test]
    fn like_escape_differs_by_dialect() {
        assert_eq!(like_escape(DbKind::Mysql), "ESCAPE '\\\\'");
        assert_eq!(like_escape(DbKind::Postgres), "ESCAPE '\\'");
        assert_eq!(like_escape(DbKind::Sqlite), "ESCAPE '\\'");
    }

    #[test]
    fn snippet_centers_on_match() {
        let hay = "abcdefghijklmnopqrstuvwxyz";
        let s = snippet_around(hay, "m", 3);
        assert!(s.contains('m'));
        assert!(s.starts_with('…'));
        assert!(s.ends_with('…'));
    }

    #[test]
    fn snippet_at_start_no_leading_ellipsis() {
        let s = snippet_around("hello world", "hello", 3);
        assert!(!s.starts_with('…'));
    }

    #[test]
    fn snippet_at_end_no_trailing_ellipsis() {
        let s = snippet_around("hello world", "world", 3);
        assert!(!s.ends_with('…'));
    }

    #[test]
    fn snippet_case_insensitive() {
        let s = snippet_around("Hello World", "WORLD", 3);
        assert!(s.contains("World"));
    }

    #[test]
    fn snippet_missing_needle_falls_back() {
        let s = snippet_around("abcdef", "zzz", 2);
        assert_eq!(s, "abcd…");
    }

    #[test]
    fn snippet_handles_unicode() {
        let s = snippet_around("订单编号订单金额", "金额", 2);
        assert!(s.contains("金额"));
    }

    #[test]
    fn esc_doubles_single_quote() {
        assert_eq!(esc("o'brien"), "o''brien");
    }

    #[test]
    fn text_of_skips_blob_and_null() {
        assert!(text_of(&CellValue::Null).is_none());
        assert!(
            text_of(&CellValue::Bytes {
                len: 1,
                preview: "00".into(),
                raw: vec![0]
            })
            .is_none()
        );
        assert_eq!(text_of(&CellValue::Int(7)).as_deref(), Some("7"));
        assert_eq!(text_of(&CellValue::Text("x".into())).as_deref(), Some("x"));
    }
}
