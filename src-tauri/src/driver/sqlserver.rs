//! SQL Server 驱动（tiberius，纯 Rust TDS 协议栈）。

use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use base64::Engine as _;
use futures_util::TryStreamExt;
use tiberius::{
    AuthMethod, Client, ColumnData, ColumnType, Config, EncryptionLevel, QueryItem, QueryStream,
    Row,
};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

use super::dialect::{Dialect, SQLSERVER_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, Connection, DbKind, Driver, ExecSummary,
    ForeignKeyInfo, IndexInfo, PageSink, ProcessRow, TableInfo,
};
use crate::error::{AppError, Result};

type SqlClient = Client<Compat<TcpStream>>;

pub struct SqlServerDriver;

/// 单条查询 / 语句的执行上限。连接超时是另一个值。
const QUERY_TIMEOUT: Duration = Duration::from_secs(300);

fn build_config(cfg: &ConnConfig) -> Config {
    let mut c = Config::new();
    c.host(if cfg.host.trim().is_empty() {
        "localhost"
    } else {
        cfg.host.trim()
    });
    c.port(if cfg.port == 0 { 1433 } else { cfg.port });
    c.database(
        cfg.database
            .as_deref()
            .filter(|d| !d.trim().is_empty())
            .unwrap_or("master"),
    );
    c.authentication(AuthMethod::sql_server(&cfg.username, &cfg.password));
    c.application_name("DB Studio");
    if cfg.ssl {
        c.encryption(EncryptionLevel::Required);
        match cfg.ssl_ca.as_deref().filter(|p| !p.trim().is_empty()) {
            Some(ca) => c.trust_cert_ca(ca),
            None => c.trust_cert(),
        }
    } else {
        c.encryption(EncryptionLevel::NotSupported);
    }
    c
}

async fn connect_client(cfg: &ConnConfig) -> Result<(SqlClient, String)> {
    crate::init_crypto_provider();
    let config = build_config(cfg);
    let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
    let addr = config.get_addr();
    let tcp = tokio::time::timeout(timeout, TcpStream::connect(&addr))
        .await
        .map_err(|_| AppError::msg(format!("SQL Server 连接超时：{addr}")))?
        .map_err(|e| AppError::msg(format!("SQL Server 连接失败：{e}")))?;
    tcp.set_nodelay(true)
        .map_err(|e| AppError::msg(format!("SQL Server 设置 TCP 失败：{e}")))?;
    let mut client = tokio::time::timeout(timeout, Client::connect(config, tcp.compat_write()))
        .await
        .map_err(|_| AppError::msg(format!("SQL Server 登录超时：{addr}")))?
        .map_err(|e| AppError::msg(format!("SQL Server 登录失败：{e}")))?;

    let version = tokio::time::timeout(timeout, async {
        let stream = client
            .simple_query("SELECT @@VERSION AS v")
            .await
            .map_err(|e| AppError::msg(format!("SQL Server 版本查询失败：{e}")))?;
        let row = stream
            .into_row()
            .await
            .map_err(|e| AppError::msg(format!("SQL Server 版本解析失败：{e}")))?;
        Ok::<String, AppError>(match row {
            Some(row) => row
                .get::<&str, _>("v")
                .map(|s| s.lines().next().unwrap_or(s).trim().to_string())
                .unwrap_or_else(|| "SQL Server".into()),
            None => "SQL Server".into(),
        })
    })
    .await
    .map_err(|_| AppError::msg("SQL Server 版本查询超时"))??;
    Ok((client, version))
}

