//! 导入向导：CSV / JSON → 表。
//!
//! 流程：`preview` 读前 N 行给前端做列映射 → `run` 按映射分批多值 INSERT。
//!
//! 值处理：
//! - 空字符串可选视为 NULL（`empty_as_null`）
//! - 按目标列类型决定是否加引号（数值列不加引号，避免 `'1'` 这种隐式转换）
//! - 无法解析为数值时退回字符串，交给数据库报错而不是静默丢数据

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::driver::Connection;
use crate::driver::dialect::Dialect;
use crate::error::{AppError, Result};

// ---------------------------------------------------------------- 选项

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct ImportOptions {
    /// `csv` | `json`
    #[serde(default = "csv")]
    pub format: String,
    #[serde(default = "comma")]
    pub delimiter: String,
    #[serde(default = "yes")]
    pub has_header: bool,
    /// 首行是否跳过（无表头时也常需要跳过说明行）
    #[serde(default)]
    pub skip_rows: usize,
    #[serde(default)]
    pub empty_as_null: bool,
    #[serde(default = "batch")]
    pub batch_size: usize,
    /// 导入前清空目标表
    #[serde(default)]
    pub truncate_first: bool,
    /// Excel 工作表名（None = 第一个）
    #[serde(default)]
    pub sheet: Option<String>,
}

fn csv() -> String {
    "csv".into()
}
fn comma() -> String {
    ",".into()
}
fn yes() -> bool {
    true
}
fn batch() -> usize {
    500
}

