//! Snowflake 驱动：基于 `snowflake-api`（密码认证，Arrow / JSON 结果）。
//!
//! 连接字段映射：`host` = 账户标识（如 `xy12345.us-east-1`），`database` = 数据库，
//! `username` / `password` 为 Snowflake 用户凭据。

use std::sync::Arc;
use std::time::{Duration, Instant};

use arrow_array::Array;
use async_trait::async_trait;
use snowflake_api::{QueryResult, SnowflakeApi};

use super::dialect::{Dialect, SNOWFLAKE_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, DbKind, Driver, ExecSummary, ForeignKeyInfo,
    IndexInfo, PageSink, TableInfo, TxOutcome, TxStep,
};
use crate::error::{AppError, Result};

pub struct SnowflakeDriver;

#[async_trait]
impl Driver for SnowflakeDriver {
    fn kind(&self) -> DbKind {
        DbKind::Snowflake
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let conn = SnowflakeConnection::open(cfg).await?;
        Ok(conn.version.clone())
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn super::Connection>> {
        Ok(Arc::new(SnowflakeConnection::open(cfg).await?))
    }
}

pub struct SnowflakeConnection {
    api: Arc<SnowflakeApi>,
    version: String,
    cfg: ConnConfig,
    /// CURRENT_SESSION()，用于从另一条连接取消本会话的查询
    session_id: i64,
}

fn build_api(cfg: &ConnConfig) -> Result<SnowflakeApi> {
    let account = cfg.host.trim();
    if account.is_empty() {
        return Err(AppError::msg("Snowflake 账户标识不能为空"));
    }
    SnowflakeApi::with_password_auth(
        account,
        None,
        cfg.database.as_deref().filter(|s| !s.trim().is_empty()),
        None,
        &cfg.username,
        None,
        &cfg.password,
    )
    .map_err(|e| AppError::msg(format!("Snowflake 初始化失败：{e}")))
}

impl SnowflakeConnection {
    async fn open(cfg: &ConnConfig) -> Result<Self> {
        crate::init_crypto_provider();
        let api = build_api(cfg)?;
        let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
        let res = tokio::time::timeout(timeout, api.exec("SELECT CURRENT_VERSION() AS v"))
            .await
            .map_err(|_| AppError::msg("Snowflake 连接超时"))?
            .map_err(|e| AppError::msg(format!("Snowflake 认证/查询失败：{e}")))?;
        let version = match res {
            QueryResult::Arrow(batches) => batches
                .first()
                .and_then(|b| {
                    if b.num_rows() > 0 && b.num_columns() > 0 {
                        arrow_cast::display::array_value_to_string(b.column(0).as_ref(), 0).ok()
                    } else {
                        None
                    }
                })
                .map(|v| format!("Snowflake {v}"))
                .unwrap_or_else(|| "Snowflake".into()),
            _ => "Snowflake".into(),
        };
        let mut conn = Self {
            api: Arc::new(api),
            version,
            cfg: cfg.clone(),
            session_id: 0,
        };
        if let Ok((_, rows)) = conn.run("SELECT CURRENT_SESSION() AS sid").await
            && let Some(v) = rows
                .first()
                .and_then(|r| r.first())
                .and_then(|c| c.as_text())
        {
            conn.session_id = v.parse().unwrap_or(0);
        }
        Ok(conn)
    }

    async fn exec_api(&self, sql: &str) -> Result<QueryResult> {
        // 连接超时和查询超时不是一回事：连接 10 秒超时，但一条分析查询
        // 跑几分钟很正常。这里给查询单独 5 分钟上限。
        tokio::time::timeout(Duration::from_secs(300), self.api.exec(sql))
            .await
            .map_err(|_| AppError::msg("Snowflake 查询超时（5 分钟）"))?
            .map_err(|e| AppError::msg(format!("Snowflake 查询失败：{e}")))
    }

    async fn run(&self, sql: &str) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
        let res = self.exec_api(sql).await?;
        Ok(match res {
            QueryResult::Arrow(batches) => arrow_rows(&batches),
            QueryResult::Json(j) => json_rows(j),
            QueryResult::Empty => (Vec::new(), Vec::new()),
        })
    }
}

fn arrow_rows(batches: &[arrow_array::RecordBatch]) -> (Vec<ColumnMeta>, Vec<Vec<CellValue>>) {
    let Some(first) = batches.first() else {
        return (Vec::new(), Vec::new());
    };
    let cols = first
        .schema()
        .fields()
        .iter()
        .map(|f| ColumnMeta {
            name: f.name().clone(),
            type_name: format!("{:?}", f.data_type()),
            nullable: f.is_nullable(),
        })
        .collect::<Vec<_>>();
    let mut rows = Vec::new();
    for batch in batches {
        for r in 0..batch.num_rows() {
            let mut row = Vec::with_capacity(batch.num_columns());
            for c in 0..batch.num_columns() {
                let arr = batch.column(c);
                if arr.is_null(r) {
                    row.push(CellValue::Null);
                } else {
                    let s = arrow_cast::display::array_value_to_string(arr.as_ref(), r)
                        .unwrap_or_default();
                    row.push(CellValue::Text(s));
                }
            }
            rows.push(row);
        }
    }
    (cols, rows)
}

