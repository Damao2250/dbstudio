//! 达梦 DM8 驱动：基于纯 Rust `tokio-dameng`（DM8 二进制协议）。
//!
//! 连接字段：`host` / `port`（默认 5236）、`username` / `password`；
//! `database` 作为登录后的默认模式（schema）。

use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use tokio::sync::Mutex;
use tokio_dameng::{Client, ResultSet};

use super::dialect::{DM_DIALECT, Dialect};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, DbKind, Driver, ExecSummary, ForeignKeyInfo,
    IndexInfo, PageSink, TableInfo, TxOutcome, TxStep,
};
use crate::error::{AppError, Result};

pub struct DmDriver;

#[async_trait]
impl Driver for DmDriver {
    fn kind(&self) -> DbKind {
        DbKind::Dm
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let conn = DmConnection::open(cfg).await?;
        let v = conn.version.clone();
        let _ = conn.client.lock().await.close().await;
        Ok(v)
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn super::Connection>> {
        Ok(Arc::new(DmConnection::open(cfg).await?))
    }
}

pub struct DmConnection {
    client: Arc<Mutex<Client>>,
    version: String,
    /// 查询 / 事务超时（连接超时是另一个值）
    query_timeout: Duration,
}

impl DmConnection {
    async fn open(cfg: &ConnConfig) -> Result<Self> {
        crate::init_crypto_provider();
        let mut client = Client::new(&cfg.host, if cfg.port == 0 { 5236 } else { cfg.port });
        let connect_timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
        let res = tokio::time::timeout(connect_timeout, async {
            if cfg.ssl {
                client.connect_ssl(&cfg.username, &cfg.password).await
            } else {
                client.connect(&cfg.username, &cfg.password).await
            }
        })
        .await;
        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                return Err(AppError::msg(format!("达梦连接失败：{e}")));
            }
            Err(_) => {
                return Err(AppError::msg("达梦连接超时"));
            }
        }
        if let Some(db) = cfg.database.as_deref().filter(|s| !s.trim().is_empty()) {
            let sql = format!("SET SCHEMA \"{}\"", db.replace('"', "\"\""));
            let _ = tokio::time::timeout(connect_timeout, client.execute(&sql)).await;
        }
        let version = match tokio::time::timeout(
            connect_timeout,
            client.query("SELECT BANNER FROM V$VERSION"),
        )
        .await
        {
            Ok(Ok(rs)) => rs
                .rows
                .first()
                .and_then(|r| r.get_string(0).ok())
                .map(|v| format!("达梦 {v}"))
                .unwrap_or_else(|| "达梦 DM8".into()),
            _ => "达梦 DM8".into(),
        };
        Ok(Self {
            client: Arc::new(Mutex::new(client)),
            version,
            // 连接 10 秒超时，但一条分析查询跑几分钟很正常。
            query_timeout: Duration::from_secs(300),
        })
    }

    async fn run(&self, sql: &str) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
        let mut client = self.client.lock().await;
        let rs = tokio::time::timeout(self.query_timeout, client.query(sql))
            .await
            .map_err(|_| AppError::msg("达梦查询超时"))?
            .map_err(|e| AppError::msg(format!("达梦查询失败：{e}")))?;
        Ok(rs_to_rows(&rs))
    }
}

fn rs_to_rows(rs: &ResultSet) -> (Vec<ColumnMeta>, Vec<Vec<CellValue>>) {
    let cols = rs
        .columns
        .iter()
        .map(|c| ColumnMeta {
            name: c.name.clone(),
            type_name: c.type_name.clone(),
            nullable: c.nullable,
        })
        .collect::<Vec<_>>();
    let mut rows = Vec::new();
    for row in &rs.rows {
        let mut out = Vec::with_capacity(rs.columns.len());
        for (i, col) in rs.columns.iter().enumerate() {
            out.push(cell(row, i, &col.type_name));
        }
        rows.push(out);
    }
    (cols, rows)
}

fn cell(row: &tokio_dameng::Row, idx: usize, type_name: &str) -> CellValue {
    let Some(raw) = row.values.get(idx).and_then(|v| v.as_ref()) else {
        return CellValue::Null;
    };
    let ty = type_name.to_uppercase();
    if ty.contains("BLOB") || ty.contains("BINARY") || ty.contains("IMAGE") {
        return CellValue::Bytes {
            len: raw.len(),
            preview: base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                &raw[..raw.len().min(48)],
            ),
            raw: raw.clone(),
        };
    }
    if ty.contains("INT")
        && let Ok(v) = row.get_i64(idx)
    {
        return CellValue::Int(v);
    }
    if (ty.contains("FLOAT") || ty.contains("DOUBLE") || ty.contains("REAL"))
        && let Ok(v) = row.get_f64(idx)
    {
        return CellValue::Float(v);
    }
    if ty.contains("DATE")
        && let Ok(v) = row.get_date(idx)
    {
        return CellValue::Date(v);
    }
    if ty.contains("TIME")
        && let Ok(v) = row.get_timestamp(idx)
    {
        return CellValue::Time(v);
    }
    match row.get_string(idx) {
        Ok(v) => CellValue::Text(v),
        Err(_) => CellValue::Text(String::from_utf8_lossy(raw).into_owned()),
    }
}