#[async_trait]
impl Driver for SqlServerDriver {
    fn kind(&self) -> DbKind {
        DbKind::SqlServer
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let (client, version) = connect_client(cfg).await?;
        let _ = client.close().await;
        Ok(version)
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn Connection>> {
        let (mut client, version) = connect_client(cfg).await?;
        // 记录当前会话 SPID，取消查询时用另一条连接执行 KILL。
        // SPID 只用于取消查询，读取失败不应阻止连接。
        let spid = match tokio::time::timeout(Duration::from_secs(10), async {
            let stream = client
                .simple_query("SELECT CAST(@@SPID AS INT) AS spid")
                .await
                .map_err(|e| AppError::msg(format!("SQL Server 读取 SPID 失败：{e}")))?;
            let row = stream
                .into_row()
                .await
                .map_err(|e| AppError::msg(format!("SQL Server 解析 SPID 失败：{e}")))?;
            Ok::<i32, AppError>(row.and_then(|r| r.get::<i32, _>("spid")).unwrap_or(0))
        })
        .await
        {
            Ok(Ok(v)) => v,
            _ => 0,
        };
        Ok(Arc::new(SqlServerConnection {
            client: Mutex::new(client),
            version,
            query_timeout: QUERY_TIMEOUT,
            cfg: cfg.clone(),
            spid,
        }))
    }
}

pub struct SqlServerConnection {
    client: Mutex<SqlClient>,
    version: String,
    query_timeout: Duration,
    cfg: ConnConfig,
    spid: i32,
}

#[async_trait]
impl Connection for SqlServerConnection {
    fn kind(&self) -> DbKind {
        DbKind::SqlServer
    }

    fn dialect(&self) -> &'static dyn Dialect {
        &SQLSERVER_DIALECT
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
        let mut client = self.client.lock().await;

        // 单连接，开头切一次库
        if let Some(db) = database.filter(|d| !d.is_empty()) {
            let _ = client
                .simple_query(format!("USE {}", self.dialect().quote(db)))
                .await;
        }

