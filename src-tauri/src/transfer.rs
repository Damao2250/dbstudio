//! 数据传输引擎：把源查询结果批量写入目标表。
//!
//! 设计要点：
//! - **流式**：源端用 `execute` 的 PageSink 把分页结果推到一个无界 channel，
//!   消费端边收边攒批，内存只占一个批次。
//! - **批量 INSERT**：每 `batch_size` 行合成一条多值 INSERT，减少往返。
//! - **可取消**：外部 `AtomicBool`，每批检查一次。
//! - **冲突策略**：追加 / 清空后追加 / 忽略冲突（方言各自实现）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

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

/// 把源端分页结果转发到 channel 的 sink
struct ChannelPageSink {
    tx: mpsc::UnboundedSender<Vec<Vec<CellValue>>>,
    columns: Arc<Mutex<Vec<ColumnMeta>>>,
}

impl PageSink for ChannelPageSink {
    fn started(&mut self, _q: &str, _i: usize, _sql: &str, columns: &[ColumnMeta]) {
        *self.columns.lock().unwrap() = columns.to_vec();
    }
    fn page(&mut self, _i: usize, rows: Vec<Vec<CellValue>>) {
        let _ = self.tx.send(rows);
    }
    fn finished(&mut self, _i: usize, _s: &crate::driver::ExecSummary) {}
    fn failed(&mut self, _m: &str) {}
}

pub async fn run(
    source: Arc<dyn Connection>,
    target: Arc<dyn Connection>,
    spec: &TransferSpec,
    cancel: Arc<AtomicBool>,
    sink: &mut dyn TransferSink,
) -> Result<u64> {
    let t0 = Instant::now();
    let batch_size = spec.batch_size.clamp(1, 5000);
    let page_size = spec.page_size.clamp(1, 10_000);

    // 1. 清空目标表
    if spec.mode == TransferMode::Truncate {
        let sql = target
            .dialect()
            .truncate_table(&spec.target_db, &spec.target_table);
        sink.log(&format!("清空目标表：{sql}"));
        target.exec(&sql).await?;
    }

    // 目标列先校验，避免源端任务已经启动后才发现没选列
    let target_cols: Vec<String> = spec
        .columns
        .iter()
        .filter(|c| !c.target.is_empty())
        .map(|c| c.target.clone())
        .collect();
    if target_cols.is_empty() {
        return Err(AppError::msg("没有选择任何目标列"));
    }

    // 2. 启动源端流式读取
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<Vec<CellValue>>>();
    let columns = Arc::new(Mutex::new(Vec::<ColumnMeta>::new()));
    let page_sink = ChannelPageSink {
        tx,
        columns: columns.clone(),
    };
    let qid = uuid::Uuid::new_v4().to_string();
    let exec_qid = qid.clone();
    let src_sql = spec.source_sql.clone();
    let src = source.clone();
    let exec_task = tokio::spawn(async move {
        let mut s = page_sink;
        src.execute(&exec_qid, &src_sql, None, page_size, u64::MAX, &mut s)
            .await
    });

    // 3. 消费并批量写入

    let mut total = 0u64;
    let mut batch: Vec<Vec<CellValue>> = Vec::with_capacity(batch_size);
    let mut index_map: Option<Vec<usize>> = None;
    let mut announced = false;

    while let Some(page) = rx.recv().await {
        if cancel.load(Ordering::Relaxed) {
            let _ = source.cancel(&qid).await;
            sink.log("已取消");
            break;
        }

        // 首次收到数据时确定列映射
        if index_map.is_none() {
            let cols = columns.lock().unwrap().clone();
            let map = match build_index_map(&cols, &spec.columns) {
                Ok(m) => m,
                Err(e) => {
                    let _ = source.cancel(&qid).await;
                    exec_task.abort();
                    return Err(e);
                }
            };
            sink.started(&cols, &target_cols);
            announced = true;
            index_map = Some(map);
        }
        let map = index_map.as_ref().unwrap();

        for row in page {
            let projected: Vec<CellValue> = map
                .iter()
                .map(|&i| row.get(i).cloned().unwrap_or(CellValue::Null))
                .collect();
            batch.push(projected);
            if batch.len() >= batch_size {
                let n = match flush(&target, spec, &target_cols, &batch).await {
                    Ok(n) => n,
                    Err(e) => {
                        let _ = source.cancel(&qid).await;
                        exec_task.abort();
                        return Err(e);
                    }
                };
                total += n;
                batch.clear();
                sink.progress(total, t0.elapsed().as_millis() as u64);
            }
        }
    }

    if !batch.is_empty() {
        let n = match flush(&target, spec, &target_cols, &batch).await {
            Ok(n) => n,
            Err(e) => {
                let _ = source.cancel(&qid).await;
                exec_task.abort();
                return Err(e);
            }
        };
        total += n;
    }

    // 4. 收尾：检查源端是否报错
    match exec_task.await {
        Ok(Ok(_)) => {}
        Ok(Err(e)) => {
            sink.failed(&e.to_string());
            return Err(e);
        }
        Err(e) => {
            let msg = format!("源端任务异常：{e}");
            sink.failed(&msg);
            return Err(AppError::msg(msg));
        }
    }

    if !announced {
        // 源表为空：仍然回报一次 started，便于前端展示列
        let cols = columns.lock().unwrap().clone();
        sink.started(&cols, &target_cols);
    }

    let elapsed = t0.elapsed().as_millis() as u64;
    sink.finished(total, elapsed);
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

/// 一批行合成一条多值 INSERT 并执行
async fn flush(
    target: &Arc<dyn Connection>,
    spec: &TransferSpec,
    target_cols: &[String],
    rows: &[Vec<CellValue>],
) -> Result<u64> {
    if rows.is_empty() {
        return Ok(0);
    }
    let sql = build_insert(target.dialect(), spec, target_cols, rows);
    let affected = target.exec(&sql).await?;
    Ok(if affected == 0 {
        rows.len() as u64
    } else {
        affected
    })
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
