//! 数据传输引擎：把源查询结果批量写入目标表。
//!
//! 设计要点：
//! 源端先分批生成临时 SQL，读取完整且校验通过后再写入目标。
//! - **批量 INSERT**：每 `batch_size` 行合成一条多值 INSERT，减少往返。
//! - **可取消**：外部 `AtomicBool`，每批检查一次。
//! - **冲突策略**：追加 / 清空后追加 / 忽略冲突（方言各自实现）。

use std::io::{BufRead, BufReader, BufWriter, Seek, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::driver::{CellValue, ColumnMeta, Connection, DbKind, PageSink};
use crate::error::{AppError, Result};

// ---------------------------------------------------------------- 规格

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TransferMode {
    /// 直接追加
    Append,
    /// 先清空目标表再写入
    Truncate,
    /// 主键冲突时忽略该行
    Ignore,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnMap {
    /// 源列名
    pub source: String,
    /// 目标列名（空 = 跳过该列）
    pub target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferSpec {
    pub source_session: String,
    /// 源查询（通常是 `SELECT * FROM db.table`）
    pub source_sql: String,
    pub target_session: String,
    pub target_db: String,
    pub target_table: String,
    pub columns: Vec<ColumnMap>,
    #[serde(default = "default_mode")]
    pub mode: TransferMode,
    #[serde(default = "default_batch")]
    pub batch_size: usize,
    /// 源端分页大小
    #[serde(default = "default_page")]
    pub page_size: usize,
}

fn default_mode() -> TransferMode {
    TransferMode::Append
}
fn default_batch() -> usize {
    500
}
fn default_page() -> usize {
    1000
}

// ---------------------------------------------------------------- 进度回调

pub trait TransferSink: Send {
    fn started(&mut self, source_columns: &[ColumnMeta], target_columns: &[String]);
    fn progress(&mut self, rows: u64, elapsed_ms: u64);
    fn log(&mut self, message: &str);
    fn finished(&mut self, rows: u64, elapsed_ms: u64);
    fn failed(&mut self, message: &str);
}

// ---------------------------------------------------------------- 引擎

struct Stage<'a> {
    spec: &'a TransferSpec,
    dialect: &'static dyn crate::driver::dialect::Dialect,
    targets: Vec<String>,
    columns: Option<Vec<ColumnMeta>>,
    map: Vec<usize>,
    file: BufWriter<std::fs::File>,
    rows: u64,
    error: Option<AppError>,
    cancel: &'a AtomicBool,
}

impl PageSink for Stage<'_> {
    fn started(&mut self, _: &str, _: usize, _: &str, cols: &[ColumnMeta]) {
        if self.columns.is_some() || cols.is_empty() {
            self.failed("传输需要一个有列的结果集");
            return;
        }
        self.columns = Some(cols.to_vec());
        match build_index_map(cols, &self.spec.columns) {
            Ok(map) => self.map = map,
            Err(e) => self.error = Some(e),
        }
    }
    fn page(&mut self, _: usize, rows: Vec<Vec<CellValue>>) {
        for chunk in rows.chunks(self.spec.batch_size.clamp(1, 5000)) {
            if self.error.is_some() || self.cancel.load(Ordering::Relaxed) {
                return;
            }
            if self.map.is_empty() || chunk.iter().any(|r| self.map.iter().any(|&i| i >= r.len())) {
                self.failed("源数据与映射列不匹配");
                return;
            }
            let batch: Vec<Vec<_>> = chunk
                .iter()
                .map(|r| self.map.iter().map(|&i| r[i].clone()).collect())
                .collect();
            let sql = build_insert(self.dialect, self.spec, &self.targets, &batch);
            if let Err(e) = serde_json::to_writer(&mut self.file, &(batch.len(), sql)) {
                self.failed(&e.to_string());
                return;
            }
            if let Err(e) = writeln!(self.file) {
                self.failed(&e.to_string());
                return;
            }
            self.rows += batch.len() as u64;
        }
    }
    fn finished(&mut self, _: usize, summary: &crate::driver::ExecSummary) {
        if summary.truncated {
            self.failed("源结果已截断");
        }
    }
    fn failed(&mut self, msg: &str) {
        self.error = Some(AppError::msg(msg));
    }
}

pub async fn run(
    source: Arc<dyn Connection>,
    target: Arc<dyn Connection>,
    spec: &TransferSpec,
    cancel: Arc<AtomicBool>,
    sink: &mut dyn TransferSink,
) -> Result<u64> {
    let t0 = Instant::now();
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::msg("传输已取消"));
    }
    let targets: Vec<_> = spec
        .columns
        .iter()
        .filter(|c| !c.target.is_empty())
        .map(|c| c.target.clone())
        .collect();
    if targets.is_empty() {
        return Err(AppError::msg("没有选择任何目标列"));
    }
    let mut unique = std::collections::HashSet::new();
    if targets.iter().any(|name| !unique.insert(name)) {
        return Err(AppError::msg("目标列重复"));
    }
    let d = target.dialect();
    if spec.mode == TransferMode::Truncate {
        let cols = target
            .list_columns(&spec.target_db, &spec.target_table)
            .await?;
        if targets
            .iter()
            .any(|name| !cols.iter().any(|c| &c.name == name))
        {
            return Err(AppError::msg("目标列不存在"));
        }
    }
    let mut stage = Stage {
        spec,
        dialect: d,
        targets,
        columns: None,
        map: vec![],
        file: BufWriter::new(tempfile::tempfile()?),
        rows: 0,
        error: None,
        cancel: &cancel,
    };
    let id = uuid::Uuid::new_v4().to_string();
    let summary = tokio::select! {
        result = source.execute(&id, &spec.source_sql, None, spec.page_size.clamp(1, 10000), u64::MAX, &mut stage) => result?,
        _ = async {
            while !cancel.load(Ordering::Relaxed) {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
        } => {
            let _ = source.cancel(&id).await;
            return Err(AppError::msg("传输已取消"));
        }
    };
    if cancel.load(Ordering::Acquire) {
        return Err(AppError::msg("传输已取消"));
    }
    if let Some(e) = stage.error {
        return Err(e);
    }
    if summary.truncated || summary.rows != stage.rows {
        return Err(AppError::msg("源结果不完整，已停止传输"));
    }
    let cols = stage.columns.ok_or_else(|| AppError::msg("没有源结果集"))?;
    stage.file.rewind()?;
    let file = stage.file.into_inner().map_err(|e| e.into_error())?;
    file.sync_all()?;
    let reader = BufReader::new(file);
    sink.started(&cols, &stage.targets);
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::msg("传输已取消"));
    }
    if spec.mode == TransferMode::Truncate {
        let writes = reader.lines().map(|line| {
            serde_json::from_str::<(u64, String)>(&line?).map_err(|e| AppError::msg(e.to_string()))
        });
        let batch = crate::driver::atomic::WriteBatch {
            database: spec.target_db.clone(),
            table: spec.target_table.clone(),
            // MySQL TRUNCATE 会隐式提交，不能用于可回滚覆盖。
            clear: Some(format!(
                "DELETE FROM {}",
                d.qualify(&spec.target_db, &spec.target_table)
            )),
            writes: Box::new(writes),
            expected: stage.rows,
            cancel,
        };
        sink.log("正在事务中替换目标数据");
        let count = target.write_atomic(batch).await?;
        sink.finished(count, t0.elapsed().as_millis() as u64);
        return Ok(count);
    }
    let mut total = 0;
    for line in reader.lines() {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::msg(format!("已取消，已写入 {total} 行")));
        }
        let (rows, sql): (u64, String) =
            serde_json::from_str(&line?).map_err(|e| AppError::msg(e.to_string()))?;
        let n = target.exec(&sql).await?;
        total += if n == 0 { rows } else { n };
        sink.progress(total, t0.elapsed().as_millis() as u64);
    }
    sink.finished(total, t0.elapsed().as_millis() as u64);
    Ok(total)
}