impl Default for ImportOptions {
    fn default() -> Self {
        Self {
            format: csv(),
            delimiter: comma(),
            has_header: true,
            skip_rows: 0,
            empty_as_null: false,
            batch_size: 500,
            truncate_first: false,
            sheet: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportPreview {
    /// 源文件里的列名
    pub source_columns: Vec<String>,
    /// 前若干行（字符串形式）
    pub rows: Vec<Vec<String>>,
    /// 文件总行数（不含表头）
    pub total_rows: usize,
    /// 目标表已有的列（供映射下拉）
    pub target_columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct ImportSpec {
    pub session_id: String,
    pub database: String,
    pub table: String,
    pub path: String,
    /// 源列下标 -> 目标列名；`None` 表示不导入该列
    pub mapping: Vec<Option<String>>,
    pub options: ImportOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum ImportEvent {
    Log { message: String },
    Progress { rows: u64, total: u64 },
    Done { rows: u64 },
    Error { message: String },
}

pub trait ImportSink: Send {
    fn log(&mut self, message: &str);
    fn progress(&mut self, rows: u64, total: u64);
    fn finished(&mut self, rows: u64);
    fn failed(&mut self, message: &str);
}

// ---------------------------------------------------------------- CSV 解析

/// 解析 CSV。支持双引号包裹、`""` 转义、字段内换行、CRLF。
pub fn parse_csv(text: &str, delimiter: char, has_header: bool) -> (Vec<String>, Vec<Vec<String>>) {
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut field = String::new();
    let mut record: Vec<String> = Vec::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
            continue;
        }
        match c {
            '"' if field.is_empty() => in_quotes = true,
            c if c == delimiter => {
                record.push(std::mem::take(&mut field));
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                record.push(std::mem::take(&mut field));
                records.push(std::mem::take(&mut record));
            }
            '\n' => {
                record.push(std::mem::take(&mut field));
                records.push(std::mem::take(&mut record));
            }
            _ => field.push(c),
        }
    }
    // 收尾
    if !field.is_empty() || !record.is_empty() {
        record.push(field);
        records.push(record);
    }
    // 丢掉完全空白的行
    records.retain(|r| !(r.len() == 1 && r[0].trim().is_empty()));

    if records.is_empty() {
        return (Vec::new(), Vec::new());
    }

    if has_header {
        let header = records.remove(0);
        (header, records)
    } else {
        let n = records.iter().map(|r| r.len()).max().unwrap_or(0);
        let header = (1..=n).map(|i| format!("col{i}")).collect();
        (header, records)
    }
}

// ---------------------------------------------------------------- JSON 解析

/// 解析 JSON：支持 `[{...}, ...]` 或 `{...}`（单对象）。
/// 列名取所有对象键的并集，保持首次出现顺序。
pub fn parse_json(text: &str) -> Result<(Vec<String>, Vec<Vec<String>>)> {
    let v: serde_json::Value =
        serde_json::from_str(text).map_err(|e| AppError::msg(format!("JSON 解析失败：{e}")))?;

    let items: Vec<serde_json::Value> = match v {
        serde_json::Value::Array(a) => a,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => return Err(AppError::msg("JSON 顶层必须是对象或对象数组")),
    };

    let mut columns: Vec<String> = Vec::new();
    for it in &items {
        if let serde_json::Value::Object(m) = it {
            for k in m.keys() {
                if !columns.contains(k) {
                    columns.push(k.clone());
                }
            }
        }
    }

    let rows = items
        .iter()
        .map(|it| {
            columns
                .iter()
                .map(|c| match it.get(c) {
                    None | Some(serde_json::Value::Null) => String::new(),
                    Some(serde_json::Value::String(s)) => s.clone(),
                    Some(serde_json::Value::Bool(b)) => b.to_string(),
                    Some(serde_json::Value::Number(n)) => n.to_string(),
                    Some(other) => other.to_string(),
                })
                .collect()
        })
        .collect();

    Ok((columns, rows))
}

// ---------------------------------------------------------------- 读取文件

pub fn read_source(path: &str, opts: &ImportOptions) -> Result<(Vec<String>, Vec<Vec<String>>)> {
    let (cols, mut rows) = match opts.format.as_str() {
        "json" => {
            let text = std::fs::read_to_string(path)
                .map_err(|e| AppError::msg(format!("读取文件失败：{e}")))?;
            let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
            parse_json(text)?
        }
        "excel" => read_excel(path, opts.sheet.as_deref(), opts.has_header)?,
        _ => {
            let text = std::fs::read_to_string(path)
                .map_err(|e| AppError::msg(format!("读取文件失败：{e}")))?;
            let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
            let d = opts.delimiter.chars().next().unwrap_or(',');
            parse_csv(text, d, opts.has_header)
        }
    };

    if opts.skip_rows > 0 {
        rows = rows.into_iter().skip(opts.skip_rows).collect();
    }
    Ok((cols, rows))
}

pub async fn preview(
    conn: &Arc<dyn Connection>,
    db: &str,
    table: &str,
    path: &str,
    opts: &ImportOptions,
    limit: usize,
) -> Result<ImportPreview> {
    let (source_columns, rows) = read_source(path, opts)?;
    let total_rows = rows.len();
    let target_columns = conn
        .list_columns(db, table)
        .await?
        .into_iter()
        .map(|c| c.name)
        .collect();
    Ok(ImportPreview {
        source_columns,
        rows: rows.into_iter().take(limit).collect(),
        total_rows,
        target_columns,
    })
}

// ---------------------------------------------------------------- Excel

/// 列出 Excel 文件里的工作表名
pub fn excel_sheets(path: &str) -> Result<Vec<String>> {
    use calamine::{Reader, open_workbook_auto};
    let wb =
        open_workbook_auto(path).map_err(|e| AppError::msg(format!("打开 Excel 失败：{e}")))?;
    Ok(wb.sheet_names().to_vec())
}

/// 读 Excel 指定工作表（默认第一个），首行作表头
pub fn read_excel(
    path: &str,
    sheet: Option<&str>,
    has_header: bool,
) -> Result<(Vec<String>, Vec<Vec<String>>)> {
    use calamine::{Data, Reader, open_workbook_auto};

    let mut wb =
        open_workbook_auto(path).map_err(|e| AppError::msg(format!("打开 Excel 失败：{e}")))?;

    let names = wb.sheet_names().to_vec();
    if names.is_empty() {
        return Err(AppError::msg("Excel 里没有工作表"));
    }
    let target = match sheet {
        Some(s) if names.iter().any(|n| n == s) => s.to_string(),
        Some(s) => {
            return Err(AppError::msg(format!(
                "工作表「{s}」不存在，可选：{}",
                names.join(", ")
            )));
        }
        None => names[0].clone(),
    };

    let range = wb
        .worksheet_range(&target)
        .map_err(|e| AppError::msg(format!("读取工作表「{target}」失败：{e}")))?;

    let mut grid: Vec<Vec<String>> = Vec::new();
    for row in range.rows() {
        let mut cells: Vec<String> = row
            .iter()
            .map(|c| match c {
                Data::Empty => String::new(),
                Data::String(s) => s.clone(),
                Data::Float(f) => {
                    if f.fract() == 0.0 && f.abs() < 1e15 {
                        format!("{}", *f as i64)
                    } else {
                        f.to_string()
                    }
                }
                Data::Int(i) => i.to_string(),
                Data::Bool(b) => b.to_string(),
                Data::DateTime(dt) => {
                    // Excel 日期是「1899-12-30 起的天数」，转成可读时间
                    let serial = dt.as_f64();
                    match excel_serial_to_datetime(serial) {
                        Some(dt) => dt.format("%Y-%m-%d %H:%M:%S").to_string(),
                        None => serial.to_string(),
                    }
                }
                Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
                Data::Error(e) => format!("#ERR:{e:?}"),
            })
            .collect();
        while cells.last().map(|c| c.is_empty()).unwrap_or(false) {
            cells.pop();
        }
        if !cells.is_empty() {
            grid.push(cells);
        }
    }

    if grid.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }

    if has_header {
        let header: Vec<String> = grid
            .remove(0)
            .into_iter()
            .enumerate()
            .map(|(i, h)| {
                if h.trim().is_empty() {
                    format!("col{}", i + 1)
                } else {
                    h
                }
            })
            .collect();
        Ok((header, grid))
    } else {
        let n = grid.iter().map(|r| r.len()).max().unwrap_or(0);
        Ok(((1..=n).map(|i| format!("col{i}")).collect(), grid))
    }
}

/// Excel 序列日期 → 本地时间（1899-12-30 为原点，兼容 1900 闰年 bug）
fn excel_serial_to_datetime(serial: f64) -> Option<chrono::NaiveDateTime> {
    if !serial.is_finite() || serial < 0.0 {
        return None;
    }
    let days = serial.trunc() as i64;
    let frac = serial.fract();
    let base = chrono::NaiveDate::from_ymd_opt(1899, 12, 30)?;
    let date = base.checked_add_signed(chrono::Duration::days(days))?;
    let secs = (frac * 86400.0).round() as i64;
    Some(
        date.and_time(chrono::NaiveTime::from_num_seconds_from_midnight_opt(
            (secs.rem_euclid(86400)) as u32,
            0,
        )?),
    )
}

// ---------------------------------------------------------------- 值转换

fn is_numeric_type(t: &str) -> bool {
    let t = t.to_ascii_lowercase();
    t.contains("int")
        || t.contains("decimal")
        || t.contains("numeric")
        || t.contains("float")
        || t.contains("double")
        || t.contains("real")
        || t.contains("serial")
        || t == "money"
}

fn is_bool_type(t: &str) -> bool {
    let t = t.to_ascii_lowercase();
    // MySQL 习惯用 tinyint(1) 表示布尔
    t == "bool" || t == "boolean" || t == "bit" || t.starts_with("tinyint(1)")
}

/// 把源字符串转成 SQL 字面量
fn literal(raw: &str, target_type: &str, d: &dyn Dialect, empty_as_null: bool) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return if empty_as_null {
            "NULL".into()
        } else {
            "''".into()
        };
    }
    // 显式 NULL 文本
    if s.eq_ignore_ascii_case("null") {
        return "NULL".into();
    }
    if is_bool_type(target_type) {
        let lower = s.to_ascii_lowercase();
        if matches!(lower.as_str(), "true" | "t" | "yes" | "y" | "1") {
            return "1".into();
        }
        if matches!(lower.as_str(), "false" | "f" | "no" | "n" | "0") {
            return "0".into();
        }
    }
    if is_numeric_type(target_type) {
        if s.parse::<f64>().is_ok_and(|f| f.is_finite()) {
            // 原样输出，保留精度（不经过 f64 往返）
            return s.to_string();
        }
        // Excel / JSON 里的 true/false 落到数值列时转成 1/0
        let lower = s.to_ascii_lowercase();
        if lower == "true" {
            return "1".into();
        }
        if lower == "false" {
            return "0".into();
        }
    }
    d.literal(&crate::driver::CellValue::Text(s.to_string()))
}

