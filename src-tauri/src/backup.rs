//! 备份 / 还原。
//!
//! **原生协议实现**，不依赖外部 `mysqldump` / `pg_dump`，三平台行为一致。
//!
//! 备份产物是标准 SQL 文件（可选 gzip）：
//! ```sql
//! -- DB Studio backup ...
//! DROP TABLE IF EXISTS `t`;
//! CREATE TABLE `t` (...);
//! INSERT INTO `t` (...) VALUES (...),(...);
//! ```
//!
//! 还原时按语句切分（复用 `sql_split`，能正确处理 `DELIMITER`、字符串内分号），
//! 逐条执行并统计。

use std::fs::File;
use std::io::{BufWriter, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use crate::driver::{CellValue, ColumnMeta, Connection, DbKind, ExecSummary, PageSink};
use crate::error::{AppError, Result};

// ---------------------------------------------------------------- 选项

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct BackupOptions {
    #[serde(default = "t")]
    pub include_structure: bool,
    #[serde(default = "t")]
    pub include_data: bool,
    #[serde(default = "batch")]
    pub batch_size: usize,
    #[serde(default)]
    pub compress: bool,
    /// 只备份这些表（None = 全部）
    #[serde(default)]
    pub tables: Option<Vec<String>>,
}

fn t() -> bool {
    true
}
fn batch() -> usize {
    500
}

impl Default for BackupOptions {
    fn default() -> Self {
        Self {
            include_structure: true,
            include_data: true,
            batch_size: 500,
            compress: false,
            tables: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct RestoreOptions {
    /// 出错时是否继续（默认 false：遇到错误立即停止）
    #[serde(default)]
    pub continue_on_error: bool,
    /// 每批执行多少条语句后汇报进度
    #[serde(default = "batch")]
    pub batch_size: usize,
}

impl Default for RestoreOptions {
    fn default() -> Self {
        Self {
            continue_on_error: false,
            batch_size: 500,
        }
    }
}

// ---------------------------------------------------------------- 进度回调

pub trait BackupSink: Send {
    fn log(&mut self, message: &str);
    fn progress(&mut self, table: &str, rows: u64, bytes: u64);
    fn finished(&mut self, rows: u64, bytes: u64, path: &str);
    fn failed(&mut self, message: &str);
}

// ---------------------------------------------------------------- 输出流

enum Out {
    Plain(BufWriter<File>),
    Gzip(GzEncoder<BufWriter<File>>),
}

impl Write for Out {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Out::Plain(w) => w.write(buf),
            Out::Gzip(w) => w.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Out::Plain(w) => w.flush(),
            Out::Gzip(w) => w.flush(),
        }
    }
}

// ---------------------------------------------------------------- 备份

/// 把源端分页结果转发到 channel 的 sink
struct PageForward {
    tx: mpsc::UnboundedSender<Vec<Vec<CellValue>>>,
    columns: Arc<Mutex<Vec<ColumnMeta>>>,
}

impl PageSink for PageForward {
    fn started(&mut self, _q: &str, _i: usize, _sql: &str, columns: &[ColumnMeta]) {
        *self.columns.lock().unwrap() = columns.to_vec();
    }
    fn page(&mut self, _i: usize, rows: Vec<Vec<CellValue>>) {
        let _ = self.tx.send(rows);
    }
    fn finished(&mut self, _i: usize, _s: &ExecSummary) {}
    fn failed(&mut self, _m: &str) {}
}

pub async fn dump(
    conn: Arc<dyn Connection>,
    db: &str,
    path: &str,
    opts: &BackupOptions,
    cancel: Arc<AtomicBool>,
    sink: &mut dyn BackupSink,
) -> Result<(u64, u64)> {
    let p = Path::new(path);
    let tmp = tempfile::NamedTempFile::new_in(p.parent().unwrap_or(Path::new(".")))?;
    let file = tmp.reopen()?;
    let bw = BufWriter::new(file);
    let mut out = if opts.compress {
        Out::Gzip(GzEncoder::new(bw, Compression::default()))
    } else {
        Out::Plain(bw)
    };

    let kind = conn.kind();
    let d = conn.dialect();

    // 文件头
    writeln!(
        out,
        "-- DB Studio backup\n-- database: {db}\n-- kind: {kind:?}\n-- date: {}\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    )?;
    match kind {
        DbKind::Mysql | DbKind::Mariadb => {
            // 备份文件里的 CREATE TABLE 是 table_ddl 原样输出（不带库名前缀），
            // 而 DROP / INSERT 带前缀。不先 USE 的话，还原到别的库时
            // CREATE 会建到当前默认库，DROP/INSERT 却指向原库，直接报错。
            let q = d.quote(db);
            writeln!(out, "CREATE DATABASE IF NOT EXISTS {q};\nUSE {q};\n")?;
            writeln!(out, "SET FOREIGN_KEY_CHECKS=0;\n")?
        }
        DbKind::Sqlite => writeln!(out, "PRAGMA foreign_keys=OFF;\n")?,
        DbKind::SqlServer => writeln!(out, "SET NOCOUNT ON;\n")?,
        DbKind::Redis => writeln!(out, "# Redis backup\n")?,
        DbKind::Mongo => writeln!(out, "# MongoDB backup\n")?,
        DbKind::Oracle => writeln!(out, "SET DEFINE OFF;\n")?,
        DbKind::Snowflake => {}
        DbKind::Dm => {}
        DbKind::Postgres | DbKind::Gauss => {}
    }

    // 表清单
    let mut tables: Vec<String> = conn
        .list_tables(db)
        .await?
        .into_iter()
        .filter(|t| t.kind == "table")
        .map(|t| t.name)
        .collect();
    if let Some(only) = &opts.tables {
        tables.retain(|t| only.iter().any(|o| o == t));
        if only.is_empty() || only.iter().any(|name| !tables.contains(name)) {
            return Err(AppError::msg("未选中表或指定备份表不存在"));
        }
    }
    tables.sort();
    sink.log(&format!("共 {} 张表", tables.len()));

    let mut total_rows = 0u64;

    for table in &tables {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::msg("备份已取消"));
        }

        // Redis：table_ddl 已经包含 DEL + 重建命令，直接写入，不走 SQL INSERT。
        if kind == DbKind::Redis || kind == DbKind::Mongo {
            match conn.table_ddl(db, table).await {
                Ok(ddl) if !ddl.trim().is_empty() => {
                    writeln!(
                        out,
                        "{}
",
                        ddl.trim_end()
                    )?;
                }
                Ok(_) => return Err(AppError::msg(format!("{table}: 无可用备份内容"))),
                Err(e) => return Err(AppError::msg(format!("{table}: 读取失败（{e}）"))),
            }
            continue;
        }

        // 结构
        if opts.include_structure {
            match conn.table_ddl(db, table).await {
                // 这里判断的是 table_ddl 的返回值本身：
                // 以 -- 开头说明后端给的是错误占位（如 "-- 加载失败: ..."），不是真 DDL
                Ok(ddl) if !ddl.trim().is_empty() && !ddl.starts_with("--") => {
                    writeln!(out, "-- ------------------------------ {table}")?;
                    // 和下面 table_ddl 输出的 CREATE TABLE 保持一致：都不带库名，
                    // 靠文件头的 USE 定位。否则 DROP 指向原库、CREATE 建到当前库。
                    writeln!(out, "DROP TABLE IF EXISTS {};", d.quote(table))?;
                    writeln!(out, "{};\n", ddl.trim_end_matches(';'))?;
                }
                Ok(_) => return Err(AppError::msg(format!("{table}: 无可用 DDL"))),
                Err(e) => return Err(AppError::msg(format!("{table}: 读取 DDL 失败（{e}）"))),
            }
        }

        // 数据
        if opts.include_data {
            let rows =
                dump_table_data(&conn, db, table, opts.batch_size, &cancel, &mut out, sink).await?;
            total_rows += rows;
            sink.log(&format!("{table}: {rows} 行"));
        }
    }

    // 文件尾
    match kind {
        DbKind::Mysql | DbKind::Mariadb => writeln!(out, "\nSET FOREIGN_KEY_CHECKS=1;")?,
        DbKind::Sqlite => writeln!(out, "\nPRAGMA foreign_keys=ON;")?,
        DbKind::SqlServer => writeln!(out, "\nSET NOCOUNT OFF;")?,
        DbKind::Redis => {}
        DbKind::Mongo => {}
        DbKind::Oracle => {}
        DbKind::Snowflake => {}
        DbKind::Dm => {}
        DbKind::Postgres | DbKind::Gauss => {}
    }
    let mut writer = match out {
        Out::Plain(w) => w,
        Out::Gzip(gz) => gz.finish()?,
    };
    writer.flush()?;
    writer.get_ref().sync_all()?;
    let bytes = writer.get_ref().metadata()?.len();
    drop(writer);
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::msg("备份已取消"));
    }
    tmp.persist(p)
        .map_err(|e| AppError::msg(format!("发布备份失败：{e}")))?;
    sink.finished(total_rows, bytes, path);
    Ok((total_rows, bytes))
}