fn json_rows(j: snowflake_api::JsonResult) -> (Vec<ColumnMeta>, Vec<Vec<CellValue>>) {
    let cols = j
        .schema
        .iter()
        .map(|f| ColumnMeta {
            name: f.name.clone(),
            type_name: format!("{:?}", f.type_),
            nullable: f.nullable,
        })
        .collect::<Vec<_>>();
    let mut rows = Vec::new();
    if let Some(arr) = j.value.as_array() {
        for r in arr {
            if let Some(cells) = r.as_array() {
                rows.push(cells.iter().map(json_cell).collect());
            }
        }
    }
    (cols, rows)
}

fn json_cell(v: &serde_json::Value) -> CellValue {
    match v {
        serde_json::Value::Null => CellValue::Null,
        serde_json::Value::Bool(b) => CellValue::Int(if *b { 1 } else { 0 }),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                CellValue::Int(i)
            } else if let Some(u) = n.as_u64() {
                CellValue::UInt(u)
            } else {
                CellValue::Float(n.as_f64().unwrap_or(0.0))
            }
        }
        serde_json::Value::String(s) => CellValue::Text(s.clone()),
        other => CellValue::Text(other.to_string()),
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

fn q(db: &str) -> String {
    format!("\"{}\"", db.replace('"', "\"\""))
}

fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

#[async_trait]
impl super::Connection for SnowflakeConnection {
    fn kind(&self) -> DbKind {
        DbKind::Snowflake
    }

