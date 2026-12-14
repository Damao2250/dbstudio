//! MySQL / MariaDB 驱动（mysql_async，纯 Rust 协议栈）。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use base64::Engine as _;
use mysql_async::consts::ColumnFlags;
use mysql_async::prelude::Queryable;
use mysql_async::{Column, Opts, OptsBuilder, Pool, Row, SslOpts, Value};

use super::dialect::{Dialect, MYSQL_DIALECT, MYSQL_LEGACY_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, Connection, DbKind, Driver, ExecSummary,
    ForeignKeyInfo, IndexInfo, PageSink, ProcessRow, TableInfo,
};
use crate::error::{AppError, Result};

pub struct MySqlDriver;

/// 单条查询 / 语句的执行上限。连接超时是另一个值。
const QUERY_TIMEOUT: Duration = Duration::from_secs(300);

fn build_opts(cfg: &ConnConfig) -> Opts {
    crate::init_crypto_provider();
    let mut b = OptsBuilder::default()
        .ip_or_hostname(cfg.host.clone())
        .tcp_port(if cfg.port == 0 { 3306 } else { cfg.port })
        .user(Some(cfg.username.clone()))
        .pass(Some(cfg.password.clone()))
        .prefer_socket(false)
        .stmt_cache_size(0);

    if let Some(db) = &cfg.database
        && !db.is_empty()
    {
        b = b.db_name(Some(db.clone()));
    }
    if let Some(cs) = cfg.charset.as_ref().filter(|c| !c.trim().is_empty()) {
        let cs = cs.trim();
        // 字符集名只允许字母数字下划线，避免把用户输入直接拼进 SET NAMES。
        if cs.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            b = b.init(vec![format!("SET NAMES {cs}")]);
        } else {
            tracing::warn!("忽略非法字符集名：{cs}");
        }
    }
    if let Some(opts) = mysql_ssl_opts(cfg) {
        b = b.ssl_opts(Some(opts));
    }
    Opts::from(b)
}

/// 把 SSL 配置翻译成 mysql_async 的 SslOpts。
///
/// 模式语义（对齐 PostgreSQL / Navicat）：
/// - `disable`      不加密
/// - `prefer`       尝试加密，失败回落明文（等价 require + 不校验证书）
/// - `require`      必须加密，但不校验证书
/// - `verify-ca`    加密 + 校验 CA，不校验主机名
/// - `verify-full`  加密 + 校验 CA + 校验主机名
fn mysql_ssl_opts(cfg: &ConnConfig) -> Option<SslOpts> {
    let mode = effective_ssl_mode(cfg);
    if mode == "disable" {
        return None;
    }
    let mut o = SslOpts::default();

    // 自定义 CA
    if let Some(ca) = cfg.ssl_ca.as_ref().filter(|p| !p.trim().is_empty()) {
        o = o.with_root_certs(vec![std::path::PathBuf::from(ca).into()]);
    }
    // 双向 TLS
    if let (Some(cert), Some(key)) = (
        cfg.ssl_cert.as_ref().filter(|p| !p.trim().is_empty()),
        cfg.ssl_key.as_ref().filter(|p| !p.trim().is_empty()),
    ) {
        o = o.with_client_identity(Some(mysql_async::ClientIdentity::new(
            std::path::PathBuf::from(cert).into(),
            std::path::PathBuf::from(key).into(),
        )));
    }

    match mode.as_str() {
        "verify-full" => {
            o = o
                .with_danger_accept_invalid_certs(false)
                .with_danger_skip_domain_validation(false);
        }
        "verify-ca" => {
            // 校验 CA 但不校验主机名
            o = o
                .with_danger_accept_invalid_certs(false)
                .with_danger_skip_domain_validation(true);
        }
        _ => {
            // require / prefer：加密但不校验证书
            o = o.with_danger_accept_invalid_certs(true);
        }
    }
    Some(o)
}

