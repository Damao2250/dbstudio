//! SQLite 驱动（rusqlite，同步 API 通过 spawn_blocking 桥接）。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use rusqlite::Connection as SqliteConn;
use rusqlite::types::ValueRef;

use super::dialect::{Dialect, SQLITE_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, Connection, DbKind, Driver, ExecSummary,
    ForeignKeyInfo, IndexInfo, PageSink, TableInfo,
};
use crate::error::{AppError, Result};

/// 单条语句的执行结果：列元数据 + 行数据 + 影响行数 + 是否还有更多行。
type StatementOutcome = (Vec<ColumnMeta>, Vec<Vec<CellValue>>, u64, bool);

pub struct SqliteDriver;

/// 单条查询 / 语句的执行上限。连接超时是另一个值。
const QUERY_TIMEOUT: Duration = Duration::from_secs(300);

fn open(cfg: &ConnConfig) -> Result<SqliteConn> {
    let path = cfg
        .file
        .clone()
        .filter(|p| !p.is_empty())
        .ok_or_else(|| AppError::msg("SQLite 需要文件路径"))?;
    let conn = SqliteConn::open(&path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    Ok(conn)
}

#[async_trait]
impl Driver for SqliteDriver {
    fn kind(&self) -> DbKind {
        DbKind::Sqlite
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let conn = open(cfg)?;
        let v: String = conn.query_row("SELECT sqlite_version()", [], |r| r.get(0))?;
        Ok(format!("SQLite {v}"))
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn Connection>> {
        let conn = open(cfg)?;
        let version: String = conn.query_row("SELECT sqlite_version()", [], |r| r.get(0))?;
        let interrupt = conn.get_interrupt_handle();
        Ok(Arc::new(SqliteConnection {
            conn: Arc::new(Mutex::new(conn)),
            interrupt,
            version: format!("SQLite {version}"),
            query_timeout: QUERY_TIMEOUT,
        }))
    }
}

pub struct SqliteConnection {
    conn: Arc<Mutex<SqliteConn>>,
    /// 可在另一个线程中断当前查询。
    interrupt: rusqlite::InterruptHandle,
    version: String,
    query_timeout: Duration,
}

impl SqliteConnection {
    async fn blocking<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&SqliteConn) -> Result<T> + Send + 'static,
    {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let guard = conn.lock().unwrap();
            f(&guard)
        })
        .await
        .map_err(|e| AppError::msg(format!("任务失败: {e}")))?
    }

    async fn blocking_timeout<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&SqliteConn) -> Result<T> + Send + 'static,
    {
        match tokio::time::timeout(self.query_timeout, self.blocking(f)).await {
            Ok(r) => r,
            Err(_) => {
                // 超时后中断正在执行的 SQLite 语句，避免后台线程继续占用连接。
                self.interrupt.interrupt();
                Err(AppError::msg("SQLite 查询超时（5 分钟）"))
            }
        }
    }
}

#[async_trait]
impl Connection for SqliteConnection {
    fn kind(&self) -> DbKind {
        DbKind::Sqlite
    }