    fn dialect(&self) -> &'static dyn Dialect {
        &SNOWFLAKE_DIALECT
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
                .run(&format!("USE SCHEMA {}", self.dialect().quote(db)))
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
                total.rows += summary.rows;
                total.truncated |= truncated;
                sink.finished(idx, &summary);
            } else {
                self.exec_api(stmt).await?;
                sink.started(query_id, idx, stmt, &[]);
                sink.finished(idx, &ExecSummary::default());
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

    async fn exec_row(&self, sql: &str) -> Result<u64> {
        // 单条 INSERT / UPDATE / DELETE 的首列是实际行数，不能重发已执行的 DML。
        let (_, rows) = self.run(sql).await?;
        rows.first()
            .and_then(|row| row.first())
            .and_then(CellValue::as_text)
            .and_then(|n| n.parse().ok())
            .ok_or_else(|| AppError::msg("语句已执行，无法读取影响行数，请刷新核对后再操作"))
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        self.exec_api(sql).await?;
        Ok(0)
    }

    async fn run_in_transaction(&self, stmts: &[String], rollback: bool) -> Result<TxOutcome> {
        let mut steps = Vec::with_capacity(stmts.len());
        let mut failed = false;
        self.exec_api("BEGIN").await?;
        for sql in stmts {
            let started = Instant::now();
            match self.run(sql).await {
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
            if let Err(e) = self.exec_api("ROLLBACK").await {
                commit_error = format!("回滚失败：{e}");
            } else {
                rolled_back = true;
            }
        } else if let Err(e) = self.exec_api("COMMIT").await {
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
        if self.session_id <= 0 {
            return Err(AppError::msg(
                "Snowflake 会话 id 不可用，无法取消（可能没有 CURRENT_SESSION 权限）",
            ));
        }
        // 用独立连接取消目标会话，避免取消命令和正在执行的查询互相阻塞。
        let api = build_api(&self.cfg)?;
        let sql = format!("SELECT SYSTEM$CANCEL_ALL_QUERIES({})", self.session_id);
        tokio::time::timeout(Duration::from_secs(10), api.exec(&sql))
            .await
            .map_err(|_| AppError::msg("Snowflake 取消超时（10 秒）"))?
            .map_err(|e| AppError::msg(format!("Snowflake 取消失败：{e}")))?;
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        let (cols, rows) = self.run("SHOW DATABASES").await?;
        let idx = cols
            .iter()
            .position(|c| c.name.eq_ignore_ascii_case("name"))
            .unwrap_or(1);
        Ok(rows
            .into_iter()
            .filter_map(|r| r.get(idx).and_then(|v| v.as_text()))
            .collect())
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let sql = format!(
            "SELECT table_schema, table_name, table_type FROM {}.INFORMATION_SCHEMA.TABLES \
             WHERE table_schema <> 'INFORMATION_SCHEMA' ORDER BY table_schema, table_name",
            q(db)
        );
        let (_, rows) = self.run(&sql).await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                let schema = r.first().and_then(|v| v.as_text()).unwrap_or_default();
                let name = r.get(1).and_then(|v| v.as_text())?;
                let ty = r.get(2).and_then(|v| v.as_text()).unwrap_or_default();
                Some(TableInfo {
                    name: if schema.is_empty() {
                        name
                    } else {
                        format!("{schema}.{name}")
                    },
                    kind: if ty.to_uppercase().contains("VIEW") {
                        "view".into()
                    } else {
                        "table".into()
                    },
                    rows: None,
                    comment: None,
                    engine: None,
                })
            })
            .collect())
    }

    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let (schema, name) = table
            .split_once('.')
            .map(|(s, t)| (s.to_string(), t.to_string()))
            .unwrap_or_else(|| ("PUBLIC".to_string(), table.to_string()));
        let sql = format!(
            "SELECT column_name, data_type, is_nullable, column_default \
             FROM {}.INFORMATION_SCHEMA.COLUMNS \
             WHERE table_schema = {} AND table_name = {} ORDER BY ordinal_position",
            q(db),
            lit(&schema),
            lit(&name)
        );
        let (_, rows) = self.run(&sql).await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                Some(ColumnInfo {
                    name: r.first()?.as_text()?,
                    type_name: r.get(1).and_then(|v| v.as_text()).unwrap_or_default(),
                    nullable: r.get(2).and_then(|v| v.as_text()).as_deref() == Some("YES"),
                    key: String::new(),
                    default: r.get(3).and_then(|v| v.as_text()),
                    extra: String::new(),
                    comment: None,
                })
            })
            .collect())
    }

    async fn list_indexes(&self, _db: &str, _table: &str) -> Result<Vec<IndexInfo>> {
        Ok(Vec::new())
    }

    async fn list_foreign_keys(&self, _db: &str) -> Result<Vec<ForeignKeyInfo>> {
        Ok(Vec::new())
    }

    async fn table_ddl(&self, db: &str, table: &str) -> Result<String> {
        let (schema, name) = table
            .split_once('.')
            .map(|(s, t)| (s.to_string(), t.to_string()))
            .unwrap_or_else(|| ("PUBLIC".to_string(), table.to_string()));
        let sql = format!(
            "SELECT GET_DDL('TABLE', {})",
            lit(&format!("{db}.{schema}.{name}"))
        );
        let (_, rows) = self.run(&sql).await?;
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
            "sequence" => "SEQUENCE",
            _ => "TABLE",
        };
        let qualified = if name.contains('.') {
            format!("{db}.{name}")
        } else {
            format!("{db}.PUBLIC.{name}")
        };
        let sql = format!("SELECT GET_DDL('{ty}', {})", lit(&qualified));
        let (_, rows) = self.run(&sql).await?;
        Ok(rows
            .first()
            .and_then(|r| r.first())
            .and_then(|v| v.as_text())
            .unwrap_or_default())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let (_, rows) = self
            .run("SELECT CURRENT_ACCOUNT(), CURRENT_REGION(), CURRENT_VERSION()")
            .await
            .unwrap_or_default();
        let mut out = Vec::new();
        if let Some(r) = rows.first() {
            for (i, k) in ["account", "region", "version"].iter().enumerate() {
                if let Some(v) = r.get(i).and_then(|v| v.as_text()) {
                    out.push((k.to_string(), v));
                }
            }
        }
        Ok(out)
    }

    async fn server_variables(&self) -> Result<Vec<(String, String)>> {
        let (cols, rows) = self.run("SHOW PARAMETERS").await.unwrap_or_default();
        let ik = cols
            .iter()
            .position(|c| c.name.eq_ignore_ascii_case("key"))
            .unwrap_or(0);
        let iv = cols
            .iter()
            .position(|c| c.name.eq_ignore_ascii_case("value"))
            .unwrap_or(1);
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                Some((
                    r.get(ik)?.as_text()?,
                    r.get(iv).and_then(|v| v.as_text()).unwrap_or_default(),
                ))
            })
            .collect())
    }

    async fn drop_object(&self, db: &str, name: &str, kind: &str) -> Result<()> {
        let kw = match kind {
            "view" => "VIEW",
            "function" => "FUNCTION",
            "procedure" => "PROCEDURE",
            "sequence" => "SEQUENCE",
            _ => "TABLE",
        };
        let (schema, table) = name
            .split_once('.')
            .map(|(s, t)| (s.to_string(), t.to_string()))
            .unwrap_or_else(|| ("PUBLIC".to_string(), name.to_string()));
        self.exec(&format!(
            "DROP {kw} IF EXISTS {}.{}.{}",
            q(db),
            q(&schema),
            q(&table)
        ))
        .await?;
        Ok(())
    }

    async fn primary_key(&self, db: &str, table: &str) -> Result<Vec<String>> {
        let (schema, name) = table
            .split_once('.')
            .map(|(s, t)| (s.to_string(), t.to_string()))
            .unwrap_or_else(|| ("PUBLIC".to_string(), table.to_string()));
        let sql = format!(
            "SHOW PRIMARY KEYS IN TABLE {}.{}.{}",
            q(db),
            q(&schema),
            q(&name)
        );
        let (cols, rows) = self.run(&sql).await.unwrap_or_default();
        let idx = cols
            .iter()
            .position(|c| c.name.eq_ignore_ascii_case("column_name"))
            .unwrap_or(3);
        Ok(rows
            .into_iter()
            .filter_map(|r| r.get(idx).and_then(|v| v.as_text()))
            .collect())
    }

    async fn close(&self) {}
}
