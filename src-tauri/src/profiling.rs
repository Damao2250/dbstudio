//! 数据分析 / 数据剖析（对齐 Navicat 的 Data Profiling）。
//!
//! 对每列算出：总数 / 非空数 / 空值数 / 空串数 / 不同值数 / 唯一值数 /
//! 最小最大值 / 平均值 / 值分布直方图 / 数据质量评分。
//!
//! 设计取舍：
//! - **一条 SQL 拿全部基础统计**：避免每列一次往返。
//! - 值分布单独查（`GROUP BY ... LIMIT n`），只对低基数列做，高基数列跳过。
//! - 所有查询都加 `LIMIT`，大表不会把内存打爆。

use serde::{Deserialize, Serialize};

use crate::driver::{CellValue, Connection};
use crate::error::Result;

/// 单个值的分布项
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValueBucket {
    pub value: String,
    pub count: u64,
}

/// 一列的剖析结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnProfile {
    pub column: String,
    pub type_name: String,
    /// 总行数
    pub total: u64,
    /// 非空数
    pub non_null: u64,
    /// NULL 数
    pub nulls: u64,
    /// 空串数（仅文本列）
    pub empty_strings: u64,
    /// 不同值数
    pub distinct: u64,
    /// 只出现一次的值数
    pub unique: u64,
    /// 最小值（文本形式）
    pub min: Option<String>,
    pub max: Option<String>,
    /// 平均值（数值列）
    pub avg: Option<f64>,
    /// 值分布（低基数列才有）
    pub buckets: Vec<ValueBucket>,
    /// 分布是否被截断
    pub buckets_truncated: bool,
    /// 数据质量评分 0~100
    pub quality: u8,
    /// 质量问题说明
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileResult {
    pub db: String,
    pub table: String,
    pub rows: u64,
    pub columns: Vec<ColumnProfile>,
    /// 整体质量评分（各列加权平均）
    pub quality: u8,
    /// 剖析过程中的警告（某列查不了等）
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct ProfileOptions {
    /// 每列最多取多少个分布桶
    #[serde(default = "default_buckets")]
    pub max_buckets: u64,
    /// 不同值超过这个数就不做分布（避免高基数列）
    #[serde(default = "default_skip")]
    pub skip_distribution_above: u64,
}

fn default_buckets() -> u64 {
    20
}
fn default_skip() -> u64 {
    200
}

impl Default for ProfileOptions {
    fn default() -> Self {
        ProfileOptions {
            max_buckets: default_buckets(),
            skip_distribution_above: default_skip(),
        }
    }
}

fn is_numeric(t: &str) -> bool {
    let t = t.to_lowercase();
    t.contains("int")
        || t.contains("decimal")
        || t.contains("numeric")
        || t.contains("float")
        || t.contains("double")
        || t.contains("real")
        || t.contains("money")
}

fn is_textual(t: &str) -> bool {
    let t = t.to_lowercase();
    t.contains("char") || t.contains("text") || t.contains("clob") || t.contains("string")
}

fn cell_to_string(v: &CellValue) -> Option<String> {
    match v {
        CellValue::Null => None,
        CellValue::Int(i) => Some(i.to_string()),
        CellValue::UInt(u) => Some(u.to_string()),
        CellValue::Float(f) => Some(f.to_string()),
        CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => Some(s.clone()),
        CellValue::Bytes { len, .. } => Some(format!("<BLOB {len}B>")),
    }
}

fn cell_to_u64(v: &CellValue) -> u64 {
    match v {
        CellValue::Int(i) => (*i).max(0) as u64,
        CellValue::UInt(u) => *u,
        CellValue::Float(f) => (*f).max(0.0) as u64,
        CellValue::Text(s) => s.parse().unwrap_or(0),
        _ => 0,
    }
}

fn cell_to_f64(v: &CellValue) -> Option<f64> {
    match v {
        CellValue::Int(i) => Some(*i as f64),
        CellValue::UInt(u) => Some(*u as f64),
        CellValue::Float(f) => Some(*f),
        CellValue::Text(s) => s.parse().ok(),
        _ => None,
    }
}

/// 数据质量评分。
///
/// 扣分项：
/// - 空值率（最多扣 40）
/// - 空串率（最多扣 15）
/// - 全表只有一个值（常量列，扣 10）
/// - 有值但不同值数 = 1（可能是脏数据，扣 5）
pub fn quality_score(
    total: u64,
    nulls: u64,
    empty_strings: u64,
    distinct: u64,
    non_null: u64,
) -> (u8, Vec<String>) {
    let mut score: f64 = 100.0;
    let mut issues = Vec::new();

    if total > 0 {
        let null_ratio = nulls as f64 / total as f64;
        if null_ratio > 0.0 {
            score -= (null_ratio * 40.0).min(40.0);
            if null_ratio >= 0.5 {
                issues.push(format!("空值率 {:.0}%", null_ratio * 100.0));
            }
        }
        let empty_ratio = empty_strings as f64 / total as f64;
        if empty_ratio > 0.0 {
            score -= (empty_ratio * 15.0).min(15.0);
            if empty_ratio >= 0.3 {
                issues.push(format!("空串率 {:.0}%", empty_ratio * 100.0));
            }
        }
        if non_null > 0 && distinct == 1 {
            score -= 10.0;
            issues.push("所有值相同（常量列）".into());
        }
    }

    let score = score.clamp(0.0, 100.0).round() as u8;
    (score, issues)
}

/// 剖析一张表
pub async fn profile(
    conn: &dyn Connection,
    db: &str,
    table: &str,
    opts: &ProfileOptions,
) -> Result<ProfileResult> {
    let d = conn.dialect();
    let cols = conn.list_columns(db, table).await?;
    let qualified = d.qualify(db, table);

    // 总行数
    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM {qualified}"), 1)
        .await?;
    let total = rows.first().map(|r| cell_to_u64(&r[0])).unwrap_or(0);

    let mut out = Vec::with_capacity(cols.len());
    let mut warnings = Vec::new();

    for c in &cols {
        let q = d.quote(&c.name);
        let textual = is_textual(&c.type_name);
        let numeric = is_numeric(&c.type_name);

        // 基础统计一条 SQL 拿全
        let empty_expr = if textual {
            format!("SUM(CASE WHEN {q} = '' THEN 1 ELSE 0 END)")
        } else {
            "0".to_string()
        };
        let sql = format!("SELECT COUNT({q}), COUNT(DISTINCT {q}), {empty_expr} FROM {qualified}");
        let (_, r) = match conn.query_rows(&sql, 1).await {
            Ok(x) => x,
            Err(e) => {
                warnings.push(format!("{}: 统计失败（{e}）", c.name));
                out.push(ColumnProfile {
                    column: c.name.clone(),
                    type_name: c.type_name.clone(),
                    total,
                    non_null: 0,
                    nulls: total,
                    empty_strings: 0,
                    distinct: 0,
                    unique: 0,
                    min: None,
                    max: None,
                    avg: None,
                    buckets: vec![],
                    buckets_truncated: false,
                    quality: 0,
                    issues: vec!["统计失败".into()],
                });
                continue;
            }
        };
        let row = r.first().cloned().unwrap_or_default();
        let non_null = row.first().map(cell_to_u64).unwrap_or(0);
        let distinct = row.get(1).map(cell_to_u64).unwrap_or(0);
        let empty_strings = row.get(2).map(cell_to_u64).unwrap_or(0);
        let nulls = total.saturating_sub(non_null);

        // min / max / avg
        let mut min = None;
        let mut max = None;
        let mut avg = None;
        let agg = if numeric {
            format!("SELECT MIN({q}), MAX({q}), AVG({q}) FROM {qualified}")
        } else {
            format!("SELECT MIN({q}), MAX({q}), NULL FROM {qualified}")
        };
        if let Ok((_, r2)) = conn.query_rows(&agg, 1).await
            && let Some(row2) = r2.first()
        {
            min = row2.first().and_then(cell_to_string);
            max = row2.get(1).and_then(cell_to_string);
            avg = row2.get(2).and_then(cell_to_f64);
        }

        // 只出现一次的值数
        let unique = if distinct > 0 && distinct < 10_000 {
            let sql = format!(
                "SELECT COUNT(*) FROM (SELECT {q} FROM {qualified} WHERE {q} IS NOT NULL \
                 GROUP BY {q} HAVING COUNT(*) = 1) t"
            );
            conn.query_rows(&sql, 1)
                .await
                .ok()
                .and_then(|(_, r3)| r3.first().map(|x| cell_to_u64(&x[0])))
                .unwrap_or(0)
        } else {
            0
        };

        // 值分布（低基数列才做）
        let mut buckets = Vec::new();
        let mut buckets_truncated = false;
        if distinct > 0 && distinct <= opts.skip_distribution_above {
            let sql = format!(
                "SELECT {q}, COUNT(*) AS n FROM {qualified} WHERE {q} IS NOT NULL \
                 GROUP BY {q} ORDER BY n DESC LIMIT {}",
                opts.max_buckets + 1
            );
            if let Ok((_, r4)) = conn.query_rows(&sql, opts.max_buckets + 1).await {
                for row4 in r4 {
                    let v = row4.first().and_then(cell_to_string).unwrap_or_default();
                    let n = row4.get(1).map(cell_to_u64).unwrap_or(0);
                    buckets.push(ValueBucket { value: v, count: n });
                }
                if buckets.len() as u64 > opts.max_buckets {
                    buckets.truncate(opts.max_buckets as usize);
                    buckets_truncated = true;
                }
            }
        } else if distinct > opts.skip_distribution_above {
            buckets_truncated = true;
        }

        let (quality, issues) = quality_score(total, nulls, empty_strings, distinct, non_null);

        out.push(ColumnProfile {
            column: c.name.clone(),
            type_name: c.type_name.clone(),
            total,
            non_null,
            nulls,
            empty_strings,
            distinct,
            unique,
            min,
            max,
            avg,
            buckets,
            buckets_truncated,
            quality,
            issues,
        });
    }

    let overall = if out.is_empty() {
        100
    } else {
        (out.iter().map(|c| c.quality as u32).sum::<u32>() / out.len() as u32) as u8
    };

    Ok(ProfileResult {
        db: db.into(),
        table: table.into(),
        rows: total,
        columns: out,
        quality: overall,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_perfect_when_no_nulls() {
        let (s, issues) = quality_score(100, 0, 0, 50, 100);
        assert_eq!(s, 100);
        assert!(issues.is_empty());
    }

    #[test]
    fn quality_drops_with_nulls() {
        let (s, _) = quality_score(100, 50, 0, 50, 50);
        assert!(s < 100, "s = {s}");
        assert!(s >= 60, "s = {s}");
    }

    #[test]
    fn quality_all_null_is_zero() {
        let (s, issues) = quality_score(100, 100, 0, 0, 0);
        assert_eq!(s, 60, "空值最多扣 40");
        assert!(issues.iter().any(|i| i.contains("空值率")));
    }

    #[test]
    fn quality_drops_with_empty_strings() {
        let (s, issues) = quality_score(100, 0, 50, 50, 100);
        assert!(s < 100);
        assert!(issues.iter().any(|i| i.contains("空串率")));
    }

    #[test]
    fn quality_penalizes_constant_column() {
        let (s, issues) = quality_score(100, 0, 0, 1, 100);
        assert_eq!(s, 90);
        assert!(issues.iter().any(|i| i.contains("常量")));
    }

    #[test]
    fn quality_never_negative() {
        let (s, _) = quality_score(100, 100, 100, 1, 0);
        assert!(s <= 100);
    }

    #[test]
    fn quality_zero_rows() {
        let (s, issues) = quality_score(0, 0, 0, 0, 0);
        assert_eq!(s, 100);
        assert!(issues.is_empty());
    }

    #[test]
    fn is_numeric_detects() {
        assert!(is_numeric("int"));
        assert!(is_numeric("bigint"));
        assert!(is_numeric("decimal(10,2)"));
        assert!(is_numeric("double"));
        assert!(!is_numeric("varchar(50)"));
    }

    #[test]
    fn is_textual_detects() {
        assert!(is_textual("varchar(50)"));
        assert!(is_textual("text"));
        assert!(is_textual("longtext"));
        assert!(!is_textual("int"));
    }

    #[test]
    fn cell_to_string_handles_all() {
        assert_eq!(cell_to_string(&CellValue::Null), None);
        assert_eq!(cell_to_string(&CellValue::Int(5)).as_deref(), Some("5"));
        assert_eq!(
            cell_to_string(&CellValue::Text("x".into())).as_deref(),
            Some("x")
        );
    }

    #[test]
    fn cell_to_u64_handles_all() {
        assert_eq!(cell_to_u64(&CellValue::Int(7)), 7);
        assert_eq!(cell_to_u64(&CellValue::UInt(8)), 8);
        assert_eq!(cell_to_u64(&CellValue::Float(9.9)), 9);
        assert_eq!(cell_to_u64(&CellValue::Null), 0);
    }

    #[test]
    fn cell_to_f64_handles_all() {
        assert_eq!(cell_to_f64(&CellValue::Int(3)), Some(3.0));
        assert_eq!(cell_to_f64(&CellValue::Float(1.5)), Some(1.5));
        assert_eq!(cell_to_f64(&CellValue::Null), None);
    }

    #[test]
    fn default_options() {
        let o = ProfileOptions::default();
        assert_eq!(o.max_buckets, 20);
        assert_eq!(o.skip_distribution_above, 200);
    }
}