// ---------------------------------------------------------------- 执行导入

pub async fn run(
    conn: Arc<dyn Connection>,
    spec: &ImportSpec,
    cancel: Arc<AtomicBool>,
    sink: &mut dyn ImportSink,
) -> Result<u64> {
    let opts = &spec.options;
    let (source_columns, rows) = read_source(&spec.path, opts)?;
    if rows.is_empty() {
        sink.log("文件里没有数据行");
        sink.finished(0);
        return Ok(0);
    }

    // 目标列类型（用于决定是否加引号）
    let target_meta = conn.list_columns(&spec.database, &spec.table).await?;
    let type_of = |name: &str| -> String {
        target_meta
            .iter()
            .find(|c| c.name == name)
            .map(|c| c.type_name.clone())
            .unwrap_or_default()
    };

    // 映射：源下标 -> 目标列名
    let pairs: Vec<(usize, String)> = spec
        .mapping
        .iter()
        .enumerate()
        .filter_map(|(i, t)| t.as_ref().map(|t| (i, t.clone())))
        .collect();
    if pairs.is_empty() {
        return Err(AppError::msg("没有映射任何列"));
    }
    if pairs.iter().any(|(i, _)| *i >= source_columns.len()) {
        return Err(AppError::msg("列映射超出源文件列数"));
    }

    let d = conn.dialect();
    let db = spec.database.as_str();
    let table = spec.table.as_str();
    let qualified = d.qualify(db, table);
    let col_list = pairs
        .iter()
        .map(|(_, t)| d.quote(t))
        .collect::<Vec<_>>()
        .join(", ");

    if opts.truncate_first {
        sink.log(&format!("清空 {db}.{table}"));
        conn.exec(&format!("DELETE FROM {qualified}")).await?;
    }

    let total = rows.len() as u64;
    let mut done = 0u64;
    let batch_size = opts.batch_size.max(1);

    for chunk in rows.chunks(batch_size) {
        if cancel.load(Ordering::Relaxed) {
            sink.log("已取消");
            break;
        }
        let values = chunk
            .iter()
            .map(|r| {
                let vals = pairs
                    .iter()
                    .map(|(i, t)| {
                        let raw = r.get(*i).map(|s| s.as_str()).unwrap_or("");
                        literal(raw, &type_of(t), d, opts.empty_as_null)
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                format!("({vals})")
            })
            .collect::<Vec<_>>()
            .join(",\n  ");

        let sql = format!("INSERT INTO {qualified} ({col_list}) VALUES\n  {values}");
        conn.exec(&sql).await.map_err(|e| {
            AppError::msg(format!(
                "第 {}~{} 行导入失败：{e}",
                done + 1,
                done + chunk.len() as u64
            ))
        })?;
        done += chunk.len() as u64;
        sink.progress(done, total);
    }

    sink.finished(done);
    Ok(done)
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver::dialect::{MYSQL_DIALECT, POSTGRES_DIALECT};
    use proptest::prelude::*;

    #[test]
    fn csv_basic() {
        let (h, r) = parse_csv("a,b,c\n1,2,3\n4,5,6\n", ',', true);
        assert_eq!(h, vec!["a", "b", "c"]);
        assert_eq!(r.len(), 2);
        assert_eq!(r[1], vec!["4", "5", "6"]);
    }

    #[test]
    fn csv_quoted_with_comma_and_newline() {
        let text = "a,b\n\"x,y\",\"line1\nline2\"\n";
        let (h, r) = parse_csv(text, ',', true);
        assert_eq!(h, vec!["a", "b"]);
        assert_eq!(r[0][0], "x,y");
        assert_eq!(r[0][1], "line1\nline2");
    }

    #[test]
    fn csv_escaped_quote() {
        let (_, r) = parse_csv("a\n\"he said \"\"hi\"\"\"\n", ',', true);
        assert_eq!(r[0][0], "he said \"hi\"");
    }

    #[test]
    fn csv_crlf() {
        let (h, r) = parse_csv("a,b\r\n1,2\r\n", ',', true);
        assert_eq!(h, vec!["a", "b"]);
        assert_eq!(r[0], vec!["1", "2"]);
    }

    #[test]
    fn csv_no_header() {
        let (h, r) = parse_csv("1,2\n3,4\n", ',', false);
        assert_eq!(h, vec!["col1", "col2"]);
        assert_eq!(r.len(), 2);
    }

    #[test]
    fn csv_custom_delimiter() {
        let (h, r) = parse_csv("a;b\n1;2\n", ';', true);
        assert_eq!(h, vec!["a", "b"]);
        assert_eq!(r[0], vec!["1", "2"]);
    }

    #[test]
    fn csv_bom_stripped_by_reader() {
        // read_source 负责去 BOM，这里验证解析器本身不受影响
        let (h, _) = parse_csv("a,b\n1,2\n", ',', true);
        assert_eq!(h[0], "a");
    }

    #[test]
    fn json_array_of_objects() {
        let (cols, rows) = parse_json(r#"[{"a":1,"b":"x"},{"a":2,"c":true}]"#).unwrap();
        assert_eq!(cols, vec!["a", "b", "c"]);
        assert_eq!(rows[0], vec!["1", "x", ""]);
        assert_eq!(rows[1], vec!["2", "", "true"]);
    }

    #[test]
    fn json_single_object() {
        let (cols, rows) = parse_json(r#"{"a":1}"#).unwrap();
        assert_eq!(cols, vec!["a"]);
        assert_eq!(rows.len(), 1);
    }

    #[test]
    fn json_rejects_scalar() {
        assert!(parse_json("42").is_err());
        assert!(parse_json("not json").is_err());
    }

    #[test]
    fn literal_numeric_unquoted() {
        assert_eq!(literal("42", "int", &MYSQL_DIALECT, false), "42");
        assert_eq!(
            literal("3.14", "decimal(10,2)", &MYSQL_DIALECT, false),
            "3.14"
        );
        // 数值列但内容不是数字 → 退回字符串，让数据库报错而不是静默丢数据
        assert_eq!(literal("abc", "int", &MYSQL_DIALECT, false), "'abc'");
    }

    #[test]
    fn literal_decimal_precision_kept() {
        // 不能经过 f64 往返，否则 0.1 + 0.2 之类会变形
        assert_eq!(
            literal("123456789012345.67", "decimal(20,2)", &MYSQL_DIALECT, false),
            "123456789012345.67"
        );
    }

    #[test]
    fn literal_string_escaped() {
        assert_eq!(
            literal("O'Brien", "varchar(20)", &MYSQL_DIALECT, false),
            "'O''Brien'"
        );
        assert_eq!(
            literal("O'Brien", "text", &POSTGRES_DIALECT, false),
            "'O''Brien'"
        );
    }

    #[test]
    fn literal_empty_and_null() {
        assert_eq!(literal("", "text", &MYSQL_DIALECT, false), "''");
        assert_eq!(literal("", "text", &MYSQL_DIALECT, true), "NULL");
        assert_eq!(literal("NULL", "text", &MYSQL_DIALECT, false), "NULL");
        assert_eq!(literal("  ", "int", &MYSQL_DIALECT, true), "NULL");
    }

    #[test]
    fn literal_bool_into_numeric_column() {
        // Excel 的布尔落到 tinyint(1) / int 列
        assert_eq!(literal("true", "tinyint(1)", &MYSQL_DIALECT, false), "1");
        assert_eq!(literal("false", "tinyint(1)", &MYSQL_DIALECT, false), "0");
        assert_eq!(literal("true", "int", &MYSQL_DIALECT, false), "1");
        assert_eq!(literal("FALSE", "smallint", &MYSQL_DIALECT, false), "0");
    }

    #[test]
    fn literal_bool() {
        assert_eq!(literal("true", "boolean", &POSTGRES_DIALECT, false), "1");
        assert_eq!(literal("no", "bool", &MYSQL_DIALECT, false), "0");
    }

    #[test]
    fn excel_serial_dates() {
        // 2026-01-01 = 46023
        let d = excel_serial_to_datetime(46023.0).unwrap();
        assert_eq!(d.format("%Y-%m-%d").to_string(), "2026-01-01");
        // 带时间：0.5 天 = 12:00
        let d = excel_serial_to_datetime(46023.5).unwrap();
        assert_eq!(d.format("%H:%M:%S").to_string(), "12:00:00");
        // 非法值
        assert!(excel_serial_to_datetime(-1.0).is_none());
        assert!(excel_serial_to_datetime(f64::NAN).is_none());
    }

    #[test]
    fn numeric_type_detection() {
        assert!(is_numeric_type("bigint"));
        assert!(is_numeric_type("DECIMAL(12,2)"));
        assert!(is_numeric_type("double precision"));
        assert!(!is_numeric_type("varchar(20)"));
        assert!(!is_numeric_type("text"));
    }

    proptest! {
        #[test]
        fn parse_csv_never_panics(s in ".*", delim in any::<char>(), header in any::<bool>()) {
            let _ = parse_csv(&s, delim, header);
        }
    }
}