fn is_query(sql: &str) -> bool {
    let s = sql.trim_start().to_uppercase();
    s.starts_with("SELECT")
        || s.starts_with("WITH")
        || s.starts_with("SHOW")
        || s.starts_with("DESCRIBE")
        || s.starts_with("DESC ")
        || s.starts_with("EXPLAIN")
}

fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn kind_of(object_type: &str) -> &'static str {
    match object_type {
        "VIEW" => "view",
        "FUNCTION" => "function",
        "PROCEDURE" => "procedure",
        "TRIGGER" => "trigger",
        "SEQUENCE" => "sequence",
        "PACKAGE" => "package",
        "TYPE" => "type",
        "TABLESPACE" => "tablespace",
        _ => "table",
    }
}

#[async_trait]
impl super::Connection for DmConnection {
    fn kind(&self) -> DbKind {
        DbKind::Dm
    }

    fn dialect(&self) -> &'static dyn Dialect {
        &DM_DIALECT
    }

    fn server_version(&self) -> String {
        self.version.clone()
    }

    async fn execute(
        &self,
        query_id: &str,
        sql: &str,
        database: Option<&str>,
        page_size: usize,
        max_rows: u64,
        sink: &mut dyn PageSink,
    ) -> Result<ExecSummary> {
        let started = Instant::now();
        let stmts = self.dialect().split_statements(sql);
        if stmts.is_empty() {
            return Err(AppError::msg("没有可执行的 SQL"));
        }
        let mut total = ExecSummary::default();
        // 单连接，开头切一次 schema
        if let Some(db) = database.filter(|d| !d.is_empty()) {
            let _ = self
                .run(&format!(
                    "ALTER SESSION SET CURRENT_SCHEMA = {}",
                    self.dialect().quote(db)
                ))
                .await;
        }
        for (idx, stmt) in stmts.iter().enumerate() {
            if is_query(stmt) {
                let (cols, mut rows) = self.run(stmt).await?;
                let truncated = rows.len() as u64 > max_rows;
                rows.truncate(max_rows as usize);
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
                    truncated,
                    ..ExecSummary::default()
                };
                total.rows += rows_len;
                total.truncated |= truncated;
                sink.finished(idx, &summary);
            } else {
                let affected = self.exec(stmt).await?;
                sink.started(query_id, idx, stmt, &[]);
                let summary = ExecSummary {
                    affected,
                    ..Default::default()
                };
                total.affected += affected;
                sink.finished(idx, &summary);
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
        let (cols, mut rows) = self.run(sql).await?;
        rows.truncate(max_rows as usize);
        Ok((cols, rows))
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        let mut client = self.client.lock().await;
        tokio::time::timeout(self.query_timeout, client.execute(sql))
            .await
            .map_err(|_| AppError::msg("达梦执行超时"))?
            .map_err(|e| AppError::msg(format!("达梦执行失败：{e}")))
    }

    async fn run_in_transaction(&self, stmts: &[String], rollback: bool) -> Result<TxOutcome> {
        let mut client = self.client.lock().await;
        tokio::time::timeout(self.query_timeout, client.begin())
            .await
            .map_err(|_| AppError::msg("达梦开启事务超时"))?
            .map_err(|e| AppError::msg(format!("达梦开启事务失败：{e}")))?;
        let mut steps = Vec::with_capacity(stmts.len());
        let mut failed = false;
        for sql in stmts {
            let started = Instant::now();
            let res = if is_query(sql) {
                client.query(sql).await.map(|rs| {
                    let (cols, rows) = rs_to_rows(&rs);
                    (cols, rows, 0)
                })
            } else {
                client
                    .execute(sql)
                    .await
                    .map(|n| (Vec::new(), Vec::new(), n))
            };
            match res {
                Ok((cols, rows, affected)) => steps.push(TxStep {
                    ok: true,
                    error: String::new(),
                    columns: cols.into_iter().map(|c| c.name).collect(),
                    rows,
                    affected,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                }),
                Err(e) => {
                    failed = true;
                    steps.push(TxStep {
                        ok: false,
                        error: e.to_string(),
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected: 0,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                    });
                    break;
                }
            }
        }
        let mut commit_error = String::new();
        let mut rolled_back = false;
        if rollback || failed {
            if let Err(e) = tokio::time::timeout(self.query_timeout, client.rollback())
                .await
                .unwrap_or_else(|_| Err(tokio_dameng::Error::ConnectionFailed("回滚超时".into())))
            {
                commit_error = format!("回滚失败：{e}");
            } else {
                rolled_back = true;
            }
        } else if let Err(e) = tokio::time::timeout(self.query_timeout, client.commit())
            .await
            .unwrap_or_else(|_| Err(tokio_dameng::Error::ConnectionFailed("提交超时".into())))
        {
            commit_error = format!("提交失败：{e}");
        }
        Ok(TxOutcome {
            steps,
            in_transaction: true,
            rolled_back,
            commit_error,
        })
    }

    async fn cancel(&self, _query_id: &str) -> Result<()> {
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        let (_, rows) = self
            .run("SELECT username FROM all_users ORDER BY username")
            .await
            .unwrap_or_default();
        Ok(rows
            .into_iter()
            .filter_map(|r| r.first().and_then(|v| v.as_text()))
            .collect())
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let sql = format!(
            "SELECT object_name, object_type FROM all_objects \
             WHERE owner = {} AND object_type IN \
             ('TABLE','VIEW','FUNCTION','PROCEDURE','TRIGGER','SEQUENCE','PACKAGE','TYPE') \
             UNION ALL SELECT tablespace_name, 'TABLESPACE' FROM user_tablespaces \
             ORDER BY 1",
            lit(db)
        );
        let (_, rows) = self.run(&sql).await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                let name = r.first()?.as_text()?;
                let ty = r.get(1)?.as_text()?;
                Some(TableInfo {
                    name,
                    kind: kind_of(&ty).to_string(),
                    rows: None,
                    comment: None,
                    engine: None,
                })
            })
            .collect())
    }

    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let sql = format!(
            "SELECT column_name, data_type, data_length, data_precision, data_scale, \
             nullable, data_default FROM all_tab_columns \
             WHERE owner = {} AND table_name = {} ORDER BY column_id",
            lit(db),
            lit(table)
        );
        let (_, rows) = self.run(&sql).await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                let name = r.first()?.as_text()?;
                let ty = r.get(1)?.as_text()?;
                let len = r.get(2).and_then(|v| v.as_text()).unwrap_or_default();
                let prec = r.get(3).and_then(|v| v.as_text()).unwrap_or_default();
                let scale = r.get(4).and_then(|v| v.as_text()).unwrap_or_default();
                let type_name = match ty.as_str() {
                    "VARCHAR" | "VARCHAR2" | "CHAR" | "NCHAR" | "VARBINARY" => {
                        if len.is_empty() {
                            ty.clone()
                        } else {
                            format!("{ty}({len})")
                        }
                    }
                    "DECIMAL" | "NUMERIC" | "NUMBER" => {
                        if prec.is_empty() {
                            ty.clone()
                        } else if scale.is_empty() || scale == "0" {
                            format!("{ty}({prec})")
                        } else {
                            format!("{ty}({prec},{scale})")
                        }
                    }
                    _ => ty.clone(),
                };
                Some(ColumnInfo {
                    name,
                    type_name,
                    nullable: r.get(5).and_then(|v| v.as_text()).as_deref() == Some("Y"),
                    key: String::new(),
                    default: r.get(6).and_then(|v| v.as_text()),
                    extra: String::new(),
                    comment: None,
                })
            })
            .collect())
    }

    async fn list_indexes(&self, db: &str, table: &str) -> Result<Vec<IndexInfo>> {
        let sql = format!(
            "SELECT i.index_name, i.uniqueness, c.column_name \
             FROM all_indexes i JOIN all_ind_columns c \
             ON i.owner = c.index_owner AND i.index_name = c.index_name \
             WHERE i.table_owner = {} AND i.table_name = {} \
             ORDER BY i.index_name, c.column_position",
            lit(db),
            lit(table)
        );
        let (_, rows) = self.run(&sql).await?;
        let pks = self.primary_key(db, table).await.unwrap_or_default();
        let mut out: Vec<IndexInfo> = Vec::new();
        for r in rows {
            let Some(name) = r.first().and_then(|v| v.as_text()) else {
                continue;
            };
            let unique = r.get(1).and_then(|v| v.as_text()).as_deref() == Some("UNIQUE");
            let col = r.get(2).and_then(|v| v.as_text()).unwrap_or_default();
            if let Some(ix) = out.iter_mut().find(|i| i.name == name) {
                ix.columns.push(col);
            } else {
                out.push(IndexInfo {
                    name,
                    columns: vec![col],
                    unique,
                    primary: false,
                });
            }
        }
        for ix in &mut out {
            ix.primary = ix.columns == pks;
        }
        Ok(out)
    }

    async fn list_foreign_keys(&self, db: &str) -> Result<Vec<ForeignKeyInfo>> {
        let sql = format!(
            "SELECT ac.constraint_name, ac.table_name, cc.column_name, \
             rc.table_name, rcc.column_name \
             FROM all_constraints ac \
             JOIN all_cons_columns cc ON ac.owner = cc.owner AND ac.constraint_name = cc.constraint_name \
             JOIN all_constraints rc ON ac.r_owner = rc.owner AND ac.r_constraint_name = rc.constraint_name \
             JOIN all_cons_columns rcc ON rc.owner = rcc.owner AND rc.constraint_name = rcc.constraint_name \
             AND cc.position = rcc.position \
             WHERE ac.owner = {} AND ac.constraint_type = 'R'",
            lit(db)
        );
        let (_, rows) = self.run(&sql).await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                Some(ForeignKeyInfo {
                    name: r.first()?.as_text()?,
                    table: r.get(1)?.as_text()?,
                    column: r.get(2)?.as_text()?,
                    ref_table: r.get(3)?.as_text()?,
                    ref_column: r.get(4)?.as_text()?,
                })
            })
            .collect())
    }

    async fn table_ddl(&self, db: &str, table: &str) -> Result<String> {
        let sql = format!(
            "SELECT DBMS_METADATA.GET_DDL('TABLE', {}, {}) FROM dual",
            lit(table),
            lit(db)
        );
        let (_, rows) = self.run(&sql).await.unwrap_or_default();
        Ok(rows
            .first()
            .and_then(|r| r.first())
            .and_then(|v| v.as_text())
            .unwrap_or_default())
    }

    async fn object_ddl(&self, db: &str, name: &str, kind: &str) -> Result<String> {
        let ty = match kind {
            "view" => "VIEW",
            "function" => "FUNCTION",
            "procedure" => "PROCEDURE",
            "trigger" => "TRIGGER",
            "sequence" => "SEQUENCE",
            "package" => "PACKAGE",
            "type" => "TYPE",
            "tablespace" => "TABLESPACE",
            _ => "TABLE",
        };
        let sql = if kind == "tablespace" {
            format!(
                "SELECT DBMS_METADATA.GET_DDL('{ty}', {}) FROM dual",
                lit(name)
            )
        } else {
            format!(
                "SELECT DBMS_METADATA.GET_DDL('{ty}', {}, {}) FROM dual",
                lit(name),
                lit(db)
            )
        };
        let (_, rows) = self.run(&sql).await.unwrap_or_default();
        Ok(rows
            .first()
            .and_then(|r| r.first())
            .and_then(|v| v.as_text())
            .unwrap_or_default())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let (_, rows) = self
            .run("SELECT name, value FROM v$parameter WHERE name IN ('INSTANCE_NAME','STATUS')")
            .await
            .unwrap_or_default();
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                Some((
                    r.first()?.as_text()?,
                    r.get(1).and_then(|v| v.as_text()).unwrap_or_default(),
                ))
            })
            .collect())
    }

    async fn server_variables(&self) -> Result<Vec<(String, String)>> {
        let (_, rows) = self
            .run("SELECT name, value FROM v$parameter ORDER BY name")
            .await
            .unwrap_or_default();
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                Some((
                    r.first()?.as_text()?,
                    r.get(1).and_then(|v| v.as_text()).unwrap_or_default(),
                ))
            })
            .collect())
    }

    async fn drop_object(&self, db: &str, name: &str, kind: &str) -> Result<()> {
        let kw = match kind {
            "view" => "VIEW",
            "function" => "FUNCTION",
            "procedure" => "PROCEDURE",
            "trigger" => "TRIGGER",
            "sequence" => "SEQUENCE",
            "package" => "PACKAGE",
            "type" => "TYPE",
            "tablespace" => "TABLESPACE",
            _ => "TABLE",
        };
        let target = if kind == "tablespace" {
            self.dialect().quote(name)
        } else {
            self.dialect().qualify(db, name)
        };
        self.exec(&format!("DROP {kw} {target}")).await?;
        Ok(())
    }

    async fn primary_key(&self, db: &str, table: &str) -> Result<Vec<String>> {
        let sql = format!(
            "SELECT cc.column_name FROM all_constraints ac \
             JOIN all_cons_columns cc ON ac.owner = cc.owner AND ac.constraint_name = cc.constraint_name \
             WHERE ac.constraint_type = 'P' AND ac.owner = {} AND ac.table_name = {} \
             ORDER BY cc.position",
            lit(db),
            lit(table)
        );
        let (_, rows) = self.run(&sql).await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.first().and_then(|v| v.as_text()))
            .collect())
    }

    async fn close(&self) {
        let mut client = self.client.lock().await;
        let _ = client.close().await;
    }
}
