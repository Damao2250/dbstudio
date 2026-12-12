//! Oracle 驱动：基于纯 Rust 的 `oracle-rs`（TNS 协议，无需 Instant Client）。
//!
//! 覆盖：连接 / 查询 / 事务 / 对象树 / 列 / 索引 / 外键 / DDL / 会话 / 参数。

use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use oracle_rs::{Config, Connection as OraConn, Value};

use super::dialect::{Dialect, ORACLE_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, DbKind, Driver, ExecSummary, ForeignKeyInfo,
    IndexInfo, PageSink, TableInfo, TxOutcome, TxStep,
};
use crate::error::{AppError, Result};

pub struct OracleDriver;

#[async_trait]
impl Driver for OracleDriver {
    fn kind(&self) -> DbKind {
        DbKind::Oracle
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let conn = OracleConnection::open(cfg).await?;
        let v = conn.version.clone();
        let _ = conn.conn.close().await;
        Ok(v)
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn super::Connection>> {
        Ok(Arc::new(OracleConnection::open(cfg).await?))
    }
}

pub struct OracleConnection {
    conn: Arc<OraConn>,
    version: String,
    /// 查询 / 提交 / 回滚的超时（连接超时是另一个值）
    query_timeout: Duration,
    cfg: ConnConfig,
    /// 当前会话 SID / SERIAL#，用于 ALTER SYSTEM CANCEL SQL
    sid: i64,
    serial: i64,
}

impl OracleConnection {
    async fn open(cfg: &ConnConfig) -> Result<Self> {
        crate::init_crypto_provider();
        let service = cfg
            .database
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("ORCL");
        let connect_timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
        let mut config = Config::new(
            cfg.host.clone(),
            if cfg.port == 0 { 1521 } else { cfg.port },
            service,
            cfg.username.clone(),
            cfg.password.clone(),
        )
        .with_statement_cache_size(100)
        .connect_timeout(connect_timeout);
        if cfg.ssl {
            config = config
                .with_tls()
                .map_err(|e| AppError::msg(format!("Oracle TLS 配置失败：{e}")))?;
        }
        let conn = OraConn::connect_with_config(config)
            .await
            .map_err(|e| AppError::msg(format!("Oracle 连接失败：{e}")))?;
        let info = tokio::time::timeout(connect_timeout, conn.server_info())
            .await
            .map_err(|_| AppError::msg("Oracle 读取版本超时"))?;
        let version = if info.version.trim().is_empty() {
            "Oracle".to_string()
        } else {
            format!("Oracle {}", info.version)
        };
        let mut out = Self {
            conn: Arc::new(conn),
            version,
            // 连接 10 秒超时，但一条分析查询跑几分钟很正常。
            query_timeout: Duration::from_secs(300),
            cfg: cfg.clone(),
            sid: 0,
            serial: 0,
        };
        // v$session 可能需要 SELECT_CATALOG_ROLE；没有权限就保持 0，取消时明确报错。
        if let Ok((_, rows)) = out
            .rows(
                "SELECT SYS_CONTEXT('USERENV','SID') AS sid, serial# AS serial                  FROM v$session WHERE sid = SYS_CONTEXT('USERENV','SID')",
                &[],
                1,
            )
            .await
            && let Some(row) = rows.first()
        {
            out.sid = row
                .first()
                .and_then(|c| c.as_text())
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            out.serial = row
                .get(1)
                .and_then(|c| c.as_text())
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
        }
        Ok(out)
    }

    async fn rows(
        &self,
        sql: &str,
        params: &[Value],
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
        let res = tokio::time::timeout(self.query_timeout, self.conn.query(sql, params))
            .await
            .map_err(|_| AppError::msg("Oracle 查询超时"))?
            .map_err(|e| AppError::msg(format!("Oracle 查询失败：{e}")))?;
        let cols = res
            .columns
            .iter()
            .map(|c| ColumnMeta {
                name: c.name.clone(),
                type_name: format!("{:?}", c.oracle_type).to_uppercase(),
                nullable: c.nullable,
            })
            .collect::<Vec<_>>();
        let mut out = Vec::new();
        for row in res.rows.iter() {
            if out.len() as u64 >= max_rows {
                break;
            }
            out.push((0..row.len()).map(|i| cell(row.get(i))).collect());
        }
        Ok((cols, out))
    }