/// 兼容老配置：只有 `ssl: true` 而没有 `ssl_mode` 时按 require 处理
fn effective_ssl_mode(cfg: &ConnConfig) -> String {
    let m = cfg.ssl_mode.trim().to_ascii_lowercase();
    if m.is_empty() {
        return if cfg.ssl {
            "require".into()
        } else {
            "disable".into()
        };
    }
    m
}

#[async_trait]
impl Driver for MySqlDriver {
    fn kind(&self) -> DbKind {
        DbKind::Mysql
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let pool = Pool::new(build_opts(cfg));
        let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
        let mut conn = tokio::time::timeout(timeout, pool.get_conn())
            .await
            .map_err(|_| AppError::msg("MySQL 连接超时"))??;
        let version: Option<String> =
            tokio::time::timeout(timeout, conn.query_first("SELECT VERSION()"))
                .await
                .map_err(|_| AppError::msg("MySQL 版本查询超时"))??;
        // 必须先归还连接，否则 disconnect 会一直等待
        drop(conn);
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), pool.disconnect()).await;
        Ok(version.unwrap_or_else(|| "unknown".into()))
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn Connection>> {
        let pool = Pool::new(build_opts(cfg));
        let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
        let mut conn = tokio::time::timeout(timeout, pool.get_conn())
            .await
            .map_err(|_| AppError::msg("MySQL 连接超时"))??;
        let version: Option<String> =
            tokio::time::timeout(timeout, conn.query_first("SELECT VERSION()"))
                .await
                .map_err(|_| AppError::msg("MySQL 版本查询超时"))??;
        drop(conn);
        Ok(Arc::new(MySqlConnection {
            pool,
            version: version.unwrap_or_else(|| "unknown".into()),
            running: Mutex::new(HashMap::new()),
            query_timeout: QUERY_TIMEOUT,
            legacy_syntax: cfg.legacy_syntax,
        }))
    }
}

pub struct MySqlConnection {
    pool: Pool,
    version: String,
    running: Mutex<HashMap<String, u32>>,
    query_timeout: Duration,
    legacy_syntax: bool,
}

#[async_trait]
impl Connection for MySqlConnection {
    fn kind(&self) -> DbKind {
        DbKind::Mysql
    }

    fn dialect(&self) -> &'static dyn Dialect {
        if self.legacy_syntax {
            &MYSQL_LEGACY_DIALECT
        } else {
            &MYSQL_DIALECT
        }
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
        let stmts = super::sql_split::split(sql);
        if stmts.is_empty() {
            return Err(AppError::msg("没有可执行的 SQL"));
        }