async fn dump_table_data(
    conn: &Arc<dyn Connection>,
    db: &str,
    table: &str,
    batch_size: usize,
    cancel: &Arc<AtomicBool>,
    out: &mut Out,
    sink: &mut dyn BackupSink,
) -> Result<u64> {
    let d = conn.dialect();
    let sql = format!("SELECT * FROM {}", d.qualify(db, table));

    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<Vec<CellValue>>>();
    let columns = Arc::new(Mutex::new(Vec::<ColumnMeta>::new()));
    let page_sink = PageForward {
        tx,
        columns: columns.clone(),
    };
    let qid = uuid::Uuid::new_v4().to_string();
    let exec_qid = qid.clone();
    let src = conn.clone();
    let exec = tokio::spawn(async move {
        let mut s = page_sink;
        src.execute(&exec_qid, &sql, None, 1000, u64::MAX, &mut s)
            .await
    });

    let mut total = 0u64;
    let mut batch: Vec<Vec<CellValue>> = Vec::with_capacity(batch_size);
    let mut col_names: Option<Vec<String>> = None;

    while let Some(page) = rx.recv().await {
        if cancel.load(Ordering::Relaxed) {
            let _ = conn.cancel(&qid).await;
            break;
        }
        if col_names.is_none() {
            let cols = columns.lock().unwrap().clone();
            if cols.is_empty() {
                continue;
            }
            col_names = Some(cols.iter().map(|c| c.name.clone()).collect());
        }
        let names = col_names.as_ref().unwrap();

        for row in page {
            batch.push(row);
            if batch.len() >= batch_size {
                if let Err(e) = write_inserts(out, d, db, table, names, &batch) {
                    let _ = conn.cancel(&qid).await;
                    exec.abort();
                    return Err(e);
                }
                total += batch.len() as u64;
                batch.clear();
                sink.progress(table, total, 0);
            }
        }
    }
    if !batch.is_empty() {
        if let Err(e) = write_inserts(out, d, db, table, names_of(&col_names), &batch) {
            let _ = conn.cancel(&qid).await;
            exec.abort();
            return Err(e);
        }
        total += batch.len() as u64;
        batch.clear();
    }

    match exec.await {
        Ok(Ok(_)) => {}
        Ok(Err(e)) => return Err(e),
        Err(e) => return Err(AppError::msg(format!("读取数据任务异常：{e}"))),
    }
    Ok(total)
}

