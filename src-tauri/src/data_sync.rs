//! 数据同步：按主键比对两张表的数据差异，生成 INSERT / UPDATE / DELETE 并执行。
//!
//! 与 `schema_sync`（只比结构）互补：这里比的是**行数据**。
//!
//! 流程：
//! 1. `plan()` 把源表和目标表都读进内存（按主键建索引），算出三类差异
//! 2. 前端展示差异摘要 + 样例
//! 3. `apply()` 按方言生成 SQL 批量执行
//!
//! 安全：默认只做 INSERT + UPDATE，**DELETE 默认关闭**（避免误删目标端数据）。

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::driver::{CellValue, ColumnMeta, Connection};
use crate::error::{AppError, Result};

/// 单表最多读多少行（防止把内存吃光）
const MAX_ROWS: usize = 200_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct DataSyncOptions {
    /// 用于匹配行的列（通常是主键）
    #[serde(default)]
    pub key_columns: Vec<String>,
    #[serde(default = "yes")]
    pub do_insert: bool,
    #[serde(default = "yes")]
    pub do_update: bool,
    /// 默认关闭：目标端独有的行不删除
    #[serde(default)]
    pub do_delete: bool,
    #[serde(default = "batch")]
    pub batch_size: usize,
}

fn yes() -> bool {
    true
}
fn batch() -> usize {
    200
}