    async fn exec_commit(&self, sql: &str) -> Result<u64> {
        let res = tokio::time::timeout(self.query_timeout, self.conn.execute(sql, &[]))
            .await
            .map_err(|_| AppError::msg("Oracle 执行超时"))?
            .map_err(|e| AppError::msg(format!("Oracle 执行失败：{e}")))?;
        tokio::time::timeout(self.query_timeout, self.conn.commit())
            .await
            .map_err(|_| AppError::msg("Oracle 提交超时"))?
            .map_err(|e| AppError::msg(format!("Oracle 提交失败：{e}")))?;
        Ok(res.rows_affected)
    }
}

fn cell(v: Option<&Value>) -> CellValue {
    match v {
        None | Some(Value::Null) => CellValue::Null,
        Some(Value::Integer(i)) => CellValue::Int(*i),
        Some(Value::Float(f)) => CellValue::Float(*f),
        Some(Value::Boolean(b)) => CellValue::Int(if *b { 1 } else { 0 }),
        Some(Value::Bytes(b)) => CellValue::Bytes {
            len: b.len(),
            preview: base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                &b[..b.len().min(48)],
            ),
            raw: b.clone(),
        },
        Some(other) => CellValue::Text(other.to_string()),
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

fn kind_of(object_type: &str) -> &'static str {
    match object_type {
        "VIEW" | "MATERIALIZED VIEW" => "view",
        "FUNCTION" => "function",
        "PROCEDURE" => "procedure",
        "TRIGGER" => "trigger",
        "SEQUENCE" => "sequence",
        "PACKAGE" => "package",
        "TYPE" => "type",
        "TABLESPACE" => "tablespace",
        "RECYCLEBIN" => "recyclebin",
        _ => "table",
    }
}

#[async_trait]
impl super::Connection for OracleConnection {
    fn kind(&self) -> DbKind {
        DbKind::Oracle
    }

