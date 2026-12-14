//! PostgreSQL 驱动（tokio-postgres，纯 Rust 协议栈）。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use base64::Engine as _;
use futures_util::TryStreamExt;
use tokio_postgres::types::{ToSql, Type};
use tokio_postgres::{Client, Row};
use tokio_postgres_rustls::MakeRustlsConnect;

use super::dialect::{Dialect, POSTGRES_DIALECT, POSTGRES_LEGACY_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, Connection, DbKind, Driver, ExecSummary,
    ForeignKeyInfo, IndexInfo, PageSink, ProcessRow, TableInfo,
};
use crate::error::{AppError, Result};

/// 单条查询 / 事务步骤的执行上限。连接超时是另一个值。
const QUERY_TIMEOUT: Duration = Duration::from_secs(300);

/// `tokio_postgres::Error` 的 Display 经常只有 "db error"，
/// 把服务端返回的 SQLSTATE / message / detail 拼进去，调试器与用户才能看到真正原因。
fn pg_error(e: tokio_postgres::Error) -> AppError {
    if let Some(db) = e.as_db_error() {
        let mut msg = format!("PostgreSQL 错误 {}: {}", db.code().code(), db.message());
        if let Some(detail) = db.detail() {
            msg.push('；');
            msg.push_str(detail);
        }
        if let Some(hint) = db.hint() {
            msg.push_str("；提示：");
            msg.push_str(hint);
        }
        AppError::msg(msg)
    } else {
        AppError::msg(e.to_string())
    }
}

pub struct PostgresDriver {
    pub kind: DbKind,
}

/// PostgreSQL 连接串里的值必须单引号包裹并转义 `'` / `\`，
/// 否则密码里带空格、引号、反斜杠时会被解析成别的参数。
fn pg_value(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        if c == '\'' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('\'');
    out
}

fn conn_string(cfg: &ConnConfig) -> String {
    let db = cfg.database.clone().unwrap_or_else(|| "postgres".into());
    let mode = cfg.ssl_mode.trim().to_ascii_lowercase();
    let sslmode = if mode.is_empty() {
        if cfg.ssl { "require" } else { "disable" }
    } else {
        mode.as_str()
    };
    // tokio-postgres 支持 disable / prefer / require；
    // verify-ca / verify-full 用 require + sslrootcert 表达
    let (pg_mode, root) = match sslmode {
        "verify-ca" | "verify-full" => ("require", cfg.ssl_ca.clone()),
        m => (m, None),
    };
    let timeout = cfg.connect_timeout_secs.unwrap_or(10).max(1);
    let port = if cfg.port == 0 { 5432 } else { cfg.port };
    let mut s = format!(
        "host={} port={} user={} password={} dbname={} connect_timeout={} sslmode={}",
        pg_value(&cfg.host),
        port,
        pg_value(&cfg.username),
        pg_value(&cfg.password),
        pg_value(&db),
        timeout,
        pg_value(pg_mode)
    );
    if let Some(ca) = root.filter(|p| !p.trim().is_empty()) {
        s.push_str(&format!(" sslrootcert={}", pg_value(&ca)));
    }
    if let (Some(cert), Some(key)) = (
        cfg.ssl_cert.as_ref().filter(|p| !p.trim().is_empty()),
        cfg.ssl_key.as_ref().filter(|p| !p.trim().is_empty()),
    ) {
        s.push_str(&format!(
            " sslcert={} sslkey={}",
            pg_value(cert),
            pg_value(key)
        ));
    }
    s
}

/// 纯 Rust TLS（rustls + ring），三平台行为一致，不依赖系统 OpenSSL
fn tls_connector() -> MakeRustlsConnect {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });

    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    MakeRustlsConnect::new(config)
}

async fn connect_client(cfg: &ConnConfig) -> Result<(Client, String)> {
    let (client, connection) = tokio_postgres::connect(&conn_string(cfg), tls_connector())
        .await
        .map_err(|e| AppError::msg(format!("PostgreSQL 连接失败: {e}")))?;
    tokio::spawn(async move {
        if let Err(e) = connection.await {
            tracing::warn!("postgres connection error: {e}");
        }
    });
    let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
    let version: String = tokio::time::timeout(timeout, client.query_one("SELECT version()", &[]))
        .await
        .ok()
        .and_then(|r| r.ok())
        .map(|r| r.get::<usize, String>(0))
        .unwrap_or_else(|| "PostgreSQL".into());
    Ok((client, version))
}

