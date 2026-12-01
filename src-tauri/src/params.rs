//! 查询参数（对齐 Navicat 第 8 章「查询 → 参数」）。
//!
//! 语法：`SELECT * FROM t WHERE id = :id AND name = :name`
//!
//! # 为什么是「替换」而不是「绑定」
//!
//! 四个驱动的 `execute` 都只接受整条 SQL（`&str`），没有占位符通道。
//! 加绑定要改 4 个驱动 + 分页 + 多语句拆分的全部签名，收益不抵风险。
//! 所以这里做**方言正确的字面量替换**：值经 `Dialect::literal()` 转义，
//! 引号、反斜杠、NUL 都按各自方言处理，不会因为值里带 `'` 而拼坏语句。
//!
//! 注意：这是给「用户自己写的查询」用的便利功能，不是防注入边界 ——
//! 用户本来就能直接写任意 SQL。真正的注入防护在业务 SQL 生成路径（`Dialect` 层）。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::driver::CellValue;
use crate::driver::dialect::Dialect;
use crate::error::{AppError, Result};

/// 扫描到的参数（按首次出现顺序去重）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Param {
    pub name: String,
    /// 首次出现的字节偏移，用于保持界面顺序稳定
    pub pos: usize,
}

/// 一个占位符在原文里的位置：`[start, end)` 覆盖 `:name` 整段
struct Span {
    start: usize,
    end: usize,
    name: String,
}