    fn dialect(&self) -> &'static dyn Dialect {
        &ORACLE_DIALECT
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
                .rows(
                    &format!(
                        "ALTER SESSION SET CURRENT_SCHEMA = {}",
                        self.dialect().quote(db)
                    ),
                    &[],
                    1,
                )
                .await;
        }
        for (idx, stmt) in stmts.iter().enumerate() {
            if is_query(stmt) {
                let (cols, rows) = self.rows(stmt, &[], max_rows).await?;
                let truncated = max_rows > 0 && rows.len() as u64 >= max_rows;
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
                let affected = self.exec_commit(stmt).await?;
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
        self.rows(sql, &[], max_rows).await
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        self.exec_commit(sql).await
    }

    async fn run_in_transaction(&self, stmts: &[String], rollback: bool) -> Result<TxOutcome> {
        let mut steps = Vec::with_capacity(stmts.len());
        let mut failed = false;
        for sql in stmts {
            let started = Instant::now();
            match self.rows(sql, &[], 1000).await {
                Ok((cols, rows)) => steps.push(TxStep {
                    ok: true,
                    error: String::new(),
                    columns: cols.into_iter().map(|c| c.name).collect(),
                    rows,
                    affected: 0,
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
            match tokio::time::timeout(self.query_timeout, self.conn.rollback()).await {
                Ok(Ok(())) => rolled_back = true,
                Ok(Err(e)) => commit_error = format!("回滚失败：{e}"),
                Err(_) => commit_error = "回滚超时".into(),
            }
        } else {
            match tokio::time::timeout(self.query_timeout, self.conn.commit()).await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => commit_error = format!("提交失败：{e}"),
                Err(_) => commit_error = "提交超时".into(),
            }
        }
        Ok(TxOutcome {
            steps,
            in_transaction: true,
            rolled_back,
            commit_error,
        })
    }

    async fn cancel(&self, _query_id: &str) -> Result<()> {
        if self.sid <= 0 || self.serial <= 0 {
            return Err(AppError::msg(
                "Oracle 会话 SID/SERIAL# 不可用，无法取消（需要 v$session 查询权限）",
            ));
        }
        // 用独立连接取消目标会话当前 SQL，不杀整个会话。
        let killer = OracleConnection::open(&self.cfg).await?;
        let sql = format!("ALTER SYSTEM CANCEL SQL '{}, {}'", self.sid, self.serial);
        tokio::time::timeout(Duration::from_secs(10), killer.conn.execute(&sql, &[]))
            .await
            .map_err(|_| AppError::msg("Oracle 取消超时（10 秒）"))?
            .map_err(|e| AppError::msg(format!("Oracle 取消失败：{e}")))?;
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        let (_, rows) = self
            .rows(
                "SELECT username FROM all_users ORDER BY username",
                &[],
                1000,
            )
            .await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.first().and_then(|v| v.as_text()))
            .collect())
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let sql = "SELECT object_name, object_type FROM all_objects \
                   WHERE owner = :1 AND object_type IN \
                   ('TABLE','VIEW','MATERIALIZED VIEW','FUNCTION','PROCEDURE','TRIGGER','SEQUENCE','PACKAGE','TYPE') \
                   UNION ALL SELECT tablespace_name, 'TABLESPACE' FROM user_tablespaces \
                   UNION ALL SELECT object_name, 'RECYCLEBIN' FROM user_recyclebin \
                   ORDER BY 1";
        let (_, rows) = self
            .rows(sql, &[Value::String(db.to_string())], 10000)
            .await?;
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
        let sql = "SELECT c.column_name, c.data_type, c.data_length, c.data_precision, \
                   c.data_scale, c.nullable, c.data_default, \
                   CASE WHEN pk.column_name IS NOT NULL THEN 'PRI' ELSE '' END \
                   FROM all_tab_columns c \
                   LEFT JOIN (SELECT cc.column_name FROM all_constraints ac \
                     JOIN all_cons_columns cc ON ac.owner = cc.owner AND ac.constraint_name = cc.constraint_name \
                     WHERE ac.constraint_type = 'P' AND ac.owner = :1 AND ac.table_name = :2) pk \
                   ON c.column_name = pk.column_name \
                   WHERE c.owner = :1 AND c.table_name = :2 ORDER BY c.column_id";
        let (_, rows) = self
            .rows(
                sql,
                &[
                    Value::String(db.to_string()),
                    Value::String(table.to_string()),
                ],
                10000,
            )
            .await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                let name = r.first()?.as_text()?;
                let ty = r.get(1)?.as_text()?;
                let len = r.get(2).and_then(|v| v.as_text()).unwrap_or_default();
                let prec = r.get(3).and_then(|v| v.as_text()).unwrap_or_default();
                let scale = r.get(4).and_then(|v| v.as_text()).unwrap_or_default();
                let type_name = match ty.as_str() {
                    "VARCHAR2" | "NVARCHAR2" | "CHAR" | "NCHAR" | "RAW" => {
                        if len.is_empty() {
                            ty.clone()
                        } else {
                            format!("{ty}({len})")
                        }
                    }
                    "NUMBER" => {
                        if prec.is_empty() {
                            ty.clone()
                        } else if scale.is_empty() || scale == "0" {
                            format!("NUMBER({prec})")
                        } else {
                            format!("NUMBER({prec},{scale})")
                        }
                    }
                    _ => ty.clone(),
                };
                Some(ColumnInfo {
                    name,
                    type_name,
                    nullable: r.get(5).and_then(|v| v.as_text()).as_deref() == Some("Y"),
                    key: r.get(7).and_then(|v| v.as_text()).unwrap_or_default(),
                    default: r.get(6).and_then(|v| v.as_text()),
                    extra: String::new(),
                    comment: None,
                })
            })
            .collect())
    }

    async fn list_indexes(&self, db: &str, table: &str) -> Result<Vec<IndexInfo>> {
        let sql = "SELECT i.index_name, i.uniqueness, c.column_name \
                   FROM all_indexes i JOIN all_ind_columns c \
                   ON i.owner = c.index_owner AND i.index_name = c.index_name \
                   WHERE i.table_owner = :1 AND i.table_name = :2 \
                   ORDER BY i.index_name, c.column_position";
        let (_, rows) = self
            .rows(
                sql,
                &[
                    Value::String(db.to_string()),
                    Value::String(table.to_string()),
                ],
                10000,
            )
            .await?;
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
        let sql = "SELECT ac.constraint_name, ac.table_name, cc.column_name, \
                   rc.table_name, rcc.column_name \
                   FROM all_constraints ac \
                   JOIN all_cons_columns cc ON ac.owner = cc.owner AND ac.constraint_name = cc.constraint_name \
                   JOIN all_constraints rc ON ac.r_owner = rc.owner AND ac.r_constraint_name = rc.constraint_name \
                   JOIN all_cons_columns rcc ON rc.owner = rcc.owner AND rc.constraint_name = rcc.constraint_name \
                     AND cc.position = rcc.position \
                   WHERE ac.owner = :1 AND ac.constraint_type = 'R'";
        let (_, rows) = self
            .rows(sql, &[Value::String(db.to_string())], 10000)
            .await?;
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
        let sql = "SELECT DBMS_METADATA.GET_DDL('TABLE', :1, :2) FROM dual";
        let (_, rows) = self
            .rows(
                sql,
                &[
                    Value::String(table.to_string()),
                    Value::String(db.to_string()),
                ],
                1,
            )
            .await?;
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
        let (sql, params) = if kind == "tablespace" {
            (
                "SELECT DBMS_METADATA.GET_DDL('TABLESPACE', :1) FROM dual".to_string(),
                vec![Value::String(name.to_string())],
            )
        } else {
            (
                "SELECT DBMS_METADATA.GET_DDL('{ty}', :1, :2) FROM dual".replace("{ty}", ty),
                vec![
                    Value::String(name.to_string()),
                    Value::String(db.to_string()),
                ],
            )
        };
        let (_, rows) = self.rows(&sql, &params, 1).await?;
        Ok(rows
            .first()
            .and_then(|r| r.first())
            .and_then(|v| v.as_text())
            .unwrap_or_default())
    }

    async fn server_processes(&self) -> Result<Vec<super::ProcessRow>> {
        let sql = "SELECT sid, serial#, username, machine, program, status, \
                   last_call_et, sql_id FROM v$session WHERE type = 'USER'";
        let (_, rows) = self.rows(sql, &[], 1000).await.unwrap_or_default();
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                let sid = r.first()?.as_text()?;
                let serial = r.get(1).and_then(|v| v.as_text()).unwrap_or_default();
                Some(super::ProcessRow {
                    id: format!("{sid},{serial}"),
                    user: r.get(2).and_then(|v| v.as_text()).unwrap_or_default(),
                    host: r.get(3).and_then(|v| v.as_text()).unwrap_or_default(),
                    database: String::new(),
                    command: r.get(4).and_then(|v| v.as_text()).unwrap_or_default(),
                    time: r.get(6).and_then(|v| v.as_text()).unwrap_or_default(),
                    state: r.get(5).and_then(|v| v.as_text()).unwrap_or_default(),
                    info: r.get(7).and_then(|v| v.as_text()).unwrap_or_default(),
                })
            })
            .collect())
    }

    async fn server_kill(&self, id: &str) -> Result<()> {
        if !id.chars().all(|c| c.is_ascii_digit() || c == ',') {
            return Err(AppError::msg("非法的 Oracle 会话 ID"));
        }
        self.exec(&format!("ALTER SYSTEM KILL SESSION '{id}' IMMEDIATE"))
            .await?;
        Ok(())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let sql = "SELECT 'instance_name', instance_name FROM v$instance \
                   UNION ALL SELECT 'host_name', host_name FROM v$instance \
                   UNION ALL SELECT 'version', version FROM v$instance \
                   UNION ALL SELECT 'status', status FROM v$instance \
                   UNION ALL SELECT 'database_name', name FROM v$database";
        let (_, rows) = self.rows(sql, &[], 100).await.unwrap_or_default();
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
            .rows(
                "SELECT name, value FROM v$parameter ORDER BY name",
                &[],
                5000,
            )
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
            "recyclebin" => "TABLE",
            _ => "TABLE",
        };
        let action = if kind == "recyclebin" {
            "PURGE"
        } else {
            "DROP"
        };
        let target = if matches!(kind, "tablespace" | "recyclebin") {
            self.dialect().quote(name)
        } else {
            self.dialect().qualify(db, name)
        };
        let sql = format!(
            "BEGIN EXECUTE IMMEDIATE '{action} {kw} {}'; \
             EXCEPTION WHEN OTHERS THEN \
               IF SQLCODE NOT IN (-942, -4043, -2289) THEN RAISE; END IF; END;",
            target.replace('\'', "''")
        );
        self.exec(&sql).await?;
        Ok(())
    }

    async fn primary_key(&self, db: &str, table: &str) -> Result<Vec<String>> {
        let sql = "SELECT cc.column_name FROM all_constraints ac \
                   JOIN all_cons_columns cc ON ac.owner = cc.owner AND ac.constraint_name = cc.constraint_name \
                   WHERE ac.constraint_type = 'P' AND ac.owner = :1 AND ac.table_name = :2 \
                   ORDER BY cc.position";
        let (_, rows) = self
            .rows(
                sql,
                &[
                    Value::String(db.to_string()),
                    Value::String(table.to_string()),
                ],
                100,
            )
            .await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.first().and_then(|v| v.as_text()))
            .collect())
    }

    async fn close(&self) {
        let _ = self.conn.close().await;
    }
}