        for (idx, stmt) in stmts.iter().enumerate() {
            if is_query_statement(stmt) {
                let res = tokio::time::timeout(
                    self.query_timeout,
                    stream_statement(&mut client, query_id, idx, stmt, page_size, max_rows, sink),
                )
                .await;
                match res {
                    Ok(Ok(summary)) => {
                        total.rows += summary.rows;
                        total.truncated |= summary.truncated;
                    }
                    Ok(Err(e)) => {
                        sink.failed(&e.to_string());
                        return Err(e);
                    }
                    Err(_) => {
                        let e = AppError::msg("SQL Server 查询超时（5 分钟）");
                        sink.failed(&e.to_string());
                        return Err(e);
                    }
                }
                continue;
            }

            // 非查询语句优先走 execute，能拿到真实 affected 行数。
            match tokio::time::timeout(self.query_timeout, client.execute(stmt.as_str(), &[])).await
            {
                Ok(Ok(res)) => {
                    let affected: u64 = res.rows_affected().iter().sum();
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
                Ok(Err(_)) => {
                    // 有些语句（例如带 OUTPUT 的 DML、EXEC）会返回结果集，
                    // execute 不适用，退回 simple_query 流式读取。
                    let res = tokio::time::timeout(
                        self.query_timeout,
                        stream_statement(
                            &mut client,
                            query_id,
                            idx,
                            stmt,
                            page_size,
                            max_rows,
                            sink,
                        ),
                    )
                    .await;
                    match res {
                        Ok(Ok(summary)) => {
                            total.rows += summary.rows;
                            total.truncated |= summary.truncated;
                        }
                        Ok(Err(e)) => {
                            sink.failed(&e.to_string());
                            return Err(e);
                        }
                        Err(_) => {
                            let e = AppError::msg("SQL Server 查询超时（5 分钟）");
                            sink.failed(&e.to_string());
                            return Err(e);
                        }
                    }
                }
                Err(_) => {
                    let e = AppError::msg("SQL Server 查询超时（5 分钟）");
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
        let mut client = self.client.lock().await;
        tokio::time::timeout(
            self.query_timeout,
            query_rows_client(&mut client, sql, max_rows),
        )
        .await
        .map_err(|_| AppError::msg("SQL Server 查询超时（5 分钟）"))?
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        let mut client = self.client.lock().await;
        tokio::time::timeout(self.query_timeout, exec_client(&mut client, sql))
            .await
            .map_err(|_| AppError::msg("SQL Server 查询超时（5 分钟）"))?
    }

    async fn run_in_transaction(
        &self,
        stmts: &[String],
        rollback: bool,
    ) -> Result<crate::driver::TxOutcome> {
        let mut client = self.client.lock().await;
        let in_transaction = tokio::time::timeout(self.query_timeout, async {
            let stream = client
                .simple_query("BEGIN TRANSACTION")
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            consume(stream).await
        })
        .await
        .map(|r| r.is_ok())
        .unwrap_or(false);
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
            let started = Instant::now();
            let res = tokio::time::timeout(
                self.query_timeout,
                query_rows_client(&mut client, sql, 1000),
            )
            .await;
            match res {
                Ok(Ok((cols, rows))) => steps.push(crate::driver::TxStep {
                    ok: true,
                    error: String::new(),
                    columns: cols.into_iter().map(|c| c.name).collect(),
                    rows,
                    affected: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                }),
                Ok(Err(e)) => steps.push(crate::driver::TxStep {
                    ok: false,
                    error: e.to_string(),
                    columns: Vec::new(),
                    rows: Vec::new(),
                    affected: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                }),
                Err(_) => steps.push(crate::driver::TxStep {
                    ok: false,
                    error: "SQL Server 查询超时（5 分钟）".into(),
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
            let stmt = if rollback {
                "ROLLBACK TRANSACTION"
            } else {
                "COMMIT TRANSACTION"
            };
            match tokio::time::timeout(self.query_timeout, client.simple_query(stmt)).await {
                Ok(Ok(stream)) => {
                    if let Err(e) = consume(stream).await {
                        commit_error = format!("{stmt} 失败：{e}");
                    } else {
                        rolled_back = rollback;
                    }
                }
                Ok(Err(e)) => commit_error = format!("{stmt} 失败：{e}"),
                Err(_) => commit_error = format!("{stmt} 超时"),
            }
        }

        Ok(crate::driver::TxOutcome {
            steps,
            in_transaction,
            rolled_back,
            commit_error,
        })
    }

    async fn cancel(&self, _query_id: &str) -> Result<()> {
        if self.spid <= 0 {
            return Err(AppError::msg("SQL Server 未记录会话 SPID，无法取消"));
        }
        // tiberius 没有公开的取消 API；用一条独立连接执行 KILL <spid>。
        // 注意：SQL Server 的 KILL 会终止整个会话，不只是当前语句。
        let (mut killer, _) = connect_client(&self.cfg).await?;
        let timeout = Duration::from_secs(10);
        let out = {
            let res =
                tokio::time::timeout(timeout, killer.simple_query(format!("KILL {}", self.spid)))
                    .await;
            match res {
                Ok(Ok(stream)) => consume(stream).await,
                Ok(Err(e)) => Err(AppError::msg(format!("SQL Server KILL 失败：{e}"))),
                Err(_) => Err(AppError::msg("SQL Server KILL 超时")),
            }
        };
        let _ = killer.close().await;
        out
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        let (_, rows) = self
            .query_rows(
                "SELECT name FROM sys.databases WHERE database_id > 4 ORDER BY name",
                10_000,
            )
            .await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.into_iter().next().and_then(|v| v.as_text()))
            .collect())
    }

    async fn list_tables(&self, _db: &str) -> Result<Vec<TableInfo>> {
        let (_, rows) = self
            .query_rows(
                "SELECT s.name + '.' + o.name AS full_name, o.type, o.type_desc \
                 FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id \
                 WHERE o.type IN ('U','V','P','FN','IF','TF','TR') AND o.is_ms_shipped = 0 \
                 ORDER BY o.type, full_name",
                100_000,
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| {
                let name = r.first().and_then(|v| v.as_text()).unwrap_or_default();
                let ty = r.get(1).and_then(|v| v.as_text()).unwrap_or_default();
                let kind = match ty.as_str() {
                    "V" => "view",
                    "P" => "procedure",
                    "FN" | "IF" | "TF" => "function",
                    "TR" => "trigger",
                    _ => "table",
                };
                TableInfo {
                    name,
                    kind: kind.into(),
                    rows: None,
                    comment: r.get(2).and_then(|v| v.as_text()),
                    engine: None,
                }
            })
            .collect())
    }

    async fn list_columns(&self, _db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let full = table.replace('\'', "''");
        let sql = format!(
            "SELECT c.name, \
                    t.name + CASE \
                      WHEN t.name IN ('varchar','char','varbinary','binary') THEN \
                        '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(c.max_length AS varchar(10)) END + ')' \
                      WHEN t.name IN ('nvarchar','nchar') THEN \
                        '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(c.max_length / 2 AS varchar(10)) END + ')' \
                      WHEN t.name IN ('decimal','numeric') THEN \
                        '(' + CAST(c.precision AS varchar(10)) + ',' + CAST(c.scale AS varchar(10)) + ')' \
                      WHEN t.name IN ('datetime2','time','datetimeoffset') THEN \
                        '(' + CAST(c.scale AS varchar(10)) + ')' \
                      ELSE '' END AS type_name, \
                    c.is_nullable, \
                    CASE WHEN pk.column_id IS NOT NULL THEN 'PRI' ELSE '' END AS key, \
                    dc.definition, \
                    CASE WHEN ic.column_id IS NOT NULL THEN 'identity' ELSE '' END AS extra, \
                    CAST(ep.value AS nvarchar(max)) AS comment \
             FROM sys.columns c \
             JOIN sys.types t ON c.user_type_id = t.user_type_id \
             LEFT JOIN sys.default_constraints dc \
               ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id \
             LEFT JOIN sys.identity_columns ic \
               ON ic.object_id = c.object_id AND ic.column_id = c.column_id \
             LEFT JOIN ( \
               SELECT ic.object_id, ic.column_id \
               FROM sys.indexes i \
               JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id \
               WHERE i.is_primary_key = 1 \
             ) pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id \
             LEFT JOIN sys.extended_properties ep \
               ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description' \
             WHERE c.object_id = OBJECT_ID(N'{full}') \
             ORDER BY c.column_id"
        );
        let (_, rows) = self.query_rows(&sql, 100_000).await?;
        Ok(rows
            .into_iter()
            .map(|r| ColumnInfo {
                name: r.first().and_then(|v| v.as_text()).unwrap_or_default(),
                type_name: r.get(1).and_then(|v| v.as_text()).unwrap_or_default(),
                nullable: r
                    .get(2)
                    .and_then(|v| v.as_text())
                    .map(|s| s == "1" || s.eq_ignore_ascii_case("true"))
                    .unwrap_or(true),
                key: r.get(3).and_then(|v| v.as_text()).unwrap_or_default(),
                default: r.get(4).and_then(|v| v.as_text()),
                extra: r.get(5).and_then(|v| v.as_text()).unwrap_or_default(),
                comment: r.get(6).and_then(|v| v.as_text()),
            })
            .collect())
    }

    async fn list_indexes(&self, _db: &str, table: &str) -> Result<Vec<IndexInfo>> {
        let full = table.replace('\'', "''");
        let sql = format!(
            "SELECT i.name, c.name, i.is_unique, i.is_primary_key \
             FROM sys.indexes i \
             JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id \
             JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id \
             WHERE i.object_id = OBJECT_ID(N'{full}') AND i.name IS NOT NULL \
             ORDER BY i.name, ic.key_ordinal"
        );
        let (_, rows) = self.query_rows(&sql, 100_000).await?;
        let mut out: Vec<IndexInfo> = Vec::new();
        for r in rows {
            let name = r.first().and_then(|v| v.as_text()).unwrap_or_default();
            let col = r.get(1).and_then(|v| v.as_text()).unwrap_or_default();
            let unique = r
                .get(2)
                .and_then(|v| v.as_text())
                .map(|s| s == "1" || s.eq_ignore_ascii_case("true"))
                .unwrap_or(false);
            let primary = r
                .get(3)
                .and_then(|v| v.as_text())
                .map(|s| s == "1" || s.eq_ignore_ascii_case("true"))
                .unwrap_or(false);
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

    async fn list_foreign_keys(&self, _db: &str) -> Result<Vec<ForeignKeyInfo>> {
        let (_, rows) = self
            .query_rows(
                "SELECT fk.name, tp.name, cp.name, tr.name, cr.name \
                 FROM sys.foreign_keys fk \
                 JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id \
                 JOIN sys.tables tp ON tp.object_id = fk.parent_object_id \
                 JOIN sys.columns cp ON cp.object_id = fkc.parent_object_id AND cp.column_id = fkc.parent_column_id \
                 JOIN sys.tables tr ON tr.object_id = fk.referenced_object_id \
                 JOIN sys.columns cr ON cr.object_id = fkc.referenced_object_id AND cr.column_id = fkc.referenced_column_id",
                100_000,
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| ForeignKeyInfo {
                name: r.first().and_then(|v| v.as_text()).unwrap_or_default(),
                table: r.get(1).and_then(|v| v.as_text()).unwrap_or_default(),
                column: r.get(2).and_then(|v| v.as_text()).unwrap_or_default(),
                ref_table: r.get(3).and_then(|v| v.as_text()).unwrap_or_default(),
                ref_column: r.get(4).and_then(|v| v.as_text()).unwrap_or_default(),
            })
            .collect())
    }

    async fn table_ddl(&self, db: &str, table: &str) -> Result<String> {
        let cols = self.list_columns(db, table).await?;
        let idxs = self.list_indexes(db, table).await?;
        let d = &SQLSERVER_DIALECT;
        let mut defs: Vec<String> = cols
            .iter()
            .map(|c| {
                let mut s = format!("  {} {}", d.quote(&c.name), c.type_name);
                if c.extra.eq_ignore_ascii_case("identity") {
                    s.push_str(" IDENTITY(1,1)");
                }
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
            "CREATE TABLE {} (\n{}\n);",
            d.qualify(db, table),
            defs.join(",\n")
        );
        for i in idxs.iter().filter(|i| !i.primary) {
            out.push_str(&format!(
                "\n\nCREATE {}INDEX {} ON {} ({});",
                if i.unique { "UNIQUE " } else { "" },
                d.quote(&i.name),
                d.qualify(db, table),
                i.columns
                    .iter()
                    .map(|c| d.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        Ok(out)
    }

    async fn object_ddl(&self, db: &str, name: &str, kind: &str) -> Result<String> {
        if kind == "table" {
            return self.table_ddl(db, name).await;
        }
        let full = name.replace('\'', "''");
        let sql = format!("SELECT OBJECT_DEFINITION(OBJECT_ID(N'{full}')) AS ddl");
        let (_, rows) = self.query_rows(&sql, 1).await?;
        match rows
            .first()
            .and_then(|r| r.first())
            .and_then(|v| v.as_text())
        {
            Some(s) if !s.trim().is_empty() => Ok(s),
            _ => Err(AppError::msg("对象不存在或没有可读取的定义")),
        }
    }

    async fn server_processes(&self) -> Result<Vec<ProcessRow>> {
        let (_, rows) = self
            .query_rows(
                "SELECT CAST(s.session_id AS varchar(20)), ISNULL(s.login_name, ''), \
                        ISNULL(s.host_name, ''), ISNULL(DB_NAME(s.database_id), ''), \
                        ISNULL(r.status, 'sleeping'), \
                        ISNULL(CAST(r.total_elapsed_time AS varchar(20)), '0'), \
                        ISNULL(r.wait_type, ''), ISNULL(t.text, '') \
                 FROM sys.dm_exec_sessions s \
                 LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id \
                 OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t \
                 WHERE s.is_user_process = 1 AND s.session_id <> @@SPID \
                 ORDER BY s.session_id",
                10_000,
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| {
                let secs = r.get(5).and_then(|v| v.as_text()).unwrap_or_default();
                ProcessRow {
                    id: r.first().and_then(|v| v.as_text()).unwrap_or_default(),
                    user: r.get(1).and_then(|v| v.as_text()).unwrap_or_default(),
                    host: r.get(2).and_then(|v| v.as_text()).unwrap_or_default(),
                    database: r.get(3).and_then(|v| v.as_text()).unwrap_or_default(),
                    command: r.get(4).and_then(|v| v.as_text()).unwrap_or_default(),
                    time: format!("{secs}ms"),
                    state: r.get(6).and_then(|v| v.as_text()).unwrap_or_default(),
                    info: r.get(7).and_then(|v| v.as_text()).unwrap_or_default(),
                }
            })
            .collect())
    }

    async fn server_kill(&self, id: &str) -> Result<()> {
        if !id.chars().all(|c| c.is_ascii_digit()) {
            return Err(AppError::msg(format!("非法的会话 ID：{id}")));
        }
        self.exec(&format!("KILL {id}")).await?;
        Ok(())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let (_, rows) = self
            .query_rows(
                "SELECT 'version', CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) \
                 UNION ALL SELECT 'edition', CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) \
                 UNION ALL SELECT 'collation', CAST(SERVERPROPERTY('Collation') AS nvarchar(128)) \
                 UNION ALL SELECT 'database', DB_NAME() \
                 UNION ALL SELECT 'user_connections', \
                   CAST((SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process = 1) AS varchar(20))",
                100,
            )
            .await?;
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
            .query_rows(
                "SELECT name, CAST(value_in_use AS nvarchar(256)) \
                 FROM sys.configurations ORDER BY name",
                10_000,
            )
            .await?;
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

    async fn primary_key(&self, _db: &str, table: &str) -> Result<Vec<String>> {
        let full = table.replace('\'', "''");
        let sql = format!(
            "SELECT c.name \
             FROM sys.indexes i \
             JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id \
             JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id \
             WHERE i.object_id = OBJECT_ID(N'{full}') AND i.is_primary_key = 1 \
             ORDER BY ic.key_ordinal"
        );
        let (_, rows) = self.query_rows(&sql, 1000).await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.first().and_then(|v| v.as_text()))
            .collect())
    }

    async fn close(&self) {}
}

fn is_query_statement(sql: &str) -> bool {
    let s = sql.trim_start();
    let first = s
        .split(|c: char| c.is_whitespace() || c == '(')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    matches!(
        first.as_str(),
        "SELECT" | "WITH" | "EXEC" | "EXECUTE" | "DECLARE" | "SHOW" | "DBCC" | "PRINT"
    )
}

async fn consume(mut stream: QueryStream<'_>) -> Result<()> {
    while stream
        .try_next()
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
        .is_some()
    {}
    Ok(())
}

async fn stream_statement(
    client: &mut SqlClient,
    query_id: &str,
    idx: usize,
    stmt: &str,
    page_size: usize,
    max_rows: u64,
    sink: &mut dyn PageSink,
) -> Result<ExecSummary> {
    let mut stream = client
        .simple_query(stmt)
        .await
        .map_err(|e| AppError::msg(e.to_string()))?;
    let mut started = false;
    let mut buf: Vec<Vec<CellValue>> = Vec::with_capacity(page_size.max(1));
    let mut n = 0u64;
    let mut truncated = false;

    while let Some(item) = stream
        .try_next()
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
    {
        match item {
            QueryItem::Metadata(meta) => {
                if !started {
                    let cols = columns_of(meta.columns());
                    sink.started(query_id, idx, stmt, &cols);
                    started = true;
                }
            }
            QueryItem::Row(row) => {
                if !started {
                    let cols = columns_of(row.columns());
                    sink.started(query_id, idx, stmt, &cols);
                    started = true;
                }
                if n >= max_rows {
                    truncated = true;
                    break;
                }
                buf.push(convert_row(&row));
                n += 1;
                if buf.len() >= page_size.max(1) {
                    sink.page(idx, std::mem::take(&mut buf));
                }
            }
        }
    }

    if !started {
        sink.started(query_id, idx, stmt, &[]);
    }
    if !buf.is_empty() {
        sink.page(idx, buf);
    }
    let summary = ExecSummary {
        rows: n,
        affected: 0,
        last_insert_id: 0,
        elapsed_ms: 0,
        truncated,
    };
    sink.finished(idx, &summary);
    Ok(summary)
}

async fn query_rows_client(
    client: &mut SqlClient,
    sql: &str,
    max_rows: u64,
) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
    let mut stream = client
        .simple_query(sql)
        .await
        .map_err(|e| AppError::msg(e.to_string()))?;
    let mut cols: Vec<ColumnMeta> = Vec::new();
    let mut rows: Vec<Vec<CellValue>> = Vec::new();
    while let Some(item) = stream
        .try_next()
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
    {
        match item {
            QueryItem::Metadata(meta) => {
                if cols.is_empty() {
                    cols = columns_of(meta.columns());
                }
            }
            QueryItem::Row(row) => {
                if cols.is_empty() {
                    cols = columns_of(row.columns());
                }
                if rows.len() as u64 >= max_rows {
                    break;
                }
                rows.push(convert_row(&row));
            }
        }
    }
    Ok((cols, rows))
}

async fn exec_client(client: &mut SqlClient, sql: &str) -> Result<u64> {
    match client.execute(sql, &[]).await {
        Ok(res) => Ok(res.rows_affected().iter().sum()),
        Err(_) => {
            let mut stream = client
                .simple_query(sql)
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            let mut n = 0u64;
            while let Some(item) = stream
                .try_next()
                .await
                .map_err(|e| AppError::msg(e.to_string()))?
            {
                if matches!(item, QueryItem::Row(_)) {
                    n += 1;
                }
            }
            Ok(n)
        }
    }
}

fn columns_of(cols: &[tiberius::Column]) -> Vec<ColumnMeta> {
    cols.iter()
        .map(|c| ColumnMeta {
            name: c.name().to_string(),
            type_name: column_type_name(c.column_type()),
            nullable: true,
        })
        .collect()
}

fn column_type_name(t: ColumnType) -> String {
    format!("{t:?}").to_ascii_lowercase()
}

fn convert_row(row: &Row) -> Vec<CellValue> {
    row.cells().map(|(_, data)| convert_data(data)).collect()
}

fn convert_data(data: &ColumnData<'_>) -> CellValue {
    match data {
        ColumnData::U8(v) => v
            .map(|x| CellValue::Int(x as i64))
            .unwrap_or(CellValue::Null),
        ColumnData::I16(v) => v
            .map(|x| CellValue::Int(x as i64))
            .unwrap_or(CellValue::Null),
        ColumnData::I32(v) => v
            .map(|x| CellValue::Int(x as i64))
            .unwrap_or(CellValue::Null),
        ColumnData::I64(v) => v.map(CellValue::Int).unwrap_or(CellValue::Null),
        ColumnData::F32(v) => v
            .map(|x| CellValue::Float(x as f64))
            .unwrap_or(CellValue::Null),
        ColumnData::F64(v) => v.map(CellValue::Float).unwrap_or(CellValue::Null),
        ColumnData::Bit(v) => v
            .map(|x| CellValue::Text(if x { "true" } else { "false" }.into()))
            .unwrap_or(CellValue::Null),
        ColumnData::String(v) => v
            .as_ref()
            .map(|s| CellValue::Text(s.to_string()))
            .unwrap_or(CellValue::Null),
        ColumnData::Guid(v) => v
            .map(|u| CellValue::Text(u.to_string()))
            .unwrap_or(CellValue::Null),
        ColumnData::Binary(v) => v
            .as_ref()
            .map(|b| CellValue::Bytes {
                len: b.len(),
                preview: base64::engine::general_purpose::STANDARD.encode(&b[..b.len().min(48)]),
                raw: b.to_vec(),
            })
            .unwrap_or(CellValue::Null),
        ColumnData::Numeric(v) => v
            .map(|n| CellValue::Text(n.to_string()))
            .unwrap_or(CellValue::Null),
        ColumnData::Xml(v) => v
            .as_ref()
            .map(|x| CellValue::Text(x.as_ref().to_string()))
            .unwrap_or(CellValue::Null),
        ColumnData::DateTime(v) => v
            .map(|d| CellValue::Date(format_datetime(d.days(), d.seconds_fragments())))
            .unwrap_or(CellValue::Null),
        ColumnData::SmallDateTime(v) => v
            .map(|d| CellValue::Date(format_smalldatetime(d.days(), d.seconds_fragments())))
            .unwrap_or(CellValue::Null),
        ColumnData::Time(v) => v
            .map(|t| CellValue::Time(format_time(t.increments(), t.scale())))
            .unwrap_or(CellValue::Null),
        ColumnData::Date(v) => v
            .map(|d| CellValue::Date(format_date(d.days())))
            .unwrap_or(CellValue::Null),
        ColumnData::DateTime2(v) => v
            .map(|d| {
                CellValue::Date(format!(
                    "{} {}",
                    format_date(d.date().days()),
                    format_time(d.time().increments(), d.time().scale())
                ))
            })
            .unwrap_or(CellValue::Null),
        ColumnData::DateTimeOffset(v) => v
            .map(|d| {
                let dt = d.datetime2();
                let off = d.offset();
                let sign = if off < 0 { '-' } else { '+' };
                let off = off.abs();
                CellValue::Date(format!(
                    "{} {} {}{:02}:{:02}",
                    format_date(dt.date().days()),
                    format_time(dt.time().increments(), dt.time().scale()),
                    sign,
                    off / 60,
                    off % 60
                ))
            })
            .unwrap_or(CellValue::Null),
    }
}

fn format_date(days: u32) -> String {
    chrono::NaiveDate::from_ymd_opt(1, 1, 1)
        .and_then(|d| d.checked_add_signed(chrono::Duration::days(days as i64)))
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| format!("<date:{days}>"))
}

fn format_datetime(days: i32, fragments: u32) -> String {
    let date = chrono::NaiveDate::from_ymd_opt(1900, 1, 1)
        .and_then(|d| d.checked_add_signed(chrono::Duration::days(days as i64)));
    let secs = fragments / 300;
    let nanos = (fragments % 300) * 1_000_000_000 / 300;
    match date {
        Some(d) => {
            let t = chrono::NaiveTime::from_num_seconds_from_midnight_opt(secs, nanos)
                .unwrap_or_default();
            format!("{} {}", d.format("%Y-%m-%d"), t.format("%H:%M:%S%.f"))
        }
        None => format!("<datetime:{days}:{fragments}>"),
    }
}

fn format_smalldatetime(days: u16, minutes: u16) -> String {
    let date = chrono::NaiveDate::from_ymd_opt(1900, 1, 1)
        .and_then(|d| d.checked_add_signed(chrono::Duration::days(days as i64)));
    match date {
        Some(d) => {
            let t = chrono::NaiveTime::from_num_seconds_from_midnight_opt(minutes as u32 * 60, 0)
                .unwrap_or_default();
            format!("{} {}", d.format("%Y-%m-%d"), t.format("%H:%M:%S"))
        }
        None => format!("<smalldatetime:{days}:{minutes}>"),
    }
}

fn format_time(increments: u64, scale: u8) -> String {
    let scale = scale.min(9) as u32;
    let per_sec = 10u64.pow(scale);
    let secs = increments / per_sec;
    let frac = increments % per_sec;
    let nanos = frac * 10u64.pow(9 - scale);
    chrono::NaiveTime::from_num_seconds_from_midnight_opt(secs as u32, nanos as u32)
        .map(|t| t.format("%H:%M:%S%.f").to_string())
        .unwrap_or_else(|| format!("<time:{increments}:{scale}>"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn date_formatting() {
        assert_eq!(format_date(0), "0001-01-01");
        // 1900-01-01 是 SQL Server datetime 的起点
        assert_eq!(format_datetime(0, 0), "1900-01-01 00:00:00");
        assert_eq!(format_time(0, 0), "00:00:00");
        assert_eq!(format_time(3600, 0), "01:00:00");
    }

    #[test]
    fn query_statement_detection() {
        assert!(is_query_statement("SELECT 1"));
        assert!(is_query_statement("  with x as (select 1) select * from x"));
        assert!(is_query_statement("EXEC dbo.p"));
        assert!(!is_query_statement("INSERT INTO t VALUES (1)"));
        assert!(!is_query_statement("CREATE TABLE t (id int)"));
    }

    #[test]
    fn column_type_names_are_lowercase() {
        assert_eq!(column_type_name(ColumnType::Int4), "int4");
        assert_eq!(column_type_name(ColumnType::NVarchar), "nvarchar");
    }
}