        let mut total = ExecSummary::default();
        for (idx, stmt) in stmts.iter().enumerate() {
            let mut conn = self.pool.get_conn().await?;
            // 每条语句都是池里不同的物理连接，库上下文必须逐条设置，
            // 否则 `SELECT * FROM t`（不带库名）会报 No database selected。
            if let Some(db) = database.filter(|d| !d.is_empty()) {
                conn.query_drop(format!("USE {}", self.dialect().quote(db)))
                    .await?;
            }
            self.running
                .lock()
                .unwrap()
                .insert(query_id.to_string(), conn.id());

            let res = match tokio::time::timeout(
                self.query_timeout,
                self.run_one(&mut conn, query_id, idx, stmt, page_size, max_rows, sink),
            )
            .await
            {
                Ok(r) => r,
                Err(_) => Err(AppError::msg("MySQL 查询超时（5 分钟）")),
            };

            self.running.lock().unwrap().remove(query_id);
            drop(conn);

            match res {
                Ok(s) => {
                    total.rows += s.rows;
                    total.affected += s.affected;
                    if s.last_insert_id > 0 {
                        total.last_insert_id = s.last_insert_id;
                    }
                    total.truncated |= s.truncated;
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
        tokio::time::timeout(self.query_timeout, async {
            let mut conn = self.pool.get_conn().await?;
            let mut result = conn.query_iter(sql).await?;
            let cols = columns_of(&result);
            let mut rows = Vec::new();
            while let Some(row) = result.next().await? {
                if rows.len() as u64 >= max_rows {
                    break;
                }
                rows.push(convert_row(&row, &cols));
            }
            Ok::<_, AppError>((cols, rows))
        })
        .await
        .map_err(|_| AppError::msg("MySQL 查询超时（5 分钟）"))?
    }

    async fn write_atomic(&self, mut batch: super::atomic::WriteBatch) -> Result<u64> {
        use super::atomic::{checked, commit_error, rolled_back};
        let mut conn = self.pool.get_conn().await?;
        let mut tx = conn
            .start_transaction(mysql_async::TxOpts::default())
            .await?;
        let result: Result<u64> = async {
            // 先取得表的元数据锁，再检查引擎，拒绝无法回滚的表。
            let table = self.dialect().qualify(&batch.database, &batch.table);
            tx.query_drop(format!("SELECT 1 FROM {table} LIMIT 0")).await?;
            let engine: Option<String> = tx.exec_first(
                "SELECT COALESCE(ENGINE,'') FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
                (batch.database.clone(), batch.table.clone()),
            ).await?;
            if !engine.is_some_and(|s| s.eq_ignore_ascii_case("InnoDB")) {
                return Err(AppError::msg("事务批量写入仅支持 InnoDB 表"));
            }
            let mut total = 0;
            while let Some((expected, sql)) = batch.next_write()? {
                tokio::time::timeout(self.query_timeout, tx.query_drop(sql)).await
                    .map_err(|_| AppError::msg("事务写入超时"))??;
                total += checked(expected, tx.affected_rows())?;
            }
            batch.check_count(total)?;
            Ok(total)
        }.await;
        match result {
            Ok(n) => tx.commit().await.map(|_| n).map_err(commit_error),
            Err(error) => Err(rolled_back(error, tx.rollback().await)),
        }
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        tokio::time::timeout(self.query_timeout, async {
            let mut conn = self.pool.get_conn().await?;
            conn.query_drop(sql).await?;
            Ok::<u64, AppError>(conn.affected_rows())
        })
        .await
        .map_err(|_| AppError::msg("MySQL 查询超时（5 分钟）"))?
    }

    /// 同一个物理连接上顺序执行整个脚本。
    ///
    /// 还原备份必须走这里：脚本里的 `USE db` 只对当前连接有效，
    /// 逐条 `exec` 每次从池里拿新连接，`USE` 等于没执行。
    async fn run_script(
        &self,
        stmts: &[String],
        continue_on_error: bool,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Vec<super::ScriptStep> {
        let mut out = Vec::with_capacity(stmts.len());
        if stmts.is_empty() || cancel.load(std::sync::atomic::Ordering::Relaxed) {
            return out;
        }
        let mut conn = match self.pool.get_conn().await {
            Ok(c) => c,
            Err(e) => {
                return vec![super::ScriptStep {
                    started_ms: chrono::Utc::now().timestamp_millis(),
                    elapsed_ms: 0,
                    result: Err(AppError::msg(e.to_string())),
                }];
            }
        };
        for s in stmts {
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            let step = super::ScriptStep::run(async {
                conn.query_drop(s)
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))?;
                Ok(conn.affected_rows())
            })
            .await;
            let stop = !continue_on_error && step.result.is_err();
            out.push(step);
            if stop {
                break;
            }
        }
        out
    }

    /// 在**同一个物理连接**上跑一串语句，最后统一提交或回滚。
    ///
    /// 两个必须注意的点：
    /// 1. 必须用单个 conn：连接池每次 `get_conn` 可能给不同连接，
    ///    那样 BEGIN / ROLLBACK 就不在同一个事务里，回滚是假的。
    /// 2. 每条语句的 `QueryResult` 必须 `drop_result()` 排空。
    ///    `CALL proc()` 会返回多个结果集，只读第一个就发 COMMIT，
    ///    连接上还有未读的结果集，COMMIT 会失败 —— 事务永远不提交，
    ///    数据看起来「丢了」。
    async fn run_in_transaction(
        &self,
        stmts: &[String],
        rollback: bool,
    ) -> Result<crate::driver::TxOutcome> {
        let mut conn = self.pool.get_conn().await?;

        // 开事务；开不了就退化成逐条执行，并如实报告 in_transaction = false
        let in_transaction =
            tokio::time::timeout(self.query_timeout, conn.query_drop("START TRANSACTION"))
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
            let started = std::time::Instant::now();
            let step = tokio::time::timeout(self.query_timeout, async {
                match conn.query_iter(sql.as_str()).await {
                    Ok(mut result) => {
                        let cols = columns_of(&result);
                        let mut rows = Vec::new();
                        let mut err = String::new();
                        loop {
                            match result.next().await {
                                Ok(Some(row)) => {
                                    if rows.len() < 1000 {
                                        rows.push(convert_row(&row, &cols));
                                    }
                                }
                                Ok(None) => break,
                                Err(e2) => {
                                    err = e2.to_string();
                                    break;
                                }
                            }
                        }
                        // 排空剩余结果集，否则后面的 COMMIT / ROLLBACK 会失败
                        if err.is_empty()
                            && let Err(e2) = result.drop_result().await
                        {
                            err = e2.to_string();
                        }
                        crate::driver::TxStep {
                            ok: err.is_empty(),
                            error: err,
                            columns: cols.iter().map(|c| c.name.clone()).collect(),
                            rows,
                            affected: 0,
                            elapsed_ms: started.elapsed().as_millis() as u64,
                        }
                    }
                    Err(e2) => crate::driver::TxStep {
                        ok: false,
                        error: e2.to_string(),
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected: 0,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                    },
                }
            })
            .await;
            steps.push(match step {
                Ok(s) => s,
                Err(_) => crate::driver::TxStep {
                    ok: false,
                    error: "MySQL 查询超时（5 分钟）".into(),
                    columns: Vec::new(),
                    rows: Vec::new(),
                    affected: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                },
            });
            if steps.last().is_some_and(|step| !step.ok) {
                break;
            }
        }

        let rollback = rollback || steps.iter().any(|step| !step.ok);
        let mut rolled_back = false;
        let mut commit_error = String::new();
        if in_transaction {
            let stmt = if rollback { "ROLLBACK" } else { "COMMIT" };
            match tokio::time::timeout(self.query_timeout, conn.query_drop(stmt)).await {
                Ok(Ok(())) => rolled_back = rollback,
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

    async fn cancel(&self, query_id: &str) -> Result<()> {
        let conn_id = self.running.lock().unwrap().get(query_id).copied();
        if let Some(id) = conn_id
            && let Ok(mut c) = self.pool.get_conn().await
        {
            let _ = c.query_drop(format!("KILL QUERY {id}")).await;
        }
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        let mut conn = self.pool.get_conn().await?;
        Ok(conn.query("SHOW DATABASES").await?)
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let mut conn = self.pool.get_conn().await?;
        let mut out: Vec<TableInfo> = Vec::new();

        // 表 / 视图（ENGINE 只有表才有，视图为 NULL）
        let sql = "SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, TABLE_COMMENT, ENGINE                    FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?                    ORDER BY TABLE_TYPE, TABLE_NAME";
        let rows: Vec<(String, String, Option<u64>, Option<String>, Option<String>)> =
            conn.exec(sql, (db,)).await?;
        out.extend(
            rows.into_iter()
                .map(|(name, ty, n, comment, engine)| TableInfo {
                    name,
                    kind: if ty.contains("VIEW") {
                        "view".into()
                    } else {
                        "table".into()
                    },
                    rows: n,
                    comment: comment.filter(|c| !c.is_empty()),
                    engine: engine.filter(|c| !c.is_empty()),
                }),
        );

        // 函数 / 存储过程
        let sql = "SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_COMMENT                    FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?                    ORDER BY ROUTINE_TYPE, ROUTINE_NAME";
        let rows: Vec<(String, String, Option<String>)> = conn.exec(sql, (db,)).await?;
        out.extend(rows.into_iter().map(|(name, ty, comment)| TableInfo {
            name,
            kind: if ty.eq_ignore_ascii_case("FUNCTION") {
                "function".into()
            } else {
                "procedure".into()
            },
            rows: None,
            comment: comment.filter(|c| !c.is_empty()),
            engine: None,
        }));

        // 触发器
        let sql = "SELECT TRIGGER_NAME, EVENT_MANIPULATION, EVENT_OBJECT_TABLE                    FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?                    ORDER BY TRIGGER_NAME";
        let rows: Vec<(String, String, String)> = conn.exec(sql, (db,)).await?;
        out.extend(rows.into_iter().map(|(name, ev, tbl)| TableInfo {
            name,
            kind: "trigger".into(),
            rows: None,
            comment: Some(format!("{ev} ON {tbl}")),
            engine: None,
        }));

        // 事件
        let sql = "SELECT EVENT_NAME, EVENT_COMMENT FROM information_schema.EVENTS                    WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME";
        let rows: Vec<(String, Option<String>)> = conn.exec(sql, (db,)).await?;
        out.extend(rows.into_iter().map(|(name, comment)| TableInfo {
            name,
            kind: "event".into(),
            rows: None,
            comment: comment.filter(|c| !c.is_empty()),
            engine: None,
        }));

        Ok(out)
    }

    /// 表空间（懒加载）。
    ///
    /// 用 `INFORMATION_SCHEMA.TABLESPACES`（只列通用表空间）而不是
    /// `INNODB_TABLESPACES`：后者每张 InnoDB 表都有一行，5000 张表时
    /// 单次查询要 18~21 秒；前者实测 ~460ms。
    ///
    /// MySQL 5.7 没有 TABLESPACES 视图，会报错，这里静默返回空。
    async fn list_tablespaces(&self, _db: &str) -> Result<Vec<TableInfo>> {
        let mut conn = self.pool.get_conn().await?;
        let sql = "SELECT TABLESPACE_NAME FROM information_schema.TABLESPACES \
                   ORDER BY TABLESPACE_NAME";
        let rows: Vec<(String,)> = conn.exec(sql, ()).await.unwrap_or_default();
        Ok(rows
            .into_iter()
            .map(|(name,)| TableInfo {
                name,
                kind: "tablespace".into(),
                rows: None,
                comment: None,
                engine: None,
            })
            .collect())
    }

    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let mut conn = self.pool.get_conn().await?;
        let sql = "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, \
                   EXTRA, COLUMN_COMMENT FROM information_schema.COLUMNS \
                   WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION";
        let rows: Vec<(
            String,
            String,
            String,
            String,
            Option<String>,
            String,
            String,
        )> = conn.exec(sql, (db, table)).await?;
        Ok(rows
            .into_iter()
            .map(
                |(name, ty, nullable, key, default, extra, comment)| ColumnInfo {
                    name,
                    type_name: ty,
                    nullable: nullable.eq_ignore_ascii_case("YES"),
                    key,
                    default,
                    extra,
                    comment: if comment.is_empty() {
                        None
                    } else {
                        Some(comment)
                    },
                },
            )
            .collect())
    }

    async fn list_indexes(&self, db: &str, table: &str) -> Result<Vec<IndexInfo>> {
        let mut conn = self.pool.get_conn().await?;
        let sql = "SELECT INDEX_NAME, COLUMN_NAME, NON_UNIQUE FROM information_schema.STATISTICS \
                   WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY INDEX_NAME, SEQ_IN_INDEX";
        let rows: Vec<(String, Option<String>, i64)> = conn.exec(sql, (db, table)).await?;
        let mut map: Vec<IndexInfo> = Vec::new();
        for (name, col, non_unique) in rows {
            let primary = name == "PRIMARY";
            match map.iter_mut().find(|i| i.name == name) {
                Some(i) => {
                    if let Some(c) = col {
                        i.columns.push(c);
                    }
                }
                None => map.push(IndexInfo {
                    name,
                    columns: col.into_iter().collect(),
                    unique: non_unique == 0,
                    primary,
                }),
            }
        }
        Ok(map)
    }

    async fn list_foreign_keys(&self, db: &str) -> Result<Vec<ForeignKeyInfo>> {
        let mut conn = self.pool.get_conn().await?;
        let sql = "SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, \
                   REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME \
                   FROM information_schema.KEY_COLUMN_USAGE \
                   WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL \
                   ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION";
        let rows: Vec<(String, String, String, String, String)> = conn.exec(sql, (db,)).await?;
        Ok(rows
            .into_iter()
            .map(
                |(name, table, column, ref_table, ref_column)| ForeignKeyInfo {
                    name,
                    table,
                    column,
                    ref_table,
                    ref_column,
                },
            )
            .collect())
    }

    async fn table_ddl(&self, db: &str, table: &str) -> Result<String> {
        let mut conn = self.pool.get_conn().await?;
        let sql = format!(
            "SHOW CREATE TABLE `{}`.`{}`",
            db.replace('`', "``"),
            table.replace('`', "``")
        );
        let row: Option<Row> = conn.query_first(sql).await?;
        match row {
            Some(r) => Ok(r.get::<String, usize>(1).unwrap_or_default()),
            None => Err(AppError::msg("对象不存在")),
        }
    }

    async fn server_processes(&self) -> Result<Vec<ProcessRow>> {
        let mut conn = self.pool.get_conn().await?;
        let sql = "SELECT ID, USER, HOST, IFNULL(DB,''), COMMAND, TIME,                           IFNULL(STATE,''), IFNULL(INFO,'')                    FROM information_schema.PROCESSLIST ORDER BY ID";
        let rows: Vec<(u64, String, String, String, String, i64, String, String)> =
            conn.exec(sql, ()).await?;
        Ok(rows
            .into_iter()
            .map(|(id, user, host, db, cmd, time, state, info)| ProcessRow {
                id: id.to_string(),
                user,
                host,
                database: db,
                command: cmd,
                time: format!("{time}s"),
                state,
                info,
            })
            .collect())
    }

    async fn server_kill(&self, id: &str) -> Result<()> {
        // ID 来自服务器，这里仍做一次数字校验，避免拼进 SQL
        let n: u64 = id
            .trim()
            .parse()
            .map_err(|_| AppError::msg(format!("非法的会话 ID：{id}")))?;
        self.exec(&format!("KILL {n}")).await?;
        Ok(())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let mut conn = self.pool.get_conn().await?;
        let rows: Vec<(String, String)> = conn.exec("SHOW GLOBAL STATUS", ()).await?;
        Ok(rows)
    }

    async fn server_variables(&self) -> Result<Vec<(String, String)>> {
        let mut conn = self.pool.get_conn().await?;
        let rows: Vec<(String, String)> = conn.exec("SHOW GLOBAL VARIABLES", ()).await?;
        Ok(rows)
    }

    async fn object_ddl(&self, db: &str, name: &str, kind: &str) -> Result<String> {
        let kw = match kind {
            "function" => "FUNCTION",
            "procedure" => "PROCEDURE",
            "trigger" => "TRIGGER",
            "event" => "EVENT",
            "view" => "VIEW",
            _ => return self.table_ddl(db, name).await,
        };
        let mut conn = self.pool.get_conn().await?;
        let q = |s: &str| s.replace('`', "``");
        let sql = format!("SHOW CREATE {kw} `{}`.`{}`", q(db), q(name));
        let row: Option<Row> = conn.query_first(sql).await?;
        match row {
            Some(r) => {
                // SHOW CREATE 返回多列（如 Function / sql_mode / Create Function / …），
                // 必须按列名挑出 DDL 那一列，不能靠长度猜。
                let names: Vec<String> = r
                    .columns_ref()
                    .iter()
                    .map(|c| c.name_str().to_string())
                    .collect();
                // 各对象的 DDL 列名不一样：
                //   TABLE/VIEW/FUNCTION/PROCEDURE/EVENT → "Create Xxx"
                //   TRIGGER → "SQL Original Statement"
                let idx = names
                    .iter()
                    .position(|n| n.to_ascii_lowercase().starts_with("create "))
                    .or_else(|| {
                        names
                            .iter()
                            .position(|n| n.eq_ignore_ascii_case("SQL Original Statement"))
                    });
                match idx.and_then(|i| r.get_opt::<String, usize>(i)) {
                    Some(Ok(v)) if !v.is_empty() => Ok(v),
                    _ => Err(AppError::msg("对象不存在")),
                }
            }
            None => Err(AppError::msg("对象不存在")),
        }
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

    async fn close(&self) {
        let pool = self.pool.clone();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), pool.disconnect()).await;
    }
}

impl MySqlConnection {
    #[allow(clippy::too_many_arguments)]
    async fn run_one(
        &self,
        conn: &mut mysql_async::Conn,
        query_id: &str,
        idx: usize,
        sql: &str,
        page_size: usize,
        max_rows: u64,
        sink: &mut dyn PageSink,
    ) -> Result<ExecSummary> {
        let mut result = conn.query_iter(sql).await?;
        let cols = columns_of(&result);
        sink.started(query_id, idx, sql, &cols);

        let mut summary = ExecSummary::default();
        let mut buf: Vec<Vec<CellValue>> = Vec::with_capacity(page_size.clamp(1, 4096));

        while let Some(row) = result.next().await? {
            summary.rows += 1;
            buf.push(convert_row(&row, &cols));
            if buf.len() >= page_size {
                sink.page(idx, std::mem::take(&mut buf));
            }
            if summary.rows >= max_rows {
                summary.truncated = true;
                break;
            }
        }
        if !buf.is_empty() {
            sink.page(idx, buf);
        }

        summary.affected = result.affected_rows();
        summary.last_insert_id = result.last_insert_id().unwrap_or(0);
        sink.finished(idx, &summary);
        Ok(summary)
    }
}

fn columns_of<P: mysql_async::prelude::Protocol>(
    result: &mysql_async::QueryResult<'_, '_, P>,
) -> Vec<ColumnMeta> {
    result
        .columns_ref()
        .iter()
        .map(|c: &Column| ColumnMeta {
            name: c.name_str().to_string(),
            type_name: friendly_type(c),
            nullable: !c.flags().contains(ColumnFlags::NOT_NULL_FLAG),
        })
        .collect()
}

/// 把 `ColumnType` 的 Debug 名（`MYSQL_TYPE_LONG`）归一成小写类型名。
///
/// 关键点：MySQL 里 TEXT 与 BLOB 的 `column_type()` 都是 `MYSQL_TYPE_BLOB`，
/// 只能靠字符集区分（binary charset = 63）。
fn friendly_type(c: &Column) -> String {
    let raw = format!("{:?}", c.column_type());
    let base = raw
        .strip_prefix("MYSQL_TYPE_")
        .unwrap_or(&raw)
        .to_ascii_lowercase();
    let binary = c.character_set() == 63;
    let mapped = match (base.as_str(), binary) {
        // 字符串 / 二进制：TEXT 与 BLOB 共用 column_type，靠字符集区分
        ("blob", true) => "blob",
        ("tiny_blob", true) => "tinyblob",
        ("medium_blob", true) => "mediumblob",
        ("long_blob", true) => "longblob",
        ("var_string", true) | ("varchar", true) => "varbinary",
        ("string", true) => "binary",
        ("blob", false) => "text",
        ("tiny_blob", false) => "tinytext",
        ("medium_blob", false) => "mediumtext",
        ("long_blob", false) => "longtext",
        ("var_string", false) => "varchar",
        ("string", false) => "char",
        // 数值：还原成 SQL 里能看懂的类型名
        ("tiny", _) => "tinyint",
        ("short", _) => "smallint",
        ("int24", _) => "mediumint",
        ("long", _) => "int",
        ("longlong", _) => "bigint",
        ("newdecimal", _) | ("decimal", _) => "decimal",
        ("float", _) => "float",
        ("double", _) => "double",
        // 时间
        ("timestamp", _) | ("timestamp2", _) => "timestamp",
        ("datetime", _) | ("datetime2", _) => "datetime",
        ("date", _) | ("newdate", _) => "date",
        ("time", _) | ("time2", _) => "time",
        ("year", _) => "year",
        (other, _) => other,
    };
    mapped.to_string()
}

/// 二进制列（需要按字节处理，不能当 UTF-8 文本）
fn is_binary_type(t: &str) -> bool {
    matches!(
        t.to_ascii_lowercase().as_str(),
        "blob"
            | "tinyblob"
            | "mediumblob"
            | "longblob"
            | "varbinary"
            | "binary"
            | "geometry"
            | "bit"
    )
}

fn is_int_type(t: &str) -> bool {
    matches!(
        t.to_ascii_lowercase().as_str(),
        "tinyint" | "smallint" | "mediumint" | "int" | "integer" | "bigint" | "year"
    )
}

fn is_uint_type(t: &str) -> bool {
    t.to_ascii_lowercase().contains("unsigned")
}

/// 只有浮点类型才转 f64。DECIMAL / NUMERIC 必须保留原始字符串，
/// 否则 `100.00` 会变成 `100`，金额精度丢失。
fn is_float_type(t: &str) -> bool {
    matches!(t.to_ascii_lowercase().as_str(), "float" | "double" | "real")
}

fn convert_row(row: &Row, cols: &[ColumnMeta]) -> Vec<CellValue> {
    (0..cols.len())
        .map(|i| convert_value(row.as_ref(i), &cols[i].type_name))
        .collect()
}

fn convert_value(v: Option<&Value>, type_name: &str) -> CellValue {
    match v {
        None | Some(Value::NULL) => CellValue::Null,
        Some(Value::Int(i)) => CellValue::Int(*i),
        Some(Value::UInt(u)) => CellValue::UInt(*u),
        Some(Value::Float(f)) => CellValue::Float(*f as f64),
        Some(Value::Double(d)) => CellValue::Float(*d),
        Some(Value::Bytes(b)) => {
            if is_binary_type(type_name) {
                return CellValue::Bytes {
                    len: b.len(),
                    preview: base64::engine::general_purpose::STANDARD
                        .encode(&b[..b.len().min(48)]),
                    raw: b.clone(),
                };
            }
            // 文本协议下数值也走 Bytes，尽量还原成数字，避免备份出 `'1'` 这种字面量
            if let Ok(text) = std::str::from_utf8(b) {
                let t = text.trim();
                if is_int_type(type_name) {
                    if is_uint_type(type_name)
                        && let Ok(u) = t.parse::<u64>()
                    {
                        return CellValue::UInt(u);
                    }
                    if let Ok(i) = t.parse::<i64>() {
                        return CellValue::Int(i);
                    }
                } else if is_float_type(type_name)
                    && let Ok(f) = t.parse::<f64>()
                {
                    return CellValue::Float(f);
                }
            }
            CellValue::Text(String::from_utf8_lossy(b).into_owned())
        }
        Some(Value::Date(y, mo, d, h, mi, s, us)) => {
            if *h == 0 && *mi == 0 && *s == 0 && *us == 0 {
                CellValue::Date(format!("{y:04}-{mo:02}-{d:02}"))
            } else {
                CellValue::Date(format!(
                    "{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}.{us:06}"
                ))
            }
        }
        Some(Value::Time(neg, days, h, m, s, us)) => {
            let total_h = *days as u64 * 24 + *h as u64;
            CellValue::Time(format!(
                "{}{total_h:02}:{m:02}:{s:02}.{us:06}",
                if *neg { "-" } else { "" }
            ))
        }
    }
}