impl Default for DataSyncOptions {
    fn default() -> Self {
        Self {
            key_columns: Vec::new(),
            do_insert: true,
            do_update: true,
            do_delete: false,
            batch_size: 200,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncSample {
    /// 主键的可读形式，如 `id=42`
    pub key: String,
    /// 变更摘要，如 `amount: 100.00 → 120.00`
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DataSyncPlan {
    pub source_columns: Vec<String>,
    pub target_columns: Vec<String>,
    /// 两边都有的列（参与同步）
    pub common_columns: Vec<String>,
    pub key_columns: Vec<String>,
    pub inserts: usize,
    pub updates: usize,
    pub deletes: usize,
    pub unchanged: usize,
    pub source_rows: usize,
    pub target_rows: usize,
    pub insert_samples: Vec<SyncSample>,
    pub update_samples: Vec<SyncSample>,
    pub delete_samples: Vec<SyncSample>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DataSyncResult {
    pub inserted: u64,
    pub updated: u64,
    pub deleted: u64,
}

pub trait SyncSink: Send {
    fn log(&mut self, message: &str);
    fn progress(&mut self, done: u64, total: u64);
    fn finished(&mut self, r: &DataSyncResult);
    fn failed(&mut self, message: &str);
}

// ---------------------------------------------------------------- 值归一化

/// 把值转成可比较的规范字符串。
/// DECIMAL 保留原文（`100.00` ≠ `100`），浮点用最短往返表示。
fn canonical(v: &CellValue) -> String {
    match v {
        CellValue::Null => "\u{0}NULL".to_string(),
        CellValue::Int(i) => i.to_string(),
        CellValue::UInt(u) => u.to_string(),
        CellValue::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                format!("{f}")
            }
        }
        CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => s.clone(),
        CellValue::Bytes { raw, preview, .. } => {
            if raw.is_empty() {
                preview.clone()
            } else {
                crate::driver::dialect::to_hex(raw)
            }
        }
    }
}

fn key_of(row: &[CellValue], idx: &[usize]) -> String {
    idx.iter()
        .map(|i| {
            canonical(row.get(*i).unwrap_or(&CellValue::Null))
                .replace('\\', "\\\\")
                .replace('\u{1}', "\\1")
        })
        .collect::<Vec<_>>()
        .join("\u{1}")
}

fn key_label(row: &[CellValue], idx: &[usize], names: &[String]) -> String {
    idx.iter()
        .zip(names)
        .map(|(i, n)| format!("{n}={}", row.get(*i).map(short).unwrap_or_default()))
        .collect::<Vec<_>>()
        .join(", ")
}

fn short(v: &CellValue) -> String {
    let s = match v {
        CellValue::Null => "NULL".to_string(),
        CellValue::Int(i) => i.to_string(),
        CellValue::UInt(u) => u.to_string(),
        CellValue::Float(f) => format!("{f}"),
        CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => s.clone(),
        CellValue::Bytes { len, .. } => format!("<BLOB {len}B>"),
    };
    if s.chars().count() > 40 {
        format!("{}…", s.chars().take(40).collect::<String>())
    } else {
        s
    }
}

// ---------------------------------------------------------------- 读全表

async fn read_all(
    conn: &Arc<dyn Connection>,
    db: &str,
    table: &str,
) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
    let d = conn.dialect();
    let sql = format!("SELECT * FROM {}", d.qualify(db, table));
    let (cols, rows) = conn.query_rows(&sql, MAX_ROWS as u64 + 1).await?;
    if rows.len() > MAX_ROWS {
        return Err(AppError::msg(format!(
            "{db}.{table} 超过 {MAX_ROWS} 行，无法完整比对，已停止同步"
        )));
    }
    Ok((cols, rows))
}

// ---------------------------------------------------------------- 生成计划

pub async fn plan(
    src: &Arc<dyn Connection>,
    src_db: &str,
    src_table: &str,
    tgt: &Arc<dyn Connection>,
    tgt_db: &str,
    tgt_table: &str,
    opts: &DataSyncOptions,
) -> Result<(DataSyncPlan, PlanData)> {
    if opts.key_columns.is_empty() {
        return Err(AppError::msg("请先选择用于匹配的主键列"));
    }

    let (src_cols, src_rows) = read_all(src, src_db, src_table).await?;
    let (tgt_cols, tgt_rows) = read_all(tgt, tgt_db, tgt_table).await?;

    let src_names: Vec<String> = src_cols.iter().map(|c| c.name.clone()).collect();
    let tgt_names: Vec<String> = tgt_cols.iter().map(|c| c.name.clone()).collect();

    let warnings = Vec::new();

    // 公共列（按源表顺序）
    let common: Vec<String> = src_names
        .iter()
        .filter(|n| tgt_names.contains(n))
        .cloned()
        .collect();
    if common.is_empty() {
        return Err(AppError::msg("两张表没有同名列，无法同步"));
    }

    // 主键列必须在两边都存在
    for k in &opts.key_columns {
        if !src_names.contains(k) {
            return Err(AppError::msg(format!("源表没有列 {k}")));
        }
        if !tgt_names.contains(k) {
            return Err(AppError::msg(format!("目标表没有列 {k}")));
        }
    }

    // 列下标
    let src_idx: Vec<usize> = common
        .iter()
        .map(|n| src_names.iter().position(|x| x == n).unwrap())
        .collect();
    let tgt_idx: Vec<usize> = common
        .iter()
        .map(|n| tgt_names.iter().position(|x| x == n).unwrap())
        .collect();
    let key_src: Vec<usize> = opts
        .key_columns
        .iter()
        .map(|k| src_names.iter().position(|x| x == k).unwrap())
        .collect();
    let key_tgt: Vec<usize> = opts
        .key_columns
        .iter()
        .map(|k| tgt_names.iter().position(|x| x == k).unwrap())
        .collect();

    // 目标表建索引
    let mut tgt_map: HashMap<String, Vec<CellValue>> = HashMap::with_capacity(tgt_rows.len());
    for r in &tgt_rows {
        if key_tgt.iter().any(|&i| matches!(r[i], CellValue::Null))
            || tgt_map.insert(key_of(r, &key_tgt), r.clone()).is_some()
        {
            return Err(AppError::msg("目标表匹配键为空或重复，无法唯一定位记录"));
        }
    }

    let mut inserts: Vec<Vec<CellValue>> = Vec::new();
    let mut updates: Vec<(Vec<CellValue>, Vec<CellValue>)> = Vec::new();
    let mut unchanged = 0usize;
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    for r in &src_rows {
        let k = key_of(r, &key_src);
        if key_src.iter().any(|&i| matches!(r[i], CellValue::Null)) || !seen.insert(k.clone()) {
            return Err(AppError::msg("源表匹配键为空或重复，无法唯一定位记录"));
        }
        let src_proj: Vec<CellValue> = src_idx.iter().map(|i| r[*i].clone()).collect();

        match tgt_map.get(&k) {
            None => inserts.push(src_proj),
            Some(t) => {
                let tgt_proj: Vec<CellValue> = tgt_idx.iter().map(|i| t[*i].clone()).collect();
                let changed = src_proj
                    .iter()
                    .zip(&tgt_proj)
                    .any(|(a, b)| canonical(a) != canonical(b));
                if changed {
                    updates.push((tgt_proj, src_proj));
                } else {
                    unchanged += 1;
                }
            }
        }
    }

    // 目标端独有的行
    let mut deletes: Vec<Vec<CellValue>> = Vec::new();
    for r in &tgt_rows {
        let k = key_of(r, &key_tgt);
        if !seen.contains(&k) {
            deletes.push(tgt_idx.iter().map(|i| r[*i].clone()).collect());
        }
    }

    let key_names = opts.key_columns.clone();
    let insert_samples = inserts
        .iter()
        .take(20)
        .map(|r| SyncSample {
            key: key_label(r, &key_in(&common, &key_names), &key_names),
            detail: "新增".into(),
        })
        .collect();
    let update_samples = updates
        .iter()
        .take(20)
        .map(|(old, new)| {
            let diffs: Vec<String> = common
                .iter()
                .enumerate()
                .filter(|(i, _)| canonical(&old[*i]) != canonical(&new[*i]))
                .take(4)
                .map(|(i, n)| format!("{n}: {} → {}", short(&old[i]), short(&new[i])))
                .collect();
            SyncSample {
                key: key_label(new, &key_in(&common, &key_names), &key_names),
                detail: diffs.join("; "),
            }
        })
        .collect();
    let delete_samples = deletes
        .iter()
        .take(20)
        .map(|r| SyncSample {
            key: key_label(r, &key_in(&common, &key_names), &key_names),
            detail: "目标端独有".into(),
        })
        .collect();

    let plan = DataSyncPlan {
        source_columns: src_names,
        target_columns: tgt_names,
        common_columns: common.clone(),
        key_columns: key_names,
        inserts: inserts.len(),
        updates: updates.len(),
        deletes: deletes.len(),
        unchanged,
        source_rows: src_rows.len(),
        target_rows: tgt_rows.len(),
        insert_samples,
        update_samples,
        delete_samples,
        warnings,
    };

    Ok((
        plan,
        PlanData {
            columns: common,
            inserts,
            updates,
            deletes,
        },
    ))
}

/// 主键列在 `common` 里的下标
fn key_in(common: &[String], keys: &[String]) -> Vec<usize> {
    keys.iter()
        .map(|k| common.iter().position(|c| c == k).unwrap_or(0))
        .collect()
}

/// 计划的实际数据（不序列化给前端，避免传输大量行）
pub struct PlanData {
    pub columns: Vec<String>,
    pub inserts: Vec<Vec<CellValue>>,
    pub updates: Vec<(Vec<CellValue>, Vec<CellValue>)>,
    pub deletes: Vec<Vec<CellValue>>,
}

// ---------------------------------------------------------------- 执行

#[allow(clippy::too_many_arguments)]
pub async fn apply(
    tgt: Arc<dyn Connection>,
    tgt_db: &str,
    tgt_table: &str,
    plan: &DataSyncPlan,
    data: PlanData,
    opts: &DataSyncOptions,
    cancel: Arc<AtomicBool>,
    sink: &mut dyn SyncSink,
) -> Result<DataSyncResult> {
    let d = tgt.dialect();
    let qualified = d.qualify(tgt_db, tgt_table);
    let key_pos = key_in(&data.columns, &plan.key_columns);
    let bs = opts.batch_size.max(1);

    let mut result = DataSyncResult {
        inserted: 0,
        updated: 0,
        deleted: 0,
    };

    let total = (data.inserts.len() + data.updates.len() + data.deletes.len()) as u64;
    let mut done = 0u64;

    // ---- INSERT
    if opts.do_insert && !data.inserts.is_empty() {
        let col_list = data
            .columns
            .iter()
            .map(|c| d.quote(c))
            .collect::<Vec<_>>()
            .join(", ");
        for chunk in data.inserts.chunks(bs) {
            if cancel.load(Ordering::Relaxed) {
                sink.log("已取消");
                break;
            }
            let values = chunk
                .iter()
                .map(|r| {
                    format!(
                        "({})",
                        r.iter()
                            .map(|v| d.literal(v))
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                })
                .collect::<Vec<_>>()
                .join(",\n  ");
            let sql = format!("INSERT INTO {qualified} ({col_list}) VALUES\n  {values}");
            tgt.exec(&sql).await?;
            result.inserted += chunk.len() as u64;
            done += chunk.len() as u64;
            sink.progress(done, total);
        }
        sink.log(&format!("插入 {} 行", result.inserted));
    }

    // ---- UPDATE（逐行，因为 WHERE 条件各不相同）
    if opts.do_update && !data.updates.is_empty() {
        for (old, new) in &data.updates {
            if cancel.load(Ordering::Relaxed) {
                sink.log("已取消");
                break;
            }
            let sets = data
                .columns
                .iter()
                .enumerate()
                .filter(|(i, _)| !key_pos.contains(i))
                .map(|(i, c)| format!("{} = {}", d.quote(c), d.literal(&new[i])))
                .collect::<Vec<_>>()
                .join(", ");
            if sets.is_empty() {
                continue;
            }
            let where_clause = key_pos
                .iter()
                .map(|i| format!("{} = {}", d.quote(&data.columns[*i]), d.literal(&old[*i])))
                .collect::<Vec<_>>()
                .join(" AND ");
            let sql = format!("UPDATE {qualified} SET {sets} WHERE {where_clause}");
            tgt.exec(&sql).await?;
            result.updated += 1;
            done += 1;
            if done.is_multiple_of(20) {
                sink.progress(done, total);
            }
        }
        sink.log(&format!("更新 {} 行", result.updated));
    }

    // ---- DELETE
    if opts.do_delete && !data.deletes.is_empty() {
        for r in &data.deletes {
            if cancel.load(Ordering::Relaxed) {
                sink.log("已取消");
                break;
            }
            let where_clause = key_pos
                .iter()
                .map(|i| format!("{} = {}", d.quote(&data.columns[*i]), d.literal(&r[*i])))
                .collect::<Vec<_>>()
                .join(" AND ");
            let sql = format!("DELETE FROM {qualified} WHERE {where_clause}");
            tgt.exec(&sql).await?;
            result.deleted += 1;
            done += 1;
            if done.is_multiple_of(20) {
                sink.progress(done, total);
            }
        }
        sink.log(&format!("删除 {} 行", result.deleted));
    }

    sink.finished(&result);
    Ok(result)
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_distinguishes_null_and_empty() {
        assert_ne!(
            canonical(&CellValue::Null),
            canonical(&CellValue::Text(String::new()))
        );
    }

    #[test]
    fn canonical_decimal_keeps_scale() {
        // DECIMAL 走 Text 通道，100.00 与 100 视为不同
        assert_ne!(
            canonical(&CellValue::Text("100.00".into())),
            canonical(&CellValue::Text("100".into()))
        );
    }

    #[test]
    fn canonical_int_vs_float_same_value() {
        // 整数值的 Float 与 Int 归一后相同，避免误判为变更
        assert_eq!(
            canonical(&CellValue::Int(5)),
            canonical(&CellValue::Float(5.0))
        );
    }

    #[test]
    fn canonical_float_fraction() {
        assert_eq!(canonical(&CellValue::Float(1.5)), "1.5");
    }

    #[test]
    fn canonical_bytes_uses_full_hex() {
        let v = CellValue::Bytes {
            len: 2,
            preview: "AAAA".into(),
            raw: vec![0xde, 0xad],
        };
        assert_eq!(canonical(&v), "DEAD");
    }

    #[test]
    fn composite_keys_escape_embedded_separators() {
        let a = [
            CellValue::Text("a\u{1}b".into()),
            CellValue::Text("c".into()),
        ];
        let b = [
            CellValue::Text("a".into()),
            CellValue::Text("b\u{1}c".into()),
        ];
        assert_ne!(key_of(&a, &[0, 1]), key_of(&b, &[0, 1]));
    }

    #[test]
    fn key_of_joins_with_separator() {
        let row = vec![CellValue::Int(1), CellValue::Text("a".into())];
        assert_eq!(key_of(&row, &[0, 1]), "1\u{1}a");
        // 单列
        assert_eq!(key_of(&row, &[0]), "1");
    }

    #[test]
    fn key_of_missing_index_is_null() {
        let row = vec![CellValue::Int(1)];
        assert!(key_of(&row, &[5]).starts_with('\u{0}'));
    }

    #[test]
    fn short_truncates_long_text() {
        let v = CellValue::Text("x".repeat(100));
        let s = short(&v);
        assert!(s.ends_with('…'));
        assert!(s.chars().count() <= 41);
    }

    #[test]
    fn key_in_maps_names_to_positions() {
        let common = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        let keys = vec!["c".to_string(), "a".to_string()];
        assert_eq!(key_in(&common, &keys), vec![2, 0]);
    }
}
