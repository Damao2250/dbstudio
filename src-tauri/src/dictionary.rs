//! 数据字典导出：把整库的表结构导出成 HTML 或 Markdown 文档。
//!
//! 输出内容：库名、生成时间、每张表的注释 / 列（类型、可空、默认值、键、注释）/
//! 索引 / 外键。HTML 自带样式，可直接打印或贴进 Wiki。

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::driver::{ColumnInfo, Connection, ForeignKeyInfo, IndexInfo, TableInfo};
use crate::error::Result;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DictFormat {
    Html,
    Markdown,
}

fn default_true() -> bool {
    true
}

/// 数据字典向导选项。
///
/// 所有字段都有默认值，旧的 `data_dictionary` / `dictionary_export`
/// 调用不传 options 时行为与之前完全一致。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DictOptions {
    /// 只导出这些对象；None = 全部
    #[serde(default)]
    pub tables: Option<Vec<String>>,
    #[serde(default = "default_true")]
    pub include_views: bool,
    #[serde(default = "default_true")]
    pub include_indexes: bool,
    #[serde(default = "default_true")]
    pub include_foreign_keys: bool,
    #[serde(default = "default_true")]
    pub include_row_counts: bool,
    #[serde(default = "default_true")]
    pub include_toc: bool,
    /// standard | compact | detailed
    #[serde(default)]
    pub template: String,
    /// 文档标题，默认「数据字典」
    #[serde(default)]
    pub title: Option<String>,
}