#[async_trait]
impl Driver for PostgresDriver {
    fn kind(&self) -> DbKind {
        self.kind
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let (client, version) = connect_client(cfg).await?;
        drop(client);
        Ok(version)
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn Connection>> {
        let (client, version) = connect_client(cfg).await?;
        Ok(Arc::new(PostgresConnection {
            client: Arc::new(client),
            version,
            kind: self.kind,
            cancel_tokens: Mutex::new(HashMap::new()),
            legacy_syntax: cfg.legacy_syntax,
            cfg: cfg.clone(),
        }))
    }
}

pub struct PostgresConnection {
    client: Arc<Client>,
    version: String,
    kind: DbKind,
    /// query_id -> CancelToken，用于「取消」按钮真正中断服务端查询
    cancel_tokens: Mutex<HashMap<String, tokio_postgres::CancelToken>>,
    legacy_syntax: bool,
    cfg: ConnConfig,
}

#[async_trait]
impl Connection for PostgresConnection {
    fn kind(&self) -> DbKind {
        self.kind
    }

    fn dialect(&self) -> &'static dyn Dialect {
        if self.legacy_syntax {
            &POSTGRES_LEGACY_DIALECT
        } else {
            &POSTGRES_DIALECT
        }
    }

    fn server_version(&self) -> String {
        self.version.clone()
    }

    fn config(&self) -> Option<ConnConfig> {
        Some(self.cfg.clone())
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
        let stmts = super::sql_split::split(sql);
        if stmts.is_empty() {
            return Err(AppError::msg("没有可执行的 SQL"));
        }
        let mut total = ExecSummary::default();

        // 单连接，开头设一次就够
        if let Some(db) = database.filter(|d| !d.is_empty()) {
            self.client
                .execute(
                    &format!("SET search_path TO {}", self.dialect().quote(db)),
                    &[],
                )
                .await
                .map_err(|e| AppError::msg(format!("设置 search_path 失败：{e}")))?;
        }

        for (idx, stmt) in stmts.iter().enumerate() {
            let token = self.client.cancel_token();
            self.cancel_tokens
                .lock()
                .unwrap()
                .insert(query_id.to_string(), token.clone());

            // 先 prepare 拿到列信息，再用 query_raw 流式读取。
            // VACUUM / COPY / BEGIN 等无法 prepare 的语句退回 execute。
            let prepared = tokio::time::timeout(QUERY_TIMEOUT, self.client.prepare(stmt)).await;
            let statement = match prepared {
                Ok(Ok(s)) => s,
                Ok(Err(_)) | Err(_) => {
                    let res =
                        tokio::time::timeout(QUERY_TIMEOUT, self.client.execute(stmt, &[])).await;
                    match res {
                        Ok(Ok(affected)) => {
                            sink.started(query_id, idx, stmt, &[]);
                            let summary = ExecSummary {
                                rows: 0,
                                affected,
                                last_insert_id: 0,
                                elapsed_ms: 0,
                                truncated: false,
                            };
                            total.affected += affected;
                            sink.finished(idx, &summary);
                        }
                        Ok(Err(e)) => {
                            self.cancel_tokens.lock().unwrap().remove(query_id);
                            let msg = e.to_string();
                            sink.failed(&msg);
                            return Err(AppError::msg(msg));
                        }
                        Err(_) => {
                            let _ = token.cancel_query(tls_connector()).await;
                            self.cancel_tokens.lock().unwrap().remove(query_id);
                            let msg = "PostgreSQL 查询超时（5 分钟）".to_string();
                            sink.failed(&msg);
                            return Err(AppError::msg(msg));
                        }
                    }
                    self.cancel_tokens.lock().unwrap().remove(query_id);
                    continue;
                }
            };

            let cols = columns_of_slice(statement.columns());
            let stream = tokio::time::timeout(
                QUERY_TIMEOUT,
                self.client
                    .query_raw(&statement, std::iter::empty::<&(dyn ToSql + Sync)>()),
            )
            .await;
            let mut stream = match stream {
                Ok(Ok(s)) => Box::pin(s),
                Ok(Err(e)) => {
                    self.cancel_tokens.lock().unwrap().remove(query_id);
                    let msg = e.to_string();
                    sink.failed(&msg);
                    return Err(AppError::msg(msg));
                }
                Err(_) => {
                    let _ = token.cancel_query(tls_connector()).await;
                    self.cancel_tokens.lock().unwrap().remove(query_id);
                    let msg = "PostgreSQL 查询超时（5 分钟）".to_string();
                    sink.failed(&msg);
                    return Err(AppError::msg(msg));
                }
            };

            sink.started(query_id, idx, stmt, &cols);
            let mut buf = Vec::with_capacity(page_size.max(1));
            let mut n = 0u64;
            let mut truncated = false;
            loop {
                let next = tokio::time::timeout(QUERY_TIMEOUT, stream.try_next()).await;
                match next {
                    Ok(Ok(Some(row))) => {
                        if n >= max_rows {
                            truncated = true;
                            let _ = token.cancel_query(tls_connector()).await;
                            break;
                        }
                        buf.push(convert_row(&row));
                        n += 1;
                        if buf.len() >= page_size.max(1) {
                            sink.page(idx, std::mem::take(&mut buf));
                        }
                    }
                    Ok(Ok(None)) => break,
                    Ok(Err(e)) => {
                        self.cancel_tokens.lock().unwrap().remove(query_id);
                        let msg = e.to_string();
                        sink.failed(&msg);
                        return Err(AppError::msg(msg));
                    }
                    Err(_) => {
                        let _ = token.cancel_query(tls_connector()).await;
                        self.cancel_tokens.lock().unwrap().remove(query_id);
                        let msg = "PostgreSQL 查询超时（5 分钟）".to_string();
                        sink.failed(&msg);
                        return Err(AppError::msg(msg));
                    }
                }
            }
            if !buf.is_empty() {
                sink.page(idx, buf);
            }
            let affected = stream.rows_affected().unwrap_or(0);
            let summary = ExecSummary {
                rows: n,
                affected,
                last_insert_id: 0,
                elapsed_ms: 0,
                truncated,
            };
            total.rows += n;
            total.affected += affected;
            total.truncated |= truncated;
            sink.finished(idx, &summary);
            self.cancel_tokens.lock().unwrap().remove(query_id);
        }
        total.elapsed_ms = started.elapsed().as_millis() as u64;
        Ok(total)
    }