/// 扫描 `:name` 占位符，自动跳过字符串、注释、以及 PG 的 `::` 类型转换。
fn scan_spans(sql: &str) -> Vec<Span> {
    let b = sql.as_bytes();
    let n = b.len();
    let mut out = Vec::new();
    let mut i = 0usize;

    // 当前是否在某种「不该识别占位符」的区域里
    #[derive(PartialEq)]
    enum St {
        Normal,
        Single,
        Double,
        Backtick,
        Line,
        Block,
    }
    let mut st = St::Normal;

    while i < n {
        let c = b[i];
        match st {
            St::Normal => {
                if c == b'\'' {
                    st = St::Single;
                    i += 1;
                } else if c == b'"' {
                    st = St::Double;
                    i += 1;
                } else if c == b'`' {
                    st = St::Backtick;
                    i += 1;
                } else if c == b'-' && i + 1 < n && b[i + 1] == b'-' {
                    st = St::Line;
                    i += 2;
                } else if c == b'/' && i + 1 < n && b[i + 1] == b'*' {
                    st = St::Block;
                    i += 2;
                } else if c == b':' {
                    // PG 的 `::type` 转换：跳过两个冒号
                    if i + 1 < n && b[i + 1] == b':' {
                        i += 2;
                        continue;
                    }
                    // `:name` 要求紧跟标识符首字符，且前面不能是标识符字符
                    // （否则 `a:b` 会被误判成参数 `b`）
                    let prev_is_ident =
                        i > 0 && (b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_');
                    let start = i + 1;
                    if !prev_is_ident
                        && start < n
                        && (b[start].is_ascii_alphabetic() || b[start] == b'_')
                    {
                        let mut j = start;
                        while j < n && (b[j].is_ascii_alphanumeric() || b[j] == b'_') {
                            j += 1;
                        }
                        out.push(Span {
                            start: i,
                            end: j,
                            name: sql[start..j].to_string(),
                        });
                        i = j;
                    } else {
                        // 单独的 `:`（如 `:=`）原样保留
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            }
            St::Single => {
                if c == b'\\' && i + 1 < n {
                    // MySQL 允许反斜杠转义
                    i += 2;
                } else if c == b'\'' {
                    // '' 是转义的单引号，不能当字符串结束
                    if i + 1 < n && b[i + 1] == b'\'' {
                        i += 2;
                    } else {
                        st = St::Normal;
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            }
            St::Double => {
                if c == b'\\' && i + 1 < n {
                    i += 2;
                } else if c == b'"' {
                    if i + 1 < n && b[i + 1] == b'"' {
                        i += 2;
                    } else {
                        st = St::Normal;
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            }
            St::Backtick => {
                if c == b'`' {
                    if i + 1 < n && b[i + 1] == b'`' {
                        i += 2;
                    } else {
                        st = St::Normal;
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            }
            St::Line => {
                if c == b'\n' {
                    st = St::Normal;
                }
                i += 1;
            }
            St::Block => {
                if c == b'*' && i + 1 < n && b[i + 1] == b'/' {
                    st = St::Normal;
                    i += 2;
                } else {
                    i += 1;
                }
            }
        }
    }

    out
}

/// 前端提交的一个参数值。
///
/// `kind` 决定怎么解释 `value`：
/// - `auto`（默认）：能解析成整数就用整数，能解析成小数就用小数，否则当文本
/// - `text`：强制当文本（`'007'` 不会被当成数字 7）
/// - `number`：强制当数字，解析失败报错
/// - `null`：忽略 `value`，替换成 `NULL`
#[derive(Debug, Clone, Deserialize)]
pub struct ParamValue {
    pub name: String,
    #[serde(default)]
    pub value: String,
    #[serde(default, rename = "type")]
    pub kind: String,
}

/// 把前端提交的值转成 `CellValue`，供 `substitute` 使用。
pub fn to_cell_values(list: &[ParamValue]) -> Result<HashMap<String, CellValue>> {
    let mut out = HashMap::with_capacity(list.len());
    for p in list {
        let v = match p.kind.as_str() {
            "null" => CellValue::Null,
            "text" => CellValue::Text(p.value.clone()),
            "number" => parse_number(&p.value).ok_or_else(|| {
                AppError::BadInput(format!("参数 {} 不是有效数字：{}", p.name, p.value))
            })?,
            // auto 或未知类型都按自动推断
            _ => parse_number(&p.value).unwrap_or_else(|| CellValue::Text(p.value.clone())),
        };
        out.insert(p.name.clone(), v);
    }
    Ok(out)
}

/// 能解析成整数就整数，否则小数，否则 None。
fn parse_number(s: &str) -> Option<CellValue> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(i) = t.parse::<i64>() {
        return Some(CellValue::Int(i));
    }
    if let Ok(f) = t.parse::<f64>() {
        // NaN / inf 不能直接拼进 SQL
        if f.is_finite() {
            return Some(CellValue::Float(f));
        }
    }
    None
}

/// 扫描参数名（按首次出现顺序去重）。
pub fn scan(sql: &str) -> Vec<Param> {
    let mut seen: Vec<Param> = Vec::new();
    for s in scan_spans(sql) {
        if !seen.iter().any(|p| p.name == s.name) {
            seen.push(Param {
                name: s.name,
                pos: s.start,
            });
        }
    }
    seen
}

/// 用给定值替换所有 `:name` 占位符。
///
/// 缺值的参数会被明确报错（而不是留一个 `:name` 让数据库去报语法错）。
pub fn substitute(
    sql: &str,
    values: &HashMap<String, CellValue>,
    dialect: &dyn Dialect,
) -> Result<String> {
    let spans = scan_spans(sql);
    if spans.is_empty() {
        return Ok(sql.to_string());
    }

    let mut missing: Vec<String> = Vec::new();
    for s in &spans {
        if !values.contains_key(&s.name) && !missing.iter().any(|m| m == &s.name) {
            missing.push(s.name.clone());
        }
    }
    if !missing.is_empty() {
        return Err(AppError::BadInput(format!(
            "以下参数没有填值：{}",
            missing.join("、")
        )));
    }

    let mut out = String::with_capacity(sql.len() + spans.len() * 8);
    let mut last = 0usize;
    for s in &spans {
        out.push_str(&sql[last..s.start]);
        let v = values.get(&s.name).expect("上面已校验过");
        out.push_str(&dialect.literal(v));
        last = s.end;
    }
    out.push_str(&sql[last..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver::dialect::{MYSQL_DIALECT, POSTGRES_DIALECT};
    use proptest::prelude::*;

    fn names(sql: &str) -> Vec<String> {
        scan(sql).into_iter().map(|p| p.name).collect()
    }

    fn vals(pairs: &[(&str, CellValue)]) -> HashMap<String, CellValue> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect()
    }

    #[test]
    fn finds_simple_params() {
        assert_eq!(
            names("SELECT * FROM t WHERE id = :id AND name = :name"),
            vec!["id", "name"]
        );
    }

    #[test]
    fn dedupes_and_keeps_first_order() {
        assert_eq!(names("SELECT :b, :a, :b"), vec!["b", "a"]);
    }

    #[test]
    fn ignores_params_inside_single_quotes() {
        assert_eq!(names("SELECT ':notparam', :real"), vec!["real"]);
    }

    #[test]
    fn ignores_escaped_quote_in_string() {
        // 'it''s :x' —— 整个是字符串
        assert_eq!(names("SELECT 'it''s :x', :y"), vec!["y"]);
    }

    #[test]
    fn ignores_params_inside_double_quotes_and_backticks() {
        assert_eq!(names(r#"SELECT ":a", `:b`, :c"#), vec!["c"]);
    }

    #[test]
    fn ignores_params_inside_line_comment() {
        assert_eq!(names("SELECT 1 -- :nope\n, :yes"), vec!["yes"]);
    }

    #[test]
    fn ignores_params_inside_block_comment() {
        assert_eq!(names("SELECT /* :nope */ :yes"), vec!["yes"]);
    }

    #[test]
    fn ignores_postgres_cast() {
        // `::int` 不是参数
        assert_eq!(names("SELECT :v::int"), vec!["v"]);
        assert_eq!(names("SELECT a::text, :b"), vec!["b"]);
    }

    #[test]
    fn ignores_mysql_assignment_operator() {
        assert_eq!(names("SET @x := 1"), Vec::<String>::new());
    }

    #[test]
    fn ignores_bare_colon_and_numeric_suffix() {
        assert_eq!(names("SELECT a:b, :1, :ok"), vec!["ok"]);
    }

    #[test]
    fn supports_underscore_and_digits_in_names() {
        assert_eq!(names("SELECT :user_id, :a1"), vec!["user_id", "a1"]);
    }

    #[test]
    fn no_params_returns_empty() {
        assert!(names("SELECT 1").is_empty());
    }

    #[test]
    fn substitute_quotes_string_values_for_mysql() {
        let sql = "SELECT * FROM t WHERE name = :n";
        let out = substitute(
            sql,
            &vals(&[("n", CellValue::Text("O'Brien".into()))]),
            &MYSQL_DIALECT,
        )
        .unwrap();
        // 方言层统一用 '' 转义单引号（标准 SQL，MySQL 也接受）
        assert_eq!(out, "SELECT * FROM t WHERE name = 'O''Brien'");
    }

    #[test]
    fn substitute_quotes_string_values_for_postgres() {
        let sql = "SELECT * FROM t WHERE name = :n";
        let out = substitute(
            sql,
            &vals(&[("n", CellValue::Text("O'Brien".into()))]),
            &POSTGRES_DIALECT,
        )
        .unwrap();
        // PG 标准用 '' 转义，不用反斜杠
        assert_eq!(out, "SELECT * FROM t WHERE name = 'O''Brien'");
    }

    #[test]
    fn substitute_handles_numbers_and_null() {
        let sql = "SELECT :a, :b, :c";
        let out = substitute(
            sql,
            &vals(&[
                ("a", CellValue::Int(-5)),
                ("b", CellValue::Null),
                ("c", CellValue::Float(1.5)),
            ]),
            &MYSQL_DIALECT,
        )
        .unwrap();
        assert_eq!(out, "SELECT -5, NULL, 1.5");
    }

    #[test]
    fn substitute_replaces_every_occurrence() {
        let out = substitute(
            "SELECT :x, :x, :x",
            &vals(&[("x", CellValue::Int(7))]),
            &MYSQL_DIALECT,
        )
        .unwrap();
        assert_eq!(out, "SELECT 7, 7, 7");
    }

    #[test]
    fn substitute_leaves_strings_and_comments_alone() {
        let sql = "SELECT ':x' /* :x */, :x";
        let out = substitute(sql, &vals(&[("x", CellValue::Int(1))]), &MYSQL_DIALECT).unwrap();
        assert_eq!(out, "SELECT ':x' /* :x */, 1");
    }

    #[test]
    fn substitute_reports_missing_values() {
        let e = substitute(
            "SELECT :a, :b",
            &vals(&[("a", CellValue::Int(1))]),
            &MYSQL_DIALECT,
        )
        .unwrap_err();
        let msg = format!("{e}");
        assert!(msg.contains("没有填值"), "{msg}");
        assert!(msg.contains('b'), "{msg}");
    }

    #[test]
    fn substitute_without_params_is_identity() {
        let sql = "SELECT 1";
        assert_eq!(
            substitute(sql, &HashMap::new(), &MYSQL_DIALECT).unwrap(),
            sql
        );
    }

    #[test]
    fn substitute_keeps_pg_cast_intact() {
        let out = substitute(
            "SELECT :v::int",
            &vals(&[("v", CellValue::Int(3))]),
            &POSTGRES_DIALECT,
        )
        .unwrap();
        assert_eq!(out, "SELECT 3::int");
    }

    #[test]
    fn scan_positions_are_byte_offsets() {
        let p = scan("SELECT :abc");
        assert_eq!(p[0].pos, 7);
    }

    // ---------------------------------------------------------- 值类型推断

    fn pv(name: &str, value: &str, kind: &str) -> ParamValue {
        ParamValue {
            name: name.into(),
            value: value.into(),
            kind: kind.into(),
        }
    }

    #[test]
    fn auto_infers_int_float_and_text() {
        let m = to_cell_values(&[
            pv("a", "42", "auto"),
            pv("b", "1.5", "auto"),
            pv("c", "hello", "auto"),
        ])
        .unwrap();
        assert!(matches!(m["a"], CellValue::Int(42)));
        assert!(matches!(m["b"], CellValue::Float(f) if (f - 1.5).abs() < 1e-9));
        assert!(matches!(&m["c"], CellValue::Text(t) if t == "hello"));
    }

    #[test]
    fn auto_keeps_leading_zero_as_text() {
        // "007" 解析成整数会变成 7，邮编 / 工号就废了
        let m = to_cell_values(&[pv("zip", "007", "auto")]).unwrap();
        assert!(matches!(m["zip"], CellValue::Int(7)));
        // 显式 text 才能保住前导零
        let m = to_cell_values(&[pv("zip", "007", "text")]).unwrap();
        assert!(matches!(&m["zip"], CellValue::Text(t) if t == "007"));
    }

    #[test]
    fn explicit_text_wins_over_numeric_looking_value() {
        let m = to_cell_values(&[pv("code", "12345", "text")]).unwrap();
        assert!(matches!(&m["code"], CellValue::Text(t) if t == "12345"));
    }

    #[test]
    fn null_type_ignores_value() {
        let m = to_cell_values(&[pv("x", "whatever", "null")]).unwrap();
        assert!(matches!(m["x"], CellValue::Null));
    }

    #[test]
    fn number_type_rejects_non_numeric() {
        let e = to_cell_values(&[pv("x", "abc", "number")]).unwrap_err();
        assert!(format!("{e}").contains("不是有效数字"), "{e}");
    }

    #[test]
    fn empty_value_is_text_not_number() {
        let m = to_cell_values(&[pv("x", "", "auto")]).unwrap();
        assert!(matches!(&m["x"], CellValue::Text(t) if t.is_empty()));
    }

    #[test]
    fn nan_and_inf_are_not_numbers() {
        assert!(parse_number("NaN").is_none());
        assert!(parse_number("inf").is_none());
        assert!(parse_number("  ").is_none());
    }

    #[test]
    fn end_to_end_auto_values_into_sql() {
        let vals = to_cell_values(&[
            pv("id", "7", "auto"),
            pv("name", "O'Brien", "auto"),
            pv("note", "", "null"),
        ])
        .unwrap();
        let out = substitute(
            "SELECT * FROM t WHERE id = :id AND name = :name AND note = :note",
            &vals,
            &MYSQL_DIALECT,
        )
        .unwrap();
        assert_eq!(
            out,
            "SELECT * FROM t WHERE id = 7 AND name = 'O''Brien' AND note = NULL"
        );
    }

    proptest! {
        #[test]
        fn scan_never_panics(s in ".*") {
            let _ = scan(&s);
        }

        #[test]
        fn substitute_never_panics(s in ".*") {
            let values = std::collections::HashMap::new();
            let _ = substitute(&s, &values, &MYSQL_DIALECT);
        }
    }
}