impl Default for DictOptions {
    fn default() -> Self {
        Self {
            tables: None,
            include_views: true,
            include_indexes: true,
            include_foreign_keys: true,
            include_row_counts: true,
            include_toc: true,
            template: "standard".into(),
            title: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct DictTable {
    pub name: String,
    pub kind: String,
    pub comment: Option<String>,
    pub rows: Option<u64>,
    pub columns: Vec<ColumnInfo>,
    pub indexes: Vec<IndexInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DictModel {
    pub database: String,
    pub generated_at: String,
    pub tables: Vec<DictTable>,
}

/// 拉取整库结构（表 / 视图，含列、索引、外键）
pub async fn collect(conn: &Arc<dyn Connection>, db: &str) -> Result<DictModel> {
    collect_with_options(conn, db, &DictOptions::default()).await
}

/// 按向导选项采集结构。
///
/// 只对选中的对象发元数据查询，避免「选 3 张表却把整库 200 张表的列都拉一遍」。
pub async fn collect_with_options(
    conn: &Arc<dyn Connection>,
    db: &str,
    opts: &DictOptions,
) -> Result<DictModel> {
    let all = conn.list_tables(db).await?;
    let fks = if opts.include_foreign_keys {
        conn.list_foreign_keys(db).await.unwrap_or_default()
    } else {
        Vec::new()
    };

    let wanted = opts.tables.as_ref();
    let mut tables = Vec::new();
    for t in all.into_iter().filter(|t: &TableInfo| {
        let kind_ok = t.kind == "table" || (opts.include_views && t.kind == "view");
        let name_ok = wanted.is_none_or(|w| w.iter().any(|n| n == &t.name));
        kind_ok && name_ok
    }) {
        let columns = conn.list_columns(db, &t.name).await.unwrap_or_default();
        let indexes = if opts.include_indexes && t.kind == "table" {
            conn.list_indexes(db, &t.name).await.unwrap_or_default()
        } else {
            Vec::new()
        };
        let foreign_keys = if opts.include_foreign_keys {
            fks.iter().filter(|f| f.table == t.name).cloned().collect()
        } else {
            Vec::new()
        };
        tables.push(DictTable {
            name: t.name,
            kind: t.kind,
            comment: t.comment,
            rows: if opts.include_row_counts {
                t.rows
            } else {
                None
            },
            columns,
            indexes,
            foreign_keys,
        });
    }

    Ok(DictModel {
        database: db.to_string(),
        generated_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        tables,
    })
}

// ---------------------------------------------------------------- 渲染

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn render(model: &DictModel, format: DictFormat) -> String {
    render_with_options(model, format, &DictOptions::default())
}

pub fn render_with_options(model: &DictModel, format: DictFormat, opts: &DictOptions) -> String {
    match format {
        DictFormat::Html => render_html(model, opts),
        DictFormat::Markdown => render_markdown(model, opts),
    }
}

fn template_name(opts: &DictOptions) -> &'static str {
    match opts.template.as_str() {
        "compact" => "compact",
        "detailed" => "detailed",
        _ => "standard",
    }
}

fn doc_title(opts: &DictOptions) -> &str {
    opts.title
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("数据字典")
}

fn render_html(m: &DictModel, opts: &DictOptions) -> String {
    let mut out = String::new();
    out.push_str(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>数据字典</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px 40px 64px;
    font: 13px/1.6 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
    color: #1f2328; background: #fff;
  }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .meta { color: #6a737d; font-size: 12px; margin-bottom: 24px; }
  .toc { border: 1px solid #d8dee4; border-radius: 6px; padding: 12px 16px; margin-bottom: 28px; background: #f6f8fa; }
  .toc h2 { font-size: 13px; margin: 0 0 8px; color: #57606a; font-weight: 600; }
  .toc ul { margin: 0; padding-left: 18px; columns: 3; column-gap: 24px; }
  .toc a { color: #0969da; text-decoration: none; }
  .toc a:hover { text-decoration: underline; }
  .tbl { margin-bottom: 40px; page-break-inside: avoid; }
  .tbl h2 { font-size: 16px; margin: 0 0 2px; font-family: ui-monospace, Consolas, monospace; }
  .tbl .sub { color: #6a737d; font-size: 12px; margin-bottom: 10px; }
  .badge { display: inline-block; font-size: 11px; padding: 0 6px; border-radius: 10px; background: #ddf4ff; color: #0969da; margin-left: 8px; vertical-align: 2px; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td { border: 1px solid #d8dee4; padding: 5px 9px; text-align: left; vertical-align: top; }
  th { background: #f6f8fa; font-weight: 600; color: #57606a; white-space: nowrap; }
  td.mono { font-family: ui-monospace, Consolas, monospace; }
  td.num { text-align: right; font-family: ui-monospace, Consolas, monospace; }
  .pk { color: #bf8700; font-weight: 600; }
  .null { color: #8c959f; }
  .notnull { color: #cf222e; }
  .sub-h { font-size: 12px; font-weight: 600; color: #57606a; margin: 12px 0 6px; }
  .empty { color: #8c959f; font-size: 12px; }
  body.template-compact { padding: 24px 28px 48px; font-size: 12px; }
  body.template-compact h1 { font-size: 18px; }
  body.template-compact .tbl { margin-bottom: 28px; }
  body.template-detailed { padding: 36px 44px 72px; font-size: 13.5px; }
  body.template-detailed .tbl { margin-bottom: 52px; }
  @media print { body { padding: 0; } .toc { break-after: page; } }
</style>
</head>
"#,
    );
    out.push_str(&format!(
        "<body class=\"template-{}\">\n",
        template_name(opts)
    ));

    out.push_str(&format!(
        "<h1>{} · {}</h1>\n",
        esc(doc_title(opts)),
        esc(&m.database)
    ));
    out.push_str(&format!(
        "<div class=\"meta\">生成时间 {} · 共 {} 个对象</div>\n",
        esc(&m.generated_at),
        m.tables.len()
    ));

    // 目录
    if opts.include_toc && !m.tables.is_empty() {
        out.push_str("<div class=\"toc\"><h2>目录</h2><ul>\n");
        for t in &m.tables {
            out.push_str(&format!(
                "<li><a href=\"#t-{}\">{}</a></li>\n",
                esc(&t.name),
                esc(&t.name)
            ));
        }
        out.push_str("</ul></div>\n");
    }

    for t in &m.tables {
        out.push_str(&format!(
            "<div class=\"tbl\" id=\"t-{}\">\n<h2>{}{}</h2>\n",
            esc(&t.name),
            esc(&t.name),
            if t.kind == "view" {
                "<span class=\"badge\">视图</span>"
            } else {
                ""
            }
        ));
        let mut sub = Vec::new();
        if let Some(c) = &t.comment {
            sub.push(esc(c));
        }
        if opts.include_row_counts
            && let Some(r) = t.rows
        {
            sub.push(format!("约 {r} 行"));
        }
        sub.push(format!("{} 列", t.columns.len()));
        out.push_str(&format!("<div class=\"sub\">{}</div>\n", sub.join(" · ")));

        // 列
        out.push_str(
            "<table>\n<thead><tr><th>#</th><th>列名</th><th>类型</th><th>可空</th><th>默认值</th><th>键</th><th>说明</th></tr></thead>\n<tbody>\n",
        );
        for (i, c) in t.columns.iter().enumerate() {
            let key = match c.key.as_str() {
                "PRI" => "<span class=\"pk\">PK</span>".to_string(),
                "UNI" => "UNI".to_string(),
                "MUL" => "IDX".to_string(),
                _ => String::new(),
            };
            out.push_str(&format!(
                "<tr><td class=\"num\">{}</td><td class=\"mono\">{}</td><td class=\"mono\">{}</td><td>{}</td><td class=\"mono\">{}</td><td>{}</td><td>{}</td></tr>\n",
                i + 1,
                esc(&c.name),
                esc(&c.type_name),
                if c.nullable {
                    "<span class=\"null\">是</span>"
                } else {
                    "<span class=\"notnull\">否</span>"
                },
                c.default.as_deref().map(esc).unwrap_or_else(|| "—".into()),
                key,
                c.comment.as_deref().map(esc).unwrap_or_default(),
            ));
        }
        out.push_str("</tbody>\n</table>\n");

        // 索引
        if opts.include_indexes && !t.indexes.is_empty() {
            out.push_str("<div class=\"sub-h\">索引</div>\n<table>\n<thead><tr><th>名称</th><th>列</th><th>唯一</th></tr></thead>\n<tbody>\n");
            for idx in &t.indexes {
                out.push_str(&format!(
                    "<tr><td class=\"mono\">{}</td><td class=\"mono\">{}</td><td>{}</td></tr>\n",
                    esc(&idx.name),
                    esc(&idx.columns.join(", ")),
                    if idx.unique { "是" } else { "否" }
                ));
            }
            out.push_str("</tbody>\n</table>\n");
        }

        // 外键
        if opts.include_foreign_keys && !t.foreign_keys.is_empty() {
            out.push_str("<div class=\"sub-h\">外键</div>\n<table>\n<thead><tr><th>名称</th><th>列</th><th>引用</th></tr></thead>\n<tbody>\n");
            for fk in &t.foreign_keys {
                out.push_str(&format!(
                    "<tr><td class=\"mono\">{}</td><td class=\"mono\">{}</td><td class=\"mono\">{}.{}</td></tr>\n",
                    esc(&fk.name),
                    esc(&fk.column),
                    esc(&fk.ref_table),
                    esc(&fk.ref_column),
                ));
            }
            out.push_str("</tbody>\n</table>\n");
        }

        out.push_str("</div>\n");
    }

    if m.tables.is_empty() {
        out.push_str("<div class=\"empty\">该库没有表或视图。</div>\n");
    }
    out.push_str("</body>\n</html>\n");
    out
}

fn render_markdown(m: &DictModel, opts: &DictOptions) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {} · {}\n\n", doc_title(opts), m.database));
    out.push_str(&format!(
        "> 生成时间 {} · 共 {} 个对象\n\n",
        m.generated_at,
        m.tables.len()
    ));

    if m.tables.is_empty() {
        out.push_str("_该库没有表或视图。_\n");
        return out;
    }

    if opts.include_toc {
        out.push_str("## 目录\n\n");
        for t in &m.tables {
            out.push_str(&format!("- [{}](#{})\n", t.name, anchor(&t.name)));
        }
        out.push('\n');
    }

    for t in &m.tables {
        out.push_str(&format!("## {}\n\n", t.name));
        let mut sub = Vec::new();
        if t.kind == "view" {
            sub.push("视图".to_string());
        }
        if let Some(c) = &t.comment {
            sub.push(c.clone());
        }
        if opts.include_row_counts
            && let Some(r) = t.rows
        {
            sub.push(format!("约 {r} 行"));
        }
        sub.push(format!("{} 列", t.columns.len()));
        out.push_str(&format!("_{}_\n\n", sub.join(" · ")));

        out.push_str("| # | 列名 | 类型 | 可空 | 默认值 | 键 | 说明 |\n");
        out.push_str("|---|------|------|------|--------|----|------|\n");
        for (i, c) in t.columns.iter().enumerate() {
            out.push_str(&format!(
                "| {} | `{}` | `{}` | {} | {} | {} | {} |\n",
                i + 1,
                c.name,
                c.type_name,
                if c.nullable { "是" } else { "**否**" },
                c.default
                    .as_deref()
                    .map(|d| format!("`{d}`"))
                    .unwrap_or_else(|| "—".into()),
                match c.key.as_str() {
                    "PRI" => "**PK**",
                    "UNI" => "UNI",
                    "MUL" => "IDX",
                    _ => "",
                },
                c.comment.as_deref().unwrap_or(""),
            ));
        }
        out.push('\n');

        if !t.indexes.is_empty() {
            out.push_str("**索引**\n\n| 名称 | 列 | 唯一 |\n|------|----|------|\n");
            for idx in &t.indexes {
                out.push_str(&format!(
                    "| `{}` | `{}` | {} |\n",
                    idx.name,
                    idx.columns.join(", "),
                    if idx.unique { "是" } else { "否" }
                ));
            }
            out.push('\n');
        }

        if !t.foreign_keys.is_empty() {
            out.push_str("**外键**\n\n| 名称 | 列 | 引用 |\n|------|----|------|\n");
            for fk in &t.foreign_keys {
                out.push_str(&format!(
                    "| `{}` | `{}` | `{}.{}` |\n",
                    fk.name, fk.column, fk.ref_table, fk.ref_column
                ));
            }
            out.push('\n');
        }
    }
    out
}

/// GitHub 风格锚点：小写、空格转 `-`、去掉标点
fn anchor(name: &str) -> String {
    name.chars()
        .filter_map(|c| {
            if c.is_alphanumeric() || c == '_' || c == '-' {
                Some(c.to_ascii_lowercase())
            } else if c == ' ' {
                Some('-')
            } else {
                None
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> DictModel {
        DictModel {
            database: "shop".into(),
            generated_at: "2026-01-01 00:00:00".into(),
            tables: vec![DictTable {
                name: "orders".into(),
                kind: "table".into(),
                comment: Some("订单表".into()),
                rows: Some(42),
                columns: vec![
                    ColumnInfo {
                        name: "id".into(),
                        type_name: "bigint".into(),
                        nullable: false,
                        key: "PRI".into(),
                        default: None,
                        extra: "auto_increment".into(),
                        comment: Some("主键".into()),
                    },
                    ColumnInfo {
                        name: "amount".into(),
                        type_name: "decimal(12,2)".into(),
                        nullable: true,
                        key: String::new(),
                        default: Some("0.00".into()),
                        extra: String::new(),
                        comment: None,
                    },
                ],
                indexes: vec![IndexInfo {
                    name: "PRIMARY".into(),
                    columns: vec!["id".into()],
                    unique: true,
                    primary: true,
                }],
                foreign_keys: vec![],
            }],
        }
    }

    #[test]
    fn html_contains_structure() {
        let h = render(&sample(), DictFormat::Html);
        assert!(h.starts_with("<!doctype html>"));
        assert!(h.contains("数据字典 · shop"));
        assert!(h.contains("订单表"));
        assert!(h.contains("decimal(12,2)"));
        assert!(h.contains("PK"));
        assert!(h.contains("PRIMARY"));
        assert!(h.contains("</html>"));
    }

    #[test]
    fn html_escapes_dangerous_chars() {
        let mut m = sample();
        m.tables[0].comment = Some("<script>alert(1)</script>".into());
        let h = render(&m, DictFormat::Html);
        assert!(!h.contains("<script>alert(1)</script>"), "必须转义");
        assert!(h.contains("&lt;script&gt;"));
    }

    #[test]
    fn markdown_contains_structure() {
        let md = render(&sample(), DictFormat::Markdown);
        assert!(md.starts_with("# 数据字典 · shop"));
        assert!(md.contains("## orders"));
        assert!(md.contains("| `id` | `bigint` |"));
        assert!(md.contains("**PK**"));
        assert!(md.contains("**索引**"));
    }

    #[test]
    fn markdown_empty_db() {
        let m = DictModel {
            database: "empty".into(),
            generated_at: "x".into(),
            tables: vec![],
        };
        let md = render(&m, DictFormat::Markdown);
        assert!(md.contains("没有表或视图"));
    }

    #[test]
    fn anchor_normalizes() {
        assert_eq!(anchor("My Table"), "my-table");
        assert_eq!(anchor("user_log"), "user_log");
        assert_eq!(anchor("订单"), "订单");
    }

    #[test]
    fn view_has_no_index_section() {
        let mut m = sample();
        m.tables[0].kind = "view".into();
        m.tables[0].indexes.clear();
        let h = render(&m, DictFormat::Html);
        assert!(h.contains("视图"));
    }

    #[test]
    fn options_control_toc_indexes_rows_and_title() {
        let opts = DictOptions {
            include_toc: false,
            include_indexes: false,
            include_row_counts: false,
            template: "compact".into(),
            title: Some("接口文档".into()),
            ..Default::default()
        };
        let h = render_with_options(&sample(), DictFormat::Html, &opts);
        assert!(h.contains("接口文档 · shop"));
        assert!(h.contains("template-compact"));
        assert!(!h.contains("目录"));
        assert!(!h.contains("PRIMARY"));
        assert!(!h.contains("约 42 行"));
    }

    #[test]
    fn markdown_options_control_toc() {
        let opts = DictOptions {
            include_toc: false,
            ..Default::default()
        };
        let md = render_with_options(&sample(), DictFormat::Markdown, &opts);
        assert!(!md.contains("## 目录"));
        assert!(md.contains("## orders"));
    }
}