    async fn query_rows(
        &self,
        sql: &str,
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
        let token = self.client.cancel_token();
        let rows = match tokio::time::timeout(QUERY_TIMEOUT, self.client.query(sql, &[])).await {
            Ok(r) => r.map_err(pg_error)?,
            Err(_) => {
                let _ = token.cancel_query(tls_connector()).await;
                return Err(AppError::msg("PostgreSQL 查询超时（5 分钟）"));
            }
        };
        let cols = rows.first().map(columns_of).unwrap_or_default();
        let out = rows
            .iter()
            .take(max_rows as usize)
            .map(convert_row)
            .collect();
        Ok((cols, out))
    }

    async fn write_atomic(&self, mut batch: super::atomic::WriteBatch) -> Result<u64> {
        use super::atomic::{checked, commit_error, rolled_back};
        // 独占 client，避免同一会话中其他标签的 SQL 进入此事务。
        let (mut client, _) = connect_client(&self.cfg).await?;
        let tx = client.transaction().await.map_err(pg_error)?;
        let result: Result<u64> = async {
            let mut total = 0;
            while let Some((expected, sql)) = batch.next_write()? {
                let n = tokio::time::timeout(QUERY_TIMEOUT, tx.execute(&sql, &[]))
                    .await
                    .map_err(|_| AppError::msg("事务写入超时"))?
                    .map_err(pg_error)?;
                total += checked(expected, n)?;
            }
            batch.check_count(total)?;
            Ok(total)
        }
        .await;
        match result {
            Ok(n) => tx.commit().await.map(|_| n).map_err(commit_error),
            Err(error) => Err(rolled_back(error, tx.rollback().await)),
        }
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        let token = self.client.cancel_token();
        match tokio::time::timeout(QUERY_TIMEOUT, self.client.execute(sql, &[])).await {
            Ok(Ok(n)) => Ok(n),
            Ok(Err(_)) => {
                match tokio::time::timeout(QUERY_TIMEOUT, self.client.batch_execute(sql)).await {
                    Ok(r) => {
                        r.map_err(pg_error)?;
                        Ok(0)
                    }
                    Err(_) => {
                        let _ = token.cancel_query(tls_connector()).await;
                        Err(AppError::msg("PostgreSQL 查询超时（5 分钟）"))
                    }
                }
            }
            Err(_) => {
                let _ = token.cancel_query(tls_connector()).await;
                Err(AppError::msg("PostgreSQL 查询超时（5 分钟）"))
            }
        }
    }