fn names_of(v: &Option<Vec<String>>) -> &[String] {
    v.as_deref().unwrap_or(&[])
}

fn write_inserts(
    out: &mut Out,
    d: &dyn crate::driver::dialect::Dialect,
    db: &str,
    table: &str,
    cols: &[String],
    rows: &[Vec<CellValue>],
) -> Result<()> {
    if rows.is_empty() || cols.is_empty() {
        return Ok(());
    }
    let names = cols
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
    writeln!(
        out,
        "INSERT INTO {} ({names}) VALUES\n  {values};",
        d.qualify(db, table)
    )?;
    Ok(())
}

// ---------------------------------------------------------------- 还原

pub async fn restore(
    conn: Arc<dyn Connection>,
    path: &str,
    opts: &RestoreOptions,
    cancel: Arc<AtomicBool>,
    sink: &mut dyn BackupSink,
) -> Result<u64> {
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::msg("还原已取消，未执行任何语句"));
    }
    let p = Path::new(path);
    let mut raw = Vec::new();
    File::open(p)
        .map_err(|e| AppError::msg(format!("打开备份文件失败：{e}")))?
        .read_to_end(&mut raw)
        .map_err(|e| AppError::msg(format!("读取备份文件失败：{e}")))?;

    // gzip 魔数
    let script = if raw.len() > 2 && raw[0] == 0x1f && raw[1] == 0x8b {
        let mut s = String::new();
        GzDecoder::new(&raw[..])
            .read_to_string(&mut s)
            .map_err(|e| AppError::msg(format!("解压失败：{e}")))?;
        s
    } else {
        String::from_utf8(raw).map_err(|_| AppError::msg("备份文件不是有效的 UTF-8，已停止还原"))?
    };

    let statements = conn
        .dialect()
        .split_statements(script.trim_start_matches('\u{feff}'));
    sink.log(&format!("共 {} 条语句", statements.len()));

    // 过滤掉空语句，但保留原始序号用于报错定位
    let mut indexed: Vec<(usize, String)> = Vec::new();
    for (i, stmt) in statements.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::msg("还原已取消，未执行任何语句"));
        }
        if crate::driver::sql_split::has_sql(stmt) {
            indexed.push((i, stmt.trim().to_string()));
        }
    }

    // 必须整批交给 exec_script：脚本里的 `USE db` 只对同一个物理连接有效，
    // 逐条 exec 每次从池里拿新连接，USE 等于没执行（CREATE TABLE 报 1046）。
    let stmts: Vec<String> = indexed.iter().map(|(_, s)| s.clone()).collect();
    let results = conn
        .run_script(&stmts, opts.continue_on_error, &cancel)
        .await;
    let attempted = results.len();
    let mut failed = 0usize;

    let mut done = 0u64;
    for ((i, stmt), r) in indexed.iter().zip(results) {
        match r.result {
            Ok(_) => {
                done += 1;
                if done.is_multiple_of(100) {
                    sink.progress("", done, 0);
                }
            }
            Err(e) => {
                failed += 1;
                let msg = format!(
                    "第 {} 条语句失败（此前成功 {done} 条）：{e}\n{}",
                    i + 1,
                    truncate(stmt, 200)
                );
                if opts.continue_on_error {
                    sink.log(&format!("⚠ {msg}"));
                } else {
                    sink.failed(&msg);
                    return Err(AppError::msg(msg));
                }
            }
        }
    }

    if attempted < stmts.len() || failed > 0 || cancel.load(Ordering::Relaxed) {
        let reason = if cancel.load(Ordering::Relaxed) {
            "已取消"
        } else {
            "未完整成功"
        };
        let msg = format!(
            "还原{reason}：成功 {done} 条，失败 {failed} 条，未执行 {} 条",
            stmts.len() - attempted
        );
        sink.failed(&msg);
        return Err(AppError::msg(msg));
    }
    sink.finished(done, 0, path);
    Ok(done)
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver::dialect::{Dialect, MYSQL_DIALECT};

    #[test]
    fn insert_block_format() {
        {
            let mut out = Out::Plain(BufWriter::new(
                std::fs::File::create(std::env::temp_dir().join("dbstudio_bi.sql")).unwrap(),
            ));
            write_inserts(
                &mut out,
                &MYSQL_DIALECT,
                "db",
                "t",
                &["id".into(), "name".into()],
                &[
                    vec![CellValue::Int(1), CellValue::Text("a".into())],
                    vec![CellValue::Int(2), CellValue::Null],
                ],
            )
            .unwrap();
            out.flush().unwrap();
        }
        let content =
            std::fs::read_to_string(std::env::temp_dir().join("dbstudio_bi.sql")).unwrap();
        assert!(content.starts_with("INSERT INTO `db`.`t` (`id`, `name`) VALUES"));
        assert!(content.contains("(1, 'a')"));
        assert!(content.contains("(2, NULL)"));
        let _ = std::fs::remove_file(std::env::temp_dir().join("dbstudio_bi.sql"));
    }

    #[test]
    fn blob_literal_uses_full_bytes() {
        let v = CellValue::Bytes {
            len: 4,
            preview: "AAAA".into(),
            raw: vec![0xde, 0xad, 0xbe, 0xef],
        };
        assert_eq!(MYSQL_DIALECT.literal(&v), "X'DEADBEEF'");
    }

    #[test]
    fn truncate_helper() {
        assert_eq!(truncate("abc", 10), "abc");
        assert!(truncate("abcdefghij", 3).ends_with('…'));
    }
}