/// 源列名 -> 源结果集下标
fn build_index_map(cols: &[ColumnMeta], maps: &[ColumnMap]) -> Result<Vec<usize>> {
    let mut out = Vec::new();
    for m in maps {
        if m.target.is_empty() {
            continue;
        }
        let idx = cols
            .iter()
            .position(|c| c.name == m.source)
            .ok_or_else(|| AppError::msg(format!("源结果集中找不到列：{}", m.source)))?;
        out.push(idx);
    }
    Ok(out)
}

fn build_insert(
    d: &dyn crate::driver::dialect::Dialect,
    spec: &TransferSpec,
    target_cols: &[String],
    rows: &[Vec<CellValue>],
) -> String {
    let cols = target_cols
        .iter()
        .map(|c| d.quote(c))
        .collect::<Vec<_>>()
        .join(", ");
    let values = rows
        .iter()
        .map(|r| {
            let vals = r
                .iter()
                .map(|v| d.literal(v))
                .collect::<Vec<_>>()
                .join(", ");
            format!("({vals})")
        })
        .collect::<Vec<_>>()
        .join(",\n  ");

    let head = match (spec.mode, d.kind()) {
        (TransferMode::Ignore, DbKind::Mysql | DbKind::Mariadb) => "INSERT IGNORE INTO",
        (TransferMode::Ignore, DbKind::Sqlite) => "INSERT OR IGNORE INTO",
        _ => "INSERT INTO",
    };

    let mut sql = format!(
        "{head} {} ({cols}) VALUES\n  {values}",
        d.qualify(&spec.target_db, &spec.target_table)
    );

    // PostgreSQL 的冲突忽略是后缀
    if spec.mode == TransferMode::Ignore && matches!(d.kind(), DbKind::Postgres | DbKind::Gauss) {
        sql.push_str(" ON CONFLICT DO NOTHING");
    }
    sql
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver::dialect::MYSQL_DIALECT;

    fn spec(mode: TransferMode) -> TransferSpec {
        TransferSpec {
            source_session: "s".into(),
            source_sql: "SELECT * FROM a".into(),
            target_session: "t".into(),
            target_db: "db".into(),
            target_table: "tbl".into(),
            columns: vec![],
            mode,
            batch_size: 500,
            page_size: 1000,
        }
    }

    #[test]
    fn builds_multi_row_insert() {
        let rows = vec![
            vec![CellValue::Int(1), CellValue::Text("a".into())],
            vec![CellValue::Int(2), CellValue::Null],
        ];
        let sql = build_insert(
            &MYSQL_DIALECT,
            &spec(TransferMode::Append),
            &["id".to_string(), "name".to_string()],
            &rows,
        );
        assert!(sql.starts_with("INSERT INTO `db`.`tbl` (`id`, `name`) VALUES"));
        assert!(sql.contains("(1, 'a')"));
        assert!(sql.contains("(2, NULL)"));
    }

    #[test]
    fn ignore_mode_mysql() {
        let sql = build_insert(
            &MYSQL_DIALECT,
            &spec(TransferMode::Ignore),
            &["id".to_string()],
            &[vec![CellValue::Int(1)]],
        );
        assert!(sql.starts_with("INSERT IGNORE INTO"));
    }

    #[test]
    fn index_map_skips_empty_target() {
        let cols = vec![
            ColumnMeta {
                name: "a".into(),
                type_name: "INT".into(),
                nullable: false,
            },
            ColumnMeta {
                name: "b".into(),
                type_name: "TEXT".into(),
                nullable: true,
            },
        ];
        let maps = vec![
            ColumnMap {
                source: "a".into(),
                target: "x".into(),
            },
            ColumnMap {
                source: "b".into(),
                target: String::new(),
            },
        ];
        assert_eq!(build_index_map(&cols, &maps).unwrap(), vec![0]);
    }

    #[test]
    fn index_map_errors_on_missing_column() {
        let cols = vec![ColumnMeta {
            name: "a".into(),
            type_name: "INT".into(),
            nullable: false,
        }];
        let maps = vec![ColumnMap {
            source: "zzz".into(),
            target: "x".into(),
        }];
        assert!(build_index_map(&cols, &maps).is_err());
    }
}