    /// 在同一个 client 上跑一串语句，最后统一提交或回滚。
    ///
    /// tokio-postgres 的 `Client` 内部是单连接，所以这里天然是同一事务。
    async fn run_in_transaction(
        &self,
        stmts: &[String],
        rollback: bool,
    ) -> Result<crate::driver::TxOutcome> {
        let begin_token = self.client.cancel_token();
        let in_transaction =
            match tokio::time::timeout(QUERY_TIMEOUT, self.client.batch_execute("BEGIN")).await {
                Ok(r) => r.is_ok(),
                Err(_) => {
                    let _ = begin_token.cancel_query(tls_connector()).await;
                    false
                }
            };
        if !in_transaction {
            return Ok(crate::driver::TxOutcome {
                steps: Vec::new(),
                in_transaction: false,
                rolled_back: false,
                commit_error: "无法开启事务，已取消执行（避免未受保护地修改数据）".into(),
            });
        }

        let mut steps = Vec::with_capacity(stmts.len());
        for sql in stmts {
            let started = std::time::Instant::now();
            match self.query_rows(sql, 1000).await {
                Ok((cols, rows)) => steps.push(crate::driver::TxStep {
                    ok: true,
                    error: String::new(),
                    columns: cols.into_iter().map(|c| c.name).collect(),
                    rows,
                    affected: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                }),
                Err(e2) => steps.push(crate::driver::TxStep {
                    ok: false,
                    error: e2.to_string(),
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
            match tokio::time::timeout(QUERY_TIMEOUT, self.client.batch_execute(stmt)).await {
                Ok(Ok(())) => rolled_back = rollback,
                Ok(Err(e)) => commit_error = format!("{stmt} 失败：{e}"),
                Err(_) => commit_error = format!("{stmt} 超时（5 分钟）"),
            }
        }

        Ok(crate::driver::TxOutcome {
            steps,
            in_transaction,
            rolled_back,
            commit_error,
        })
    }

    async fn cancel(&self, query_id: &str) -> Result<()> {
        let token = self.cancel_tokens.lock().unwrap().get(query_id).cloned();
        if let Some(t) = token {
            t.cancel_query(tls_connector())
                .await
                .map_err(|e| AppError::msg(format!("取消 PostgreSQL 查询失败：{e}")))?;
        }
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        let rows = self
            .client
            .query(
                "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname",
                &[],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(rows
            .into_iter()
            .map(|r| r.get::<usize, String>(0))
            .collect())
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let mut out: Vec<TableInfo> = Vec::new();

        // 表 / 视图（顺带取访问方法 amname，等价于 MySQL 的 ENGINE）
        let rows = self
            .client
            .query(
                "SELECT t.table_name, t.table_type, am.amname                    FROM information_schema.tables t                    LEFT JOIN pg_namespace n ON n.nspname = t.table_schema                    LEFT JOIN pg_class c ON c.relname = t.table_name AND c.relnamespace = n.oid                    LEFT JOIN pg_am am ON am.oid = c.relam                    WHERE t.table_schema = $1                    ORDER BY t.table_type, t.table_name",
                &[&db],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        out.extend(rows.into_iter().map(|r| {
            let ty: String = r.get(1);
            let engine: Option<String> = r.get(2);
            TableInfo {
                name: r.get(0),
                kind: if ty.contains("VIEW") {
                    "view".into()
                } else {
                    "table".into()
                },
                rows: None,
                comment: None,
                engine: engine.filter(|c| !c.is_empty()),
            }
        }));

        // 函数 / 存储过程（prokind: f=普通函数, p=存储过程, a=聚合, w=窗口）
        let rows = self
            .client
            .query(
                "SELECT p.proname, p.prokind::text, obj_description(p.oid, 'pg_proc')                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace                  WHERE n.nspname = $1 AND p.prokind IN ('f', 'p')                  ORDER BY p.prokind, p.proname",
                &[&db],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        out.extend(rows.into_iter().map(|r| {
            let kind: String = r.get(1);
            let comment: Option<String> = r.get(2);
            TableInfo {
                name: r.get(0),
                kind: if kind == "p" {
                    "procedure".into()
                } else {
                    "function".into()
                },
                rows: None,
                comment: comment.filter(|c| !c.is_empty()),
                engine: None,
            }
        }));

        // 触发器
        let rows = self
            .client
            .query(
                "SELECT trigger_name, event_manipulation, event_object_table                  FROM information_schema.triggers WHERE trigger_schema = $1                  ORDER BY trigger_name",
                &[&db],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        out.extend(rows.into_iter().map(|r| {
            let ev: String = r.get(1);
            let tbl: String = r.get(2);
            TableInfo {
                name: r.get(0),
                kind: "trigger".into(),
                rows: None,
                comment: Some(format!("{ev} ON {tbl}")),
                engine: None,
            }
        }));

        // 序列
        let rows = self
            .client
            .query(
                "SELECT sequence_name FROM information_schema.sequences                  WHERE sequence_schema = $1 ORDER BY sequence_name",
                &[&db],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        out.extend(rows.into_iter().map(|r| TableInfo {
            name: r.get(0),
            kind: "sequence".into(),
            rows: None,
            comment: None,
            engine: None,
        }));

        // 扩展
        let rows = self
            .client
            .query(
                "SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY extname",
                &[],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        out.extend(rows.into_iter().map(|r| TableInfo {
            name: r.get(0),
            kind: "extension".into(),
            rows: None,
            comment: None,
            engine: None,
        }));

        // 自定义类型（复合 / 枚举 / 域）
        let rows = self
            .client
            .query(
                "SELECT t.typname FROM pg_type t                  JOIN pg_namespace n ON n.oid = t.typnamespace                  WHERE n.nspname = $1 AND t.typtype IN ('c','e','d')                  AND t.typname NOT LIKE '\\_%' ORDER BY t.typname",
                &[&db],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        out.extend(rows.into_iter().map(|r| TableInfo {
            name: r.get(0),
            kind: "type".into(),
            rows: None,
            comment: None,
            engine: None,
        }));

        // 表空间
        let rows = self
            .client
            .query(
                "SELECT spcname FROM pg_tablespace                  WHERE spcname NOT IN ('pg_default','pg_global') ORDER BY spcname",
                &[],
            )
            .await
            .unwrap_or_default();
        out.extend(rows.into_iter().map(|r| TableInfo {
            name: r.get(0),
            kind: "tablespace".into(),
            rows: None,
            comment: None,
            engine: None,
        }));

        Ok(out)
    }

    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let rows = self
            .client
            .query(
                "SELECT column_name, data_type, is_nullable, column_default, \
                        coalesce(character_maximum_length, numeric_precision, 0) \
                 FROM information_schema.columns \
                 WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
                &[&db, &table],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(rows
            .into_iter()
            .map(|r| {
                let nullable: String = r.get(2);
                let base: String = r.get(1);
                let len: i32 = r.get(4);
                // 把长度拼回类型名，便于跨库比较与生成 DDL
                let type_name = if len > 0 && !base.contains('(') {
                    format!("{base}({len})")
                } else {
                    base
                };
                ColumnInfo {
                    name: r.get(0),
                    type_name,
                    nullable: nullable == "YES",
                    key: String::new(),
                    default: r.get(3),
                    extra: String::new(),
                    comment: None,
                }
            })
            .collect())
    }

    async fn list_indexes(&self, db: &str, table: &str) -> Result<Vec<IndexInfo>> {
        let rows = self
            .client
            .query(
                "SELECT i.relname, a.attname, ix.indisunique, ix.indisprimary \
                 FROM pg_index ix \
                 JOIN pg_class i ON i.oid = ix.indexrelid \
                 JOIN pg_class t ON t.oid = ix.indrelid \
                 JOIN pg_namespace n ON n.oid = t.relnamespace \
                 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey) \
                 WHERE n.nspname = $1 AND t.relname = $2 \
                 ORDER BY i.relname, a.attnum",
                &[&db, &table],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;

        let mut out: Vec<IndexInfo> = Vec::new();
        for r in rows {
            let name: String = r.get(0);
            let col: String = r.get(1);
            let unique: bool = r.get(2);
            let primary: bool = r.get(3);
            match out.iter_mut().find(|i| i.name == name) {
                Some(i) => i.columns.push(col),
                None => out.push(IndexInfo {
                    name,
                    columns: vec![col],
                    unique,
                    primary,
                }),
            }
        }
        Ok(out)
    }

    async fn list_foreign_keys(&self, db: &str) -> Result<Vec<ForeignKeyInfo>> {
        let rows = self
            .client
            .query(
                "SELECT tc.constraint_name, tc.table_name, kcu.column_name, \
                        ccu.table_name, ccu.column_name \
                 FROM information_schema.table_constraints tc \
                 JOIN information_schema.key_column_usage kcu \
                   ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema \
                 JOIN information_schema.constraint_column_usage ccu \
                   ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema \
                 WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1",
                &[&db],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(rows
            .into_iter()
            .map(|r| ForeignKeyInfo {
                name: r.get(0),
                table: r.get(1),
                column: r.get(2),
                ref_table: r.get(3),
                ref_column: r.get(4),
            })
            .collect())
    }

    async fn server_processes(&self) -> Result<Vec<ProcessRow>> {
        let rows = self
            .client
            .query(
                "SELECT pid::text, COALESCE(usename,''), COALESCE(host(client_addr),'local'),                         COALESCE(datname,''), COALESCE(state,''),                         COALESCE(EXTRACT(EPOCH FROM (now() - query_start))::bigint::text, '0'),                         COALESCE(wait_event_type,''), COALESCE(query,'')                  FROM pg_stat_activity WHERE pid <> pg_backend_pid() ORDER BY pid",
                &[],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(rows
            .into_iter()
            .map(|r| {
                let state: String = r.get(4);
                let wait: String = r.get(6);
                let secs: String = r.get(5);
                ProcessRow {
                    id: r.get(0),
                    user: r.get(1),
                    host: r.get(2),
                    database: r.get(3),
                    command: state.clone(),
                    time: format!("{secs}s"),
                    state: if wait.is_empty() { state } else { wait },
                    info: r.get(7),
                }
            })
            .collect())
    }

    async fn server_kill(&self, id: &str) -> Result<()> {
        let pid: i32 = id
            .trim()
            .parse()
            .map_err(|_| AppError::msg(format!("非法的会话 ID：{id}")))?;
        self.client
            .execute("SELECT pg_terminate_backend($1)", &[&pid])
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let rows = self
            .client
            .query(
                "SELECT key, value FROM (                    SELECT 'numbackends' AS key, numbackends::text AS value FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'xact_commit', xact_commit::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'xact_rollback', xact_rollback::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'blks_read', blks_read::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'blks_hit', blks_hit::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'tup_returned', tup_returned::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'tup_fetched', tup_fetched::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'tup_inserted', tup_inserted::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'tup_updated', tup_updated::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'tup_deleted', tup_deleted::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'deadlocks', deadlocks::text FROM pg_stat_database                      WHERE datname = current_database()                    UNION ALL SELECT 'server_version', current_setting('server_version')                    UNION ALL SELECT 'data_directory', current_setting('data_directory')                  ) t",
                &[],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(rows.into_iter().map(|r| (r.get(0), r.get(1))).collect())
    }

    async fn server_variables(&self) -> Result<Vec<(String, String)>> {
        let rows = self
            .client
            .query("SELECT name, setting FROM pg_settings ORDER BY name", &[])
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(rows.into_iter().map(|r| (r.get(0), r.get(1))).collect())
    }

    async fn object_ddl(&self, db: &str, name: &str, kind: &str) -> Result<String> {
        if kind == "extension" {
            let rows = self
                .client
                .query(
                    "SELECT 'CREATE EXTENSION IF NOT EXISTS ' || quote_ident(extname) || ';' \
                     FROM pg_extension WHERE extname = $1",
                    &[&name],
                )
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            return rows
                .first()
                .map(|r| r.get::<_, String>(0))
                .ok_or_else(|| AppError::msg("扩展不存在"));
        }
        if kind == "tablespace" {
            let rows = self
                .client
                .query(
                    "SELECT 'CREATE TABLESPACE ' || quote_ident(spcname) || ' LOCATION ''' || pg_tablespace_location(oid) || ''';' FROM pg_tablespace WHERE spcname = $1",
                    &[&name],
                )
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            return rows
                .first()
                .map(|r| r.get::<_, String>(0))
                .ok_or_else(|| AppError::msg("表空间不存在"));
        }
        if kind == "type" {
            let rows = self
                .client
                .query(
                    "SELECT 'CREATE TYPE ' || quote_ident(n.nspname) || '.' || quote_ident(t.typname) \
                     || ' AS ENUM (' || string_agg(quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder) || ');' \
                     FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
                     JOIN pg_enum e ON e.enumtypid = t.oid \
                     WHERE n.nspname = $1 AND t.typname = $2 \
                     GROUP BY n.nspname, t.typname",
                    &[&db, &name],
                )
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            return rows
                .first()
                .map(|r| r.get::<_, String>(0))
                .ok_or_else(|| AppError::msg("仅支持枚举类型 DDL"));
        }
        let sql = match kind {
            "function" | "procedure" => {
                "SELECT pg_get_functiondef(p.oid) FROM pg_proc p                  JOIN pg_namespace n ON n.oid = p.pronamespace                  WHERE n.nspname = $1 AND p.proname = $2 LIMIT 1"
            }
            "trigger" => {
                "SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t                  JOIN pg_class c ON c.oid = t.tgrelid                  JOIN pg_namespace n ON n.oid = c.relnamespace                  WHERE n.nspname = $1 AND t.tgname = $2 LIMIT 1"
            }
            "view" => {
                "SELECT 'CREATE OR REPLACE VIEW ' || quote_ident($1) || '.' || quote_ident(viewname)                         || ' AS ' || definition FROM pg_views                  WHERE schemaname = $1 AND viewname = $2"
            }
            _ => return self.table_ddl(db, name).await,
        };
        let rows = self
            .client
            .query(sql, &[&db, &name])
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        match rows.first() {
            Some(r) => Ok(r.get::<_, String>(0)),
            None => Err(AppError::msg("对象不存在")),
        }
    }

    async fn table_ddl(&self, db: &str, table: &str) -> Result<String> {
        // PostgreSQL 没有 SHOW CREATE TABLE，按元数据重建
        let cols = self.list_columns(db, table).await?;
        let idxs = self.list_indexes(db, table).await?;
        let d = &POSTGRES_DIALECT;
        let mut defs: Vec<String> = cols
            .iter()
            .map(|c| {
                let mut s = format!("  {} {}", d.quote(&c.name), c.type_name);
                if !c.nullable {
                    s.push_str(" NOT NULL");
                }
                if let Some(def) = &c.default {
                    s.push_str(&format!(" DEFAULT {def}"));
                }
                s
            })
            .collect();
        if let Some(pk) = idxs.iter().find(|i| i.primary) {
            defs.push(format!(
                "  PRIMARY KEY ({})",
                pk.columns
                    .iter()
                    .map(|c| d.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        let mut out = format!(
            "CREATE TABLE {}.{} (\n{}\n);",
            d.quote(db),
            d.quote(table),
            defs.join(",\n")
        );
        for i in idxs.iter().filter(|i| !i.primary) {
            out.push_str(&format!(
                "\n\nCREATE {}INDEX {} ON {}.{} ({});",
                if i.unique { "UNIQUE " } else { "" },
                d.quote(&i.name),
                d.quote(db),
                d.quote(table),
                i.columns
                    .iter()
                    .map(|c| d.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        Ok(out)
    }

    async fn primary_key(&self, db: &str, table: &str) -> Result<Vec<String>> {
        let rows = self
            .client
            .query(
                "SELECT kcu.column_name FROM information_schema.table_constraints tc \
                 JOIN information_schema.key_column_usage kcu \
                   ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema \
                 WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 AND tc.table_name = $2 \
                 ORDER BY kcu.ordinal_position",
                &[&db, &table],
            )
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(rows
            .into_iter()
            .map(|r| r.get::<usize, String>(0))
            .collect())
    }

    async fn close(&self) {}
}

fn columns_of(row: &Row) -> Vec<ColumnMeta> {
    columns_of_slice(row.columns())
}

fn columns_of_slice(cols: &[tokio_postgres::Column]) -> Vec<ColumnMeta> {
    cols.iter()
        .map(|c| ColumnMeta {
            name: c.name().to_string(),
            type_name: c.type_().name().to_string(),
            nullable: true,
        })
        .collect()
}

fn convert_row(row: &Row) -> Vec<CellValue> {
    row.columns()
        .iter()
        .enumerate()
        .map(|(i, c)| convert_value(row, i, c.type_()))
        .collect()
}

fn convert_value(row: &Row, i: usize, ty: &Type) -> CellValue {
    macro_rules! g {
        ($t:ty) => {
            row.try_get::<usize, Option<$t>>(i).ok().flatten()
        };
    }

    match *ty {
        Type::BOOL => g!(bool)
            .map(|v| CellValue::Text(if v { "true".into() } else { "false".into() }))
            .unwrap_or(CellValue::Null),
        Type::INT2 => g!(i16)
            .map(|v| CellValue::Int(v as i64))
            .unwrap_or(CellValue::Null),
        Type::INT4 => g!(i32)
            .map(|v| CellValue::Int(v as i64))
            .unwrap_or(CellValue::Null),
        Type::INT8 => g!(i64).map(CellValue::Int).unwrap_or(CellValue::Null),
        Type::OID => g!(u32)
            .map(|v| CellValue::UInt(v as u64))
            .unwrap_or(CellValue::Null),
        Type::FLOAT4 => g!(f32)
            .map(|v| CellValue::Float(v as f64))
            .unwrap_or(CellValue::Null),
        Type::FLOAT8 => g!(f64).map(CellValue::Float).unwrap_or(CellValue::Null),
        Type::NUMERIC => g!(PgNumeric)
            .map(|v| CellValue::Text(v.0))
            .unwrap_or(CellValue::Null),
        Type::BYTEA => g!(Vec<u8>)
            .map(|b| CellValue::Bytes {
                len: b.len(),
                preview: base64::engine::general_purpose::STANDARD.encode(&b[..b.len().min(48)]),
                raw: b,
            })
            .unwrap_or(CellValue::Null),
        Type::DATE => g!(chrono::NaiveDate)
            .map(|v| CellValue::Date(v.to_string()))
            .unwrap_or(CellValue::Null),
        Type::TIMESTAMP => g!(chrono::NaiveDateTime)
            .map(|v| CellValue::Date(v.to_string()))
            .unwrap_or(CellValue::Null),
        Type::TIMESTAMPTZ => g!(chrono::DateTime<chrono::Utc>)
            .map(|v| CellValue::Date(v.to_rfc3339()))
            .unwrap_or(CellValue::Null),
        Type::TIME => g!(chrono::NaiveTime)
            .map(|v| CellValue::Time(v.to_string()))
            .unwrap_or(CellValue::Null),
        Type::UUID => g!(uuid::Uuid)
            .map(|v| CellValue::Text(v.to_string()))
            .unwrap_or(CellValue::Null),
        Type::JSON | Type::JSONB => g!(serde_json::Value)
            .map(|v| CellValue::Text(v.to_string()))
            .unwrap_or(CellValue::Null),
        _ => match row.try_get::<usize, Option<String>>(i) {
            Ok(v) => v.map(CellValue::Text).unwrap_or(CellValue::Null),
            Err(_) => CellValue::Text(format!("<{}>", ty.name())),
        },
    }
}

// ---------------------------------------------------------------- NUMERIC 解码
//
// tokio-postgres 未内置 NUMERIC 的字符串解码，这里按 PostgreSQL 二进制格式自行解析：
//   int16 ndigits, int16 weight, uint16 sign, uint16 dscale, int16[ndigits] (base 10000)

struct PgNumeric(String);

impl<'a> tokio_postgres::types::FromSql<'a> for PgNumeric {
    fn from_sql(
        _ty: &Type,
        raw: &'a [u8],
    ) -> std::result::Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(PgNumeric(numeric_to_string(raw)))
    }

    fn accepts(ty: &Type) -> bool {
        matches!(*ty, Type::NUMERIC)
    }
}

fn numeric_to_string(raw: &[u8]) -> String {
    if raw.len() < 8 {
        return "0".into();
    }
    let ndigits = i16::from_be_bytes([raw[0], raw[1]]) as usize;
    let weight = i16::from_be_bytes([raw[2], raw[3]]);
    let sign = u16::from_be_bytes([raw[4], raw[5]]);
    let dscale = u16::from_be_bytes([raw[6], raw[7]]) as usize;

    if sign == 0xC000 {
        return "NaN".into();
    }

    let mut digits: Vec<i16> = Vec::with_capacity(ndigits);
    for i in 0..ndigits {
        let off = 8 + i * 2;
        if off + 2 > raw.len() {
            break;
        }
        digits.push(i16::from_be_bytes([raw[off], raw[off + 1]]));
    }

    let mut int_part = String::new();
    if weight < 0 {
        int_part.push('0');
    } else {
        for i in 0..=(weight as usize) {
            let d = digits.get(i).copied().unwrap_or(0);
            if i == 0 {
                int_part.push_str(&d.to_string());
            } else {
                int_part.push_str(&format!("{d:04}"));
            }
        }
    }

    let mut frac = String::new();
    if weight < -1 {
        for _ in 0..(-weight - 1) {
            frac.push_str("0000");
        }
    }
    let mut i = (weight + 1).max(0) as usize;
    while frac.len() < dscale {
        let d = digits.get(i).copied().unwrap_or(0);
        frac.push_str(&format!("{d:04}"));
        i += 1;
    }
    frac.truncate(dscale);

    let mut out = String::new();
    if sign == 0x4000 {
        out.push('-');
    }
    out.push_str(&int_part);
    if dscale > 0 {
        out.push('.');
        out.push_str(&frac);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pg_value_escapes_quotes_and_backslashes() {
        assert_eq!(pg_value("a b"), "'a b'");
        assert_eq!(pg_value("a'b"), "'a\\'b'");
        assert_eq!(pg_value("a\\b"), "'a\\\\b'");
    }
}
