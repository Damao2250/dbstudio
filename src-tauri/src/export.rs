//! 结果导出：CSV / JSON / SQL INSERT / Markdown。
//!
//! 全部走 BufWriter 顺序写，避免大结果集占用额外内存。

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::driver::dialect::Dialect;
use crate::driver::{CellValue, ColumnMeta};
use crate::error::{AppError, Result};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Json,
    Sql,
    Markdown,
}

fn plain(v: &CellValue) -> String {
    match v {
        CellValue::Null => String::new(),
        CellValue::Int(i) => i.to_string(),
        CellValue::UInt(u) => u.to_string(),
        CellValue::Float(f) => f.to_string(),
        CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => s.clone(),
        CellValue::Bytes { len, .. } => format!("<BLOB {len}B>"),
    }
}

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

pub fn export(
    path: &Path,
    format: ExportFormat,
    table: &str,
    columns: &[ColumnMeta],
    rows: &[Vec<CellValue>],
    dialect: &dyn Dialect,
) -> Result<u64> {
    let file = File::create(path)?;
    let mut w = BufWriter::new(file);

    match format {
        ExportFormat::Csv => {
            // UTF-8 BOM：Excel 直接双击打开时中文不乱码
            w.write_all(b"\xEF\xBB\xBF")?;
            writeln!(
                w,
                "{}",
                columns
                    .iter()
                    .map(|c| csv_escape(&c.name))
                    .collect::<Vec<_>>()
                    .join(",")
            )?;
            for r in rows {
                writeln!(
                    w,
                    "{}",
                    r.iter()
                        .map(|v| csv_escape(&plain(v)))
                        .collect::<Vec<_>>()
                        .join(",")
                )?;
            }
        }
        ExportFormat::Json => {
            writeln!(w, "[")?;
            for (i, r) in rows.iter().enumerate() {
                let obj: Vec<String> = columns
                    .iter()
                    .enumerate()
                    .map(|(ci, c)| {
                        let v = r.get(ci);
                        let val = match v {
                            Some(CellValue::Null) | None => "null".to_string(),
                            Some(CellValue::Int(x)) => x.to_string(),
                            Some(CellValue::UInt(x)) => x.to_string(),
                            Some(CellValue::Float(x)) => {
                                if x.is_finite() {
                                    x.to_string()
                                } else {
                                    "null".into()
                                }
                            }
                            Some(CellValue::Bytes { .. }) => "null".to_string(),
                            Some(other) => serde_json::to_string(&plain(other))
                                .unwrap_or_else(|_| "null".into()),
                        };
                        format!("    {}: {}", serde_json::to_string(&c.name).unwrap(), val)
                    })
                    .collect();
                writeln!(
                    w,
                    "  {{{}}}{}",
                    obj.join(", "),
                    if i + 1 == rows.len() { "" } else { "," }
                )?;
            }
            writeln!(w, "]")?;
        }
        ExportFormat::Sql => {
            let target = if table.is_empty() {
                "exported".to_string()
            } else {
                table.to_string()
            };
            for r in rows {
                let cols = columns
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| !matches!(r.get(*i), Some(CellValue::Null)))
                    .map(|(_, c)| dialect.quote(&c.name))
                    .collect::<Vec<_>>();
                let vals = r
                    .iter()
                    .filter(|v| !matches!(v, CellValue::Null))
                    .map(|v| dialect.literal(v))
                    .collect::<Vec<_>>();
                if cols.is_empty() {
                    continue;
                }
                writeln!(
                    w,
                    "INSERT INTO {} ({}) VALUES ({});",
                    dialect.quote(&target),
                    cols.join(", "),
                    vals.join(", ")
                )?;
            }
        }
        ExportFormat::Markdown => {
            writeln!(
                w,
                "| {} |",
                columns
                    .iter()
                    .map(|c| c.name.clone())
                    .collect::<Vec<_>>()
                    .join(" | ")
            )?;
            writeln!(
                w,
                "|{}|",
                columns
                    .iter()
                    .map(|_| " --- ")
                    .collect::<Vec<_>>()
                    .join("|")
            )?;
            for r in rows {
                writeln!(
                    w,
                    "| {} |",
                    r.iter()
                        .map(|v| plain(v).replace('|', "\\|").replace('\n', " "))
                        .collect::<Vec<_>>()
                        .join(" | ")
                )?;
            }
        }
    }

    w.flush()?;
    Ok(rows.len() as u64)
}

pub fn check_path(path: &str) -> Result<std::path::PathBuf> {
    if path.trim().is_empty() {
        return Err(AppError::msg("导出路径为空"));
    }
    Ok(std::path::PathBuf::from(path))
}