    fn dialect(&self) -> &'static dyn Dialect {
        &SQLITE_DIALECT
    }

    fn server_version(&self) -> String {
        self.version.clone()
    }

    async fn execute(
        &self,
        query_id: &str,
        sql: &str,
        // SQLite 一个文件就是一个库，没有"当前库"概念
        _database: Option<&str>,
        page_size: usize,
        max_rows: u64,
        sink: &mut dyn PageSink,
    ) -> Result<ExecSummary> {
        let started = Instant::now();
        let stmts = super::sql_split::split(sql);
        if stmts.is_empty() {
            return Err(AppError::msg("没有可执行的 SQL"));
        }
        let mut total = ExecSummary::default();

        for (idx, stmt) in stmts.iter().enumerate() {
            let stmt_owned = stmt.clone();
            let res = self
                .blocking_timeout(move |conn| run_statement(conn, &stmt_owned, max_rows))
                .await;

            match res {
                Ok((cols, rows, affected, truncated)) => {
                    let rows_len = rows.len() as u64;
                    sink.started(query_id, idx, stmt, &cols);
                    let mut buf = Vec::with_capacity(page_size.max(1));
                    for r in rows {
                        buf.push(r);
                        if buf.len() >= page_size {
                            sink.page(idx, std::mem::take(&mut buf));
                        }
                    }
                    if !buf.is_empty() {
                        sink.page(idx, buf);
                    }
                    let summary = ExecSummary {
                        rows: rows_len,
                        affected,
                        last_insert_id: 0,
                        elapsed_ms: 0,
                        truncated,
                    };
                    total.rows += rows_len;
                    total.affected += affected;
                    total.truncated |= truncated;
                    sink.finished(idx, &summary);
                }
                Err(e) => {
                    sink.failed(&e.to_string());
                    return Err(e);
                }
            }
        }
        total.elapsed_ms = started.elapsed().as_millis() as u64;
        Ok(total)
    }

    async fn query_rows(
        &self,
        sql: &str,
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
        let sql = sql.to_string();
        self.blocking_timeout(move |conn| {
            let (cols, rows, _, _) = run_statement(conn, &sql, max_rows)?;
            Ok((cols, rows))
        })
        .await
    }

    async fn write_atomic(&self, mut batch: super::atomic::WriteBatch) -> Result<u64> {
        use super::atomic::{checked, commit_error, rolled_back};
        // 整个事务持有连接锁，不能在后台仍可提交时提前报告超时。
        self.blocking(move |conn| {
            let tx = conn.unchecked_transaction()?;
            let result = (|| -> Result<u64> {
                let mut total = 0;
                while let Some((expected, sql)) = batch.next_write()? {
                    total += checked(expected, tx.execute(&sql, [])? as u64)?;
                }
                batch.check_count(total)?;
                Ok(total)
            })();
            match result {
                Ok(n) => tx.commit().map(|_| n).map_err(commit_error),
                Err(error) => Err(rolled_back(error, tx.rollback())),
            }
        })
        .await
    }

    async fn exec_row(&self, sql: &str) -> Result<u64> {
        let sql = sql.to_owned();
        self.blocking_timeout(move |conn| Ok(conn.execute(&sql, [])? as u64))
            .await
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        let sql = sql.to_string();
        self.blocking_timeout(move |conn| {
            let n = conn
                .execute_batch(&sql)
                .map(|_| 0u64)
                .or_else(|_| conn.execute(&sql, []).map(|n| n as u64))?;
            Ok(n)
        })
        .await
    }

    /// 在同一个 SQLite 连接上跑一串语句，最后统一提交或回滚。
    ///
    /// SQLite 是单文件嵌入式库，`blocking` 每次拿的是同一个 `Arc<Mutex<Connection>>`，
    /// 所以事务天然有效。
    async fn run_in_transaction(
        &self,
        stmts: &[String],
        rollback: bool,
    ) -> Result<crate::driver::TxOutcome> {
        let stmts = stmts.to_vec();
        self.blocking_timeout(move |conn| {
            let in_transaction = conn.execute_batch("BEGIN").is_ok();
            if !in_transaction {
                return Ok(crate::driver::TxOutcome {
                    steps: Vec::new(),
                    in_transaction: false,
                    rolled_back: false,
                    commit_error: "无法开启事务，已取消执行（避免未受保护地修改数据）".into(),
                });
            }
            let mut steps = Vec::with_capacity(stmts.len());
            for sql in &stmts {
                let started = std::time::Instant::now();
                match run_statement(conn, sql, 1000) {
                    Ok((cols, rows, _, _)) => steps.push(crate::driver::TxStep {
                        ok: true,
                        error: String::new(),
                        columns: cols.into_iter().map(|c| c.name).collect(),
                        rows,
                        affected: 0,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                    }),
                    Err(e) => steps.push(crate::driver::TxStep {
                        ok: false,
                        error: e.to_string(),
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected: 0,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                    }),
                }
                if steps.last().is_some_and(|step| !step.ok) {
                    break;
                }
            }
            let rollback = rollback || steps.iter().any(|step| !step.ok);
            let mut rolled_back = false;
            let mut commit_error = String::new();
            if in_transaction {
                let stmt = if rollback { "ROLLBACK" } else { "COMMIT" };
                match conn.execute_batch(stmt) {
                    Ok(()) => rolled_back = rollback,
                    Err(e) => {
                        commit_error = format!("{stmt} 失败：{e}");
                        if !rollback && !conn.is_autocommit() {
                            match conn.execute_batch("ROLLBACK") {
                                Ok(()) => rolled_back = true,
                                Err(e) => commit_error.push_str(&format!("；回滚失败：{e}")),
                            }
                        }
                    }
                }
            }
            Ok(crate::driver::TxOutcome {
                steps,
                in_transaction,
                rolled_back,
                commit_error,
            })
        })
        .await
    }

    async fn cancel(&self, _query_id: &str) -> Result<()> {
        self.interrupt.interrupt();
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        self.blocking(|conn| {
            let mut stmt = conn.prepare("PRAGMA database_list")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .await
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let db = db.to_string();
        self.blocking(move |conn| {
            let schema = if db.is_empty() {
                "main".to_string()
            } else {
                format!("\"{db}\"")
            };
            let sql = format!(
                "SELECT name, type FROM {schema}.sqlite_master                  WHERE type IN ('table','view','trigger','index')                    AND name NOT LIKE 'sqlite_%' ORDER BY type, name"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map([], |r| {
                let ty: String = r.get(1)?;
                let kind = match ty.as_str() {
                    "view" => "view",
                    "trigger" => "trigger",
                    "index" => "index",
                    _ => "table",
                };
                Ok(TableInfo {
                    name: r.get(0)?,
                    kind: kind.into(),
                    rows: None,
                    comment: None,
                    // SQLite 没有可替换的存储引擎，统一标 sqlite
                    engine: if kind == "table" { Some("sqlite".into()) } else { None },
                })
            })?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .await
    }

    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let db = db.to_string();
        let table = table.to_string();
        self.blocking(move |conn| {
            let sql = format!(
                "PRAGMA {}.table_info(\"{}\")",
                db_or_main(&db),
                table.replace('"', "\"\"")
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map([], |r| {
                let pk: i64 = r.get(5)?;
                let notnull: i64 = r.get(3)?;
                Ok(ColumnInfo {
                    name: r.get(1)?,
                    type_name: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    nullable: notnull == 0,
                    key: if pk > 0 { "PRI".into() } else { String::new() },
                    default: r.get(4)?,
                    extra: String::new(),
                    comment: None,
                })
            })?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .await
    }

    async fn list_indexes(&self, db: &str, table: &str) -> Result<Vec<IndexInfo>> {
        let db = db.to_string();
        let table = table.to_string();
        self.blocking(move |conn| {
            let sql = format!(
                "PRAGMA {}.index_list(\"{}\")",
                db_or_main(&db),
                table.replace('"', "\"\"")
            );
            let mut stmt = conn.prepare(&sql)?;
            let list = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;

            let mut out = Vec::new();
            for (name, unique, origin) in list {
                let isql = format!(
                    "PRAGMA {}.index_info(\"{}\")",
                    db_or_main(&db),
                    name.replace('"', "\"\"")
                );
                let mut istmt = conn.prepare(&isql)?;
                let cols = istmt
                    .query_map([], |r| r.get::<_, Option<String>>(2))?
                    .collect::<std::result::Result<Vec<_>, _>>()?
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>();
                out.push(IndexInfo {
                    name,
                    columns: cols,
                    unique: unique != 0,
                    primary: origin == "pk",
                });
            }
            Ok(out)
        })
        .await
    }

    async fn list_foreign_keys(&self, db: &str) -> Result<Vec<ForeignKeyInfo>> {
        let db = db.to_string();
        self.blocking(move |conn| {
            let tsql = format!(
                "SELECT name FROM {}.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                db_or_main(&db)
            );
            let mut stmt = conn.prepare(&tsql)?;
            let tables = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;

            let mut out = Vec::new();
            for t in tables {
                let fsql = format!(
                    "PRAGMA {}.foreign_key_list(\"{}\")",
                    db_or_main(&db),
                    t.replace('"', "\"\"")
                );
                let mut fstmt = conn.prepare(&fsql)?;
                let rows = fstmt.query_map([], |r| {
                    Ok(ForeignKeyInfo {
                        name: format!("fk_{}_{}", t, r.get::<_, i64>(0)?),
                        table: t.clone(),
                        column: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                        ref_table: r.get::<_, String>(2)?,
                        ref_column: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    })
                })?;
                out.extend(rows.collect::<std::result::Result<Vec<_>, _>>()?);
            }
            Ok(out)
        })
        .await
    }

    async fn table_ddl(&self, db: &str, table: &str) -> Result<String> {
        let db = db.to_string();
        let table = table.to_string();
        self.blocking(move |conn| {
            let sql = format!(
                "SELECT sql FROM {}.sqlite_master WHERE name = ?1",
                db_or_main(&db)
            );
            let ddl: Option<String> = conn.query_row(&sql, [&table], |r| r.get(0)).ok().flatten();
            Ok(ddl.unwrap_or_else(|| "-- 无 DDL".into()))
        })
        .await
    }

    async fn object_ddl(&self, db: &str, name: &str, _kind: &str) -> Result<String> {
        let db = db.to_string();
        let name = name.to_string();
        self.blocking(move |conn| {
            let sql = format!(
                "SELECT sql FROM {}.sqlite_master WHERE name = ?1",
                db_or_main(&db)
            );
            let ddl: Option<String> = conn.query_row(&sql, [&name], |r| r.get(0)).ok().flatten();
            Ok(ddl.unwrap_or_else(|| "-- 无 DDL".into()))
        })
        .await
    }

    async fn primary_key(&self, db: &str, table: &str) -> Result<Vec<String>> {
        Ok(self
            .list_columns(db, table)
            .await?
            .into_iter()
            .filter(|c| c.key == "PRI")
            .map(|c| c.name)
            .collect())
    }

    async fn close(&self) {}
}

fn db_or_main(db: &str) -> String {
    if db.is_empty() {
        "main".to_string()
    } else {
        format!("\"{}\"", db.replace('"', "\"\""))
    }
}

fn run_statement(conn: &SqliteConn, sql: &str, max_rows: u64) -> Result<StatementOutcome> {
    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(_) => {
            // 非查询语句
            let n = conn.execute(sql, [])?;
            return Ok((vec![], vec![], n as u64, false));
        }
    };

    let cols: Vec<ColumnMeta> = stmt
        .columns()
        .map(|c| ColumnMeta {
            name: c.name().to_string(),
            type_name: c.decl_type().unwrap_or("").to_string(),
            nullable: true,
        })
        .collect();

    let mut rows_out: Vec<Vec<CellValue>> = Vec::new();
    let mut truncated = false;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if rows_out.len() as u64 >= max_rows {
            truncated = true;
            break;
        }
        let mut vals = Vec::with_capacity(cols.len());
        for i in 0..cols.len() {
            vals.push(match row.get_ref(i)? {
                ValueRef::Null => CellValue::Null,
                ValueRef::Integer(v) => CellValue::Int(v),
                ValueRef::Real(v) => CellValue::Float(v),
                ValueRef::Text(b) => CellValue::Text(String::from_utf8_lossy(b).into_owned()),
                ValueRef::Blob(b) => CellValue::Bytes {
                    len: b.len(),
                    preview: super::dialect::to_hex(&b[..b.len().min(24)]),
                    raw: b.to_vec(),
                },
            });
        }
        rows_out.push(vals);
    }
    Ok((cols, rows_out, 0, truncated))
}
