//! Redis 驱动（redis-rs，异步 multiplexed 连接）。
//!
//! Redis 没有 SQL，这里把「一行一条 Redis 命令」当作查询语言：
//! `GET foo`、`HGETALL user:1`、`KEYS *`、`INFO` 都可以直接在查询编辑器里执行。
//! 数据浏览器生成的 `SELECT * FROM key` / `SELECT COUNT(*) FROM key` 会被翻译成
//! 对应类型的 `GET` / `HGETALL` / `LRANGE` / `SMEMBERS` / `ZRANGE` / `XLEN`。

use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use redis::aio::MultiplexedConnection;
use redis::{AsyncConnectionConfig, Value};
use tokio::sync::Mutex;

use super::dialect::{Dialect, REDIS_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, Connection, DbKind, Driver, ExecSummary,
    ForeignKeyInfo, IndexInfo, PageSink, ProcessRow, RedisKeyDetail, RedisKeyMeta, RedisScanPage,
    TableInfo,
};
use crate::error::{AppError, Result};

pub struct RedisDriver;

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn redis_url(cfg: &ConnConfig) -> String {
    let scheme = if cfg.ssl { "rediss" } else { "redis" };
    let raw_host = if cfg.host.trim().is_empty() {
        "127.0.0.1"
    } else {
        cfg.host.trim()
    };
    // IPv6 字面量在 URL 里必须加方括号，否则 `::1:6379` 会被解析错。
    let host = if raw_host.contains(':') && !raw_host.starts_with('[') {
        format!("[{raw_host}]")
    } else {
        raw_host.to_string()
    };
    let port = if cfg.port == 0 { 6379 } else { cfg.port };
    let db = cfg
        .database
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .unwrap_or("0");
    let auth = if !cfg.username.is_empty() {
        format!("{}:{}@", enc(&cfg.username), enc(&cfg.password))
    } else if !cfg.password.is_empty() {
        format!(":{}@", enc(&cfg.password))
    } else {
        String::new()
    };
    format!("{scheme}://{auth}{host}:{port}/{db}")
}

/// 解析 `sentinel://h1:26379,h2:26379/master` 形式的哨兵地址。
fn parse_sentinel(host: &str) -> Option<(Vec<String>, String)> {
    let rest = host.strip_prefix("sentinel://")?;
    let (nodes, master) = rest.rsplit_once('/')?;
    let nodes = nodes
        .split(',')
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| {
            if n.contains("://") {
                n.to_string()
            } else {
                format!("redis://{n}")
            }
        })
        .collect::<Vec<_>>();
    if nodes.is_empty() || master.trim().is_empty() {
        return None;
    }
    Some((nodes, master.trim().to_string()))
}

async fn connect_client(
    cfg: &ConnConfig,
) -> Result<(redis::Client, MultiplexedConnection, String, i64)> {
    crate::init_crypto_provider();
    let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
    let config = AsyncConnectionConfig::new()
        .set_connection_timeout(timeout)
        .set_response_timeout(timeout.max(Duration::from_secs(30)));

    let client = if let Some((nodes, master)) = parse_sentinel(&cfg.host) {
        let mut sentinel = redis::sentinel::Sentinel::build(nodes)
            .map_err(|e| AppError::msg(format!("Redis 哨兵地址无效：{e}")))?;
        let db = cfg
            .database
            .as_deref()
            .and_then(|d| d.trim().parse::<i64>().ok())
            .unwrap_or(0);
        let info = redis::sentinel::SentinelNodeConnectionInfo {
            tls_mode: if cfg.ssl {
                Some(redis::TlsMode::Insecure)
            } else {
                None
            },
            redis_connection_info: Some(redis::RedisConnectionInfo {
                db,
                username: if cfg.username.is_empty() {
                    None
                } else {
                    Some(cfg.username.clone())
                },
                password: if cfg.password.is_empty() {
                    None
                } else {
                    Some(cfg.password.clone())
                },
                protocol: redis::ProtocolVersion::RESP2,
            }),
        };
        sentinel
            .async_master_for(&master, Some(&info))
            .await
            .map_err(|e| AppError::msg(format!("Redis 哨兵发现主节点失败：{e}")))?
    } else {
        redis::Client::open(redis_url(cfg))
            .map_err(|e| AppError::msg(format!("Redis 连接串无效：{e}")))?
    };

    let mut conn = client
        .get_multiplexed_async_connection_with_config(&config)
        .await
        .map_err(|e| AppError::msg(format!("Redis 连接失败：{e}")))?;
    let info: String = redis::cmd("INFO")
        .arg("server")
        .query_async(&mut conn)
        .await
        .map_err(|e| AppError::msg(format!("Redis INFO 失败：{e}")))?;
    let version = info
        .lines()
        .find_map(|l| l.strip_prefix("redis_version:"))
        .map(|s| format!("Redis {s}"))
        .unwrap_or_else(|| "Redis".into());
    let client_id: i64 = redis::cmd("CLIENT")
        .arg("ID")
        .query_async(&mut conn)
        .await
        .unwrap_or(0);
    Ok((client, conn, version, client_id))
}

#[async_trait]
impl Driver for RedisDriver {
    fn kind(&self) -> DbKind {
        DbKind::Redis
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let (_client, mut conn, version, _) = connect_client(cfg).await?;
        let pong: String = redis::cmd("PING")
            .query_async(&mut conn)
            .await
            .map_err(|e| AppError::msg(format!("Redis PING 失败：{e}")))?;
        if !pong.eq_ignore_ascii_case("PONG") {
            return Err(AppError::msg(format!("Redis 返回异常：{pong}")));
        }
        Ok(version)
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn Connection>> {
        let (client, conn, version, client_id) = connect_client(cfg).await?;
        Ok(Arc::new(RedisConnection {
            client,
            conn: Mutex::new(conn),
            version,
            client_id,
        }))
    }
}

pub struct RedisConnection {
    client: redis::Client,
    conn: Mutex<MultiplexedConnection>,
    version: String,
    /// CLIENT ID，用于 CLIENT UNBLOCK 取消阻塞命令
    client_id: i64,
}

#[async_trait]
impl Connection for RedisConnection {
    fn kind(&self) -> DbKind {
        DbKind::Redis
    }

    fn dialect(&self) -> &'static dyn Dialect {
        &REDIS_DIALECT
    }

    fn server_version(&self) -> String {
        self.version.clone()
    }

    async fn execute(
        &self,
        query_id: &str,
        sql: &str,
        // Redis 的库是数字索引，由 SELECT 命令切换，不走这里
        _database: Option<&str>,
        page_size: usize,
        max_rows: u64,
        sink: &mut dyn PageSink,
    ) -> Result<ExecSummary> {
        let started = Instant::now();
        let commands = self.dialect().split_statements(sql);
        if commands.is_empty() {
            return Err(AppError::msg("没有可执行的 Redis 命令"));
        }
        let mut total = ExecSummary::default();
        let mut conn = self.conn.lock().await;
        let mut in_multi = false;

        for (idx, command) in commands.iter().enumerate() {
            let (args, limit, offset, _) = match translate_query(command) {
                Ok(v) => v,
                Err(e) => {
                    if in_multi {
                        let _ = run_command(&mut conn, &["DISCARD".into()]).await;
                    }
                    return Err(e);
                }
            };
            if args.is_empty() {
                continue;
            }
            let (value, _) = match resolve_query(&mut conn, &args, limit, offset).await {
                Ok(v) => v,
                Err(e) => {
                    // 不能让连接停在 MULTI 状态，否则后续命令会被静默入队。
                    if in_multi {
                        let _ = run_command(&mut conn, &["DISCARD".into()]).await;
                    }
                    return Err(e);
                }
            };
            let head = args[0].to_ascii_uppercase();
            if head == "MULTI" {
                in_multi = true;
            } else if head == "EXEC" || head == "DISCARD" {
                in_multi = false;
            }
            let value = normalize_value(&args, value);
            let (cols, rows) = value_to_table(&value);
            sink.started(query_id, idx, command, &cols);
            let mut n = 0u64;
            let mut truncated = false;
            let mut buf = Vec::with_capacity(page_size.max(1));
            for row in rows {
                if n >= max_rows {
                    truncated = true;
                    break;
                }
                buf.push(row);
                n += 1;
                if buf.len() >= page_size.max(1) {
                    sink.page(idx, std::mem::take(&mut buf));
                }
            }
            if !buf.is_empty() {
                sink.page(idx, buf);
            }
            let summary = ExecSummary {
                rows: n,
                affected: if n == 0 { 1 } else { 0 },
                last_insert_id: 0,
                elapsed_ms: 0,
                truncated,
            };
            total.rows += n;
            total.affected += summary.affected;
            total.truncated |= truncated;
            sink.finished(idx, &summary);
        }
        if in_multi {
            let _ = run_command(&mut conn, &["DISCARD".into()]).await;
        }
        total.elapsed_ms = started.elapsed().as_millis() as u64;
        Ok(total)
    }

    async fn query_rows(
        &self,
        sql: &str,
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
        let mut conn = self.conn.lock().await;
        let (args, limit, offset, _) = translate_query(sql)?;
        let (value, pre_sliced) = resolve_query(&mut conn, &args, limit, offset).await?;
        let value = normalize_value(&args, value);
        let (cols, mut rows) = value_to_table(&value);
        if !pre_sliced {
            rows = rows
                .into_iter()
                .skip(offset as usize)
                .take(limit.min(max_rows) as usize)
                .collect();
        } else {
            rows.truncate(max_rows as usize);
        }
        Ok((cols, rows))
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        let mut conn = self.conn.lock().await;
        let mut n = 0u64;
        for command in self.dialect().split_statements(sql) {
            let args = parse_command(&command)?;
            if args.is_empty() {
                continue;
            }
            run_command(&mut conn, &args).await?;
            n += 1;
        }
        Ok(n)
    }

    async fn run_in_transaction(
        &self,
        stmts: &[String],
        rollback: bool,
    ) -> Result<crate::driver::TxOutcome> {
        let mut conn = self.conn.lock().await;
        let in_transaction = run_command(&mut conn, &["MULTI".into()]).await.is_ok();

        // MULTI 不可用时：要求回滚就拒绝执行，避免未受保护地改数据。
        if !in_transaction && rollback {
            return Ok(crate::driver::TxOutcome {
                steps: Vec::new(),
                in_transaction: false,
                rolled_back: false,
                commit_error: "无法开启 MULTI，已取消执行（避免未受保护地修改数据）".into(),
            });
        }
        if !in_transaction {
            let mut steps = Vec::with_capacity(stmts.len());
            for sql in stmts {
                let started = Instant::now();
                match parse_command(sql) {
                    Ok(args) if !args.is_empty() => match run_command(&mut conn, &args).await {
                        Ok(_) => steps.push(tx_step(started, true, String::new(), 1)),
                        Err(e) => steps.push(tx_step(started, false, e.to_string(), 0)),
                    },
                    Ok(_) => {}
                    Err(e) => steps.push(tx_step(started, false, e.to_string(), 0)),
                }
            }
            return Ok(crate::driver::TxOutcome {
                steps,
                in_transaction: false,
                rolled_back: false,
                commit_error: String::new(),
            });
        }

        // 先入队。MULTI 下命令只返回 QUEUED，真正的执行结果在 EXEC 的数组里。
        let mut queued: Vec<(Instant, Option<String>)> = Vec::with_capacity(stmts.len());
        for sql in stmts {
            let started = Instant::now();
            match parse_command(sql) {
                Ok(args) if !args.is_empty() => match run_command(&mut conn, &args).await {
                    Ok(_) => queued.push((started, None)),
                    Err(e) => queued.push((started, Some(e.to_string()))),
                },
                Ok(_) => queued.push((started, None)),
                Err(e) => queued.push((started, Some(e.to_string()))),
            }
        }

        let cmd = if rollback { "DISCARD" } else { "EXEC" };
        let exec = run_command(&mut conn, &[cmd.into()]).await;
        let mut steps = Vec::with_capacity(queued.len());
        let mut rolled_back = false;
        let mut commit_error = String::new();

        match exec {
            Ok(Value::Array(results)) if !rollback => {
                for (idx, (started, queue_err)) in queued.into_iter().enumerate() {
                    if let Some(err) = queue_err {
                        steps.push(tx_step(started, false, err, 0));
                        continue;
                    }
                    match results.get(idx) {
                        Some(Value::ServerError(e)) => {
                            let mut msg = e.code().to_string();
                            if let Some(detail) = e.details().filter(|d| !d.is_empty()) {
                                msg.push_str(": ");
                                msg.push_str(detail);
                            }
                            steps.push(tx_step(started, false, msg, 0));
                        }
                        Some(_) => steps.push(tx_step(started, true, String::new(), 1)),
                        None => steps.push(tx_step(
                            started,
                            false,
                            "EXEC 返回的结果数量少于入队命令数".into(),
                            0,
                        )),
                    }
                }
            }
            Ok(Value::Nil) if !rollback => {
                commit_error = "EXEC 返回空，事务已中止".into();
                for (started, queue_err) in queued {
                    let err = queue_err.unwrap_or_else(|| commit_error.clone());
                    steps.push(tx_step(started, false, err, 0));
                }
            }
            Ok(_) if rollback => {
                rolled_back = true;
                for (started, queue_err) in queued {
                    match queue_err {
                        Some(err) => steps.push(tx_step(started, false, err, 0)),
                        None => steps.push(tx_step(started, true, String::new(), 1)),
                    }
                }
            }
            Ok(_) => {
                commit_error = format!("{cmd} 返回了非数组结果");
                for (started, queue_err) in queued {
                    let err = queue_err.unwrap_or_else(|| commit_error.clone());
                    steps.push(tx_step(started, false, err, 0));
                }
            }
            Err(e) => {
                commit_error = format!("{cmd} 失败：{e}");
                for (started, queue_err) in queued {
                    let err = queue_err.unwrap_or_else(|| commit_error.clone());
                    steps.push(tx_step(started, false, err, 0));
                }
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
        if self.client_id <= 0 {
            return Ok(());
        }
        // 用独立连接 UNBLOCK，避免和正在阻塞的命令抢同一把锁。
        let mut killer = self
            .client
            .get_multiplexed_async_connection()
            .await
            .map_err(|e| AppError::msg(format!("Redis 取消连接失败：{e}")))?;
        let _: i64 = redis::cmd("CLIENT")
            .arg("UNBLOCK")
            .arg(self.client_id)
            .query_async(&mut killer)
            .await
            .map_err(|e| AppError::msg(format!("Redis CLIENT UNBLOCK 失败：{e}")))?;
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        // Redis 默认 16 个逻辑库；CONFIG GET databases 可能被禁用，失败就退回 16。
        let mut conn = self.conn.lock().await;
        let n = match run_command(
            &mut conn,
            &["CONFIG".into(), "GET".into(), "databases".into()],
        )
        .await
        {
            Ok(Value::Array(items)) => items
                .get(1)
                .and_then(value_text)
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(16),
            _ => 16,
        };
        Ok((0..n.max(1)).map(|i| i.to_string()).collect())
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let mut conn = self.conn.lock().await;
        select_db(&mut conn, db).await?;
        let mut cursor = "0".to_string();
        let mut out = Vec::new();
        loop {
            let value = run_command(
                &mut conn,
                &[
                    "SCAN".into(),
                    cursor.clone(),
                    "MATCH".into(),
                    "*".into(),
                    "COUNT".into(),
                    "1000".into(),
                ],
            )
            .await?;
            let (next, keys) = scan_page(&value);
            for key in keys {
                let ty = run_command(&mut conn, &["TYPE".into(), key.clone()])
                    .await
                    .ok()
                    .and_then(|v| value_text(&v))
                    .unwrap_or_else(|| "unknown".into());
                out.push(TableInfo {
                    name: key,
                    kind: "key".into(),
                    rows: None,
                    comment: Some(ty.clone()),
                    engine: Some(ty),
                });
                if out.len() >= 100_000 {
                    return Ok(out);
                }
            }
            if next == "0" {
                break;
            }
            cursor = next;
        }
        Ok(out)
    }

    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let mut conn = self.conn.lock().await;
        select_db(&mut conn, db).await?;
        let ty = run_command(&mut conn, &["TYPE".into(), table.into()])
            .await
            .ok()
            .and_then(|v| value_text(&v))
            .unwrap_or_else(|| "none".into());
        let names: Vec<(String, String)> = match ty.as_str() {
            "hash" => {
                let v = run_command(&mut conn, &["HKEYS".into(), table.into()]).await?;
                value_list(&v)
                    .into_iter()
                    .map(|s| (s, "field".to_string()))
                    .collect()
            }
            "zset" => vec![
                ("member".into(), "member".into()),
                ("score".into(), "double".into()),
            ],
            "stream" => vec![
                ("id".into(), "stream-id".into()),
                ("fields".into(), "fields".into()),
            ],
            _ => vec![("value".into(), ty.clone())],
        };
        Ok(names
            .into_iter()
            .map(|(name, type_name)| ColumnInfo {
                name,
                type_name,
                nullable: true,
                key: String::new(),
                default: None,
                extra: String::new(),
                comment: None,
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
        let mut conn = self.conn.lock().await;
        select_db(&mut conn, db).await?;
        let ty = run_command(&mut conn, &["TYPE".into(), table.into()])
            .await
            .ok()
            .and_then(|v| value_text(&v))
            .unwrap_or_else(|| "none".into());
        let key = quote_arg(table);
        let mut out = format!("# Redis key: {table} ({ty})\nDEL {key}\n");
        match ty.as_str() {
            "string" => {
                let v = run_command(&mut conn, &["GET".into(), table.into()]).await?;
                if let Some(s) = value_text(&v) {
                    out.push_str(&format!("SET {key} {}\n", quote_arg(&s)));
                }
            }
            "hash" => {
                let v = run_command(&mut conn, &["HGETALL".into(), table.into()]).await?;
                let pairs = value_pairs(&v);
                if !pairs.is_empty() {
                    out.push_str(&format!("HSET {key}"));
                    for (f, val) in pairs {
                        out.push_str(&format!(" {} {}", quote_arg(&f), quote_arg(&val)));
                    }
                    out.push('\n');
                }
            }
            "list" => {
                let v = run_command(
                    &mut conn,
                    &["LRANGE".into(), table.into(), "0".into(), "-1".into()],
                )
                .await?;
                let items = value_list(&v);
                if !items.is_empty() {
                    out.push_str(&format!("RPUSH {key}"));
                    for item in items {
                        out.push_str(&format!(" {}", quote_arg(&item)));
                    }
                    out.push('\n');
                }
            }
            "set" => {
                let v = run_command(&mut conn, &["SMEMBERS".into(), table.into()]).await?;
                let items = value_list(&v);
                if !items.is_empty() {
                    out.push_str(&format!("SADD {key}"));
                    for item in items {
                        out.push_str(&format!(" {}", quote_arg(&item)));
                    }
                    out.push('\n');
                }
            }
            "zset" => {
                let v = run_command(
                    &mut conn,
                    &[
                        "ZRANGE".into(),
                        table.into(),
                        "0".into(),
                        "-1".into(),
                        "WITHSCORES".into(),
                    ],
                )
                .await?;
                let items = value_list(&v);
                if !items.is_empty() {
                    out.push_str(&format!("ZADD {key}"));
                    for pair in items.chunks(2) {
                        if pair.len() == 2 {
                            out.push_str(&format!(" {} {}", pair[1], quote_arg(&pair[0])));
                        }
                    }
                    out.push('\n');
                }
            }
            "stream" => {
                let v = run_command(
                    &mut conn,
                    &[
                        "XRANGE".into(),
                        table.into(),
                        "-".into(),
                        "+".into(),
                        "COUNT".into(),
                        "100".into(),
                    ],
                )
                .await?;
                out.push_str(&format!("# stream entries: {}\n", value_list(&v).len()));
            }
            _ => out.push_str("# key 不存在或类型未知\n"),
        }
        Ok(out)
    }

    async fn object_ddl(&self, db: &str, name: &str, _kind: &str) -> Result<String> {
        self.table_ddl(db, name).await
    }

    async fn server_processes(&self) -> Result<Vec<ProcessRow>> {
        let mut conn = self.conn.lock().await;
        let text = run_command(&mut conn, &["CLIENT".into(), "LIST".into()])
            .await
            .ok()
            .and_then(|v| value_text(&v))
            .unwrap_or_default();
        Ok(text
            .lines()
            .filter_map(|line| {
                let mut map = std::collections::HashMap::new();
                for part in line.split_whitespace() {
                    if let Some((k, v)) = part.split_once('=') {
                        map.insert(k, v);
                    }
                }
                let id = map.get("id")?.to_string();
                Some(ProcessRow {
                    id,
                    user: map.get("user").unwrap_or(&"").to_string(),
                    host: map.get("addr").unwrap_or(&"").to_string(),
                    database: map.get("db").unwrap_or(&"").to_string(),
                    command: map.get("cmd").unwrap_or(&"").to_string(),
                    time: format!("{}s", map.get("age").unwrap_or(&"0")),
                    state: map.get("flags").unwrap_or(&"").to_string(),
                    info: map.get("name").unwrap_or(&"").to_string(),
                })
            })
            .collect())
    }

    async fn server_kill(&self, id: &str) -> Result<()> {
        if !id.chars().all(|c| c.is_ascii_digit()) {
            return Err(AppError::msg(format!("非法的客户端 ID：{id}")));
        }
        let mut conn = self.conn.lock().await;
        run_command(
            &mut conn,
            &["CLIENT".into(), "KILL".into(), "ID".into(), id.into()],
        )
        .await?;
        Ok(())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let mut conn = self.conn.lock().await;
        let text = run_command(&mut conn, &["INFO".into()])
            .await
            .ok()
            .and_then(|v| value_text(&v))
            .unwrap_or_default();
        Ok(text
            .lines()
            .filter(|l| !l.starts_with('#') && !l.trim().is_empty())
            .filter_map(|l| l.split_once(':'))
            .map(|(k, v)| (k.to_string(), v.trim().to_string()))
            .collect())
    }

    async fn server_variables(&self) -> Result<Vec<(String, String)>> {
        let mut conn = self.conn.lock().await;
        let v = run_command(&mut conn, &["CONFIG".into(), "GET".into(), "*".into()]).await?;
        Ok(value_pairs(&v))
    }

    async fn primary_key(&self, _db: &str, _table: &str) -> Result<Vec<String>> {
        Ok(Vec::new())
    }

    async fn close(&self) {}

    fn redis_client(&self) -> Option<::redis::Client> {
        Some(self.client.clone())
    }

    async fn redis_scan(
        &self,
        db: &str,
        pattern: &str,
        cursor: &str,
        count: u64,
        kind: Option<&str>,
    ) -> Result<RedisScanPage> {
        let mut conn = self.conn.lock().await;
        select_db(&mut conn, db).await?;
        let pattern = if pattern.trim().is_empty() {
            "*"
        } else {
            pattern.trim()
        };
        let cursor = if cursor.trim().is_empty() {
            "0"
        } else {
            cursor.trim()
        };
        let mut args = vec![
            "SCAN".to_string(),
            cursor.to_string(),
            "MATCH".to_string(),
            pattern.to_string(),
            "COUNT".to_string(),
            count.max(1).to_string(),
        ];
        let kind_filter = kind
            .map(str::trim)
            .filter(|k| !k.is_empty() && *k != "all")
            .map(|k| k.to_string());
        if let Some(k) = &kind_filter {
            args.push("TYPE".into());
            args.push(k.clone());
        }
        let value = match run_command(&mut conn, &args).await {
            Ok(v) => v,
            // Redis < 6 不支持 SCAN ... TYPE：退回不带类型过滤，下面按 TYPE 结果本地筛
            Err(_) if kind_filter.is_some() => run_command(&mut conn, &args[..6]).await?,
            Err(e) => return Err(e),
        };
        let (next, keys) = scan_page(&value);
        // 一次 pipeline 拿全部 TYPE，避免每个 key 一次往返
        let kinds: Vec<String> = if keys.is_empty() {
            Vec::new()
        } else {
            let mut pipe = redis::pipe();
            for k in &keys {
                pipe.cmd("TYPE").arg(k);
            }
            pipe.query_async(&mut *conn).await.unwrap_or_default()
        };
        let keys = keys
            .into_iter()
            .enumerate()
            .map(|(i, name)| RedisKeyMeta {
                name,
                kind: kinds.get(i).cloned().unwrap_or_else(|| "unknown".into()),
            })
            .filter(|k| kind_filter.as_deref().is_none_or(|f| k.kind == f))
            .collect();
        // 第一页顺手拿一下总数，前端可以显示「已加载 / 总数」
        let total = if cursor == "0" {
            int_command(&mut conn, &["DBSIZE".into()]).await
        } else {
            0
        };
        Ok(RedisScanPage {
            cursor: next,
            keys,
            total,
        })
    }

    async fn redis_key_detail(&self, db: &str, key: &str) -> Result<RedisKeyDetail> {
        const MAX: usize = 5000;
        let mut conn = self.conn.lock().await;
        select_db(&mut conn, db).await?;
        let kind = run_command(&mut conn, &["TYPE".into(), key.into()])
            .await
            .ok()
            .and_then(|v| value_text(&v))
            .unwrap_or_else(|| "none".into());
        if kind == "none" {
            return Err(AppError::msg(format!("key 不存在：{key}")));
        }
        let ttl = run_command(&mut conn, &["TTL".into(), key.into()])
            .await
            .ok()
            .and_then(|v| value_text(&v))
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(-1);
        let encoding = run_command(&mut conn, &["OBJECT".into(), "ENCODING".into(), key.into()])
            .await
            .ok()
            .and_then(|v| value_text(&v))
            .unwrap_or_default();

        let mut truncated = false;
        let mut entries: Vec<(String, String)> = Vec::new();
        let size = match kind.as_str() {
            "string" => {
                let v = run_command(&mut conn, &["GET".into(), key.into()]).await?;
                let text = value_text(&v).unwrap_or_default();
                let len = text.len() as u64;
                entries.push(("value".into(), text));
                len
            }
            "hash" => {
                let v = run_command(&mut conn, &["HGETALL".into(), key.into()]).await?;
                entries = value_pairs(&v);
                let len = entries.len() as u64;
                if entries.len() > MAX {
                    entries.truncate(MAX);
                    truncated = true;
                }
                len
            }
            "list" => {
                let len = int_command(&mut conn, &["LLEN".into(), key.into()]).await;
                let end = (MAX as u64).saturating_sub(1);
                let v = run_command(
                    &mut conn,
                    &["LRANGE".into(), key.into(), "0".into(), end.to_string()],
                )
                .await?;
                entries = value_list(&v)
                    .into_iter()
                    .enumerate()
                    .map(|(i, s)| (i.to_string(), s))
                    .collect();
                truncated = len > entries.len() as u64;
                len
            }
            "set" => {
                let len = int_command(&mut conn, &["SCARD".into(), key.into()]).await;
                let mut cursor = "0".to_string();
                loop {
                    let v = run_command(
                        &mut conn,
                        &[
                            "SSCAN".into(),
                            key.into(),
                            cursor.clone(),
                            "COUNT".into(),
                            "1000".into(),
                        ],
                    )
                    .await?;
                    let (next, batch) = scan_page(&v);
                    entries.extend(batch.into_iter().map(|m| (m, String::new())));
                    cursor = next;
                    if cursor == "0" || entries.len() >= MAX {
                        break;
                    }
                }
                if entries.len() > MAX {
                    entries.truncate(MAX);
                    truncated = true;
                }
                len
            }
            "zset" => {
                let len = int_command(&mut conn, &["ZCARD".into(), key.into()]).await;
                let end = (MAX as u64).saturating_sub(1);
                let v = run_command(
                    &mut conn,
                    &[
                        "ZRANGE".into(),
                        key.into(),
                        "0".into(),
                        end.to_string(),
                        "WITHSCORES".into(),
                    ],
                )
                .await?;
                entries = value_list(&v)
                    .chunks(2)
                    .filter(|p| p.len() == 2)
                    .map(|p| (p[0].clone(), p[1].clone()))
                    .collect();
                truncated = len > entries.len() as u64;
                len
            }
            "stream" => {
                let len = int_command(&mut conn, &["XLEN".into(), key.into()]).await;
                let v = run_command(
                    &mut conn,
                    &[
                        "XRANGE".into(),
                        key.into(),
                        "-".into(),
                        "+".into(),
                        "COUNT".into(),
                        MAX.to_string(),
                    ],
                )
                .await?;
                entries = stream_entries(&v);
                truncated = len > entries.len() as u64;
                len
            }
            other => return Err(AppError::msg(format!("暂不支持的 Redis 类型：{other}"))),
        };
        Ok(RedisKeyDetail {
            key: key.to_string(),
            kind,
            ttl,
            encoding,
            size,
            entries,
            truncated,
        })
    }
}

async fn select_db(conn: &mut MultiplexedConnection, db: &str) -> Result<()> {
    let db = db.trim();
    if db.is_empty() {
        return Ok(());
    }
    if !db.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::msg(format!("非法的 Redis 库编号：{db}")));
    }
    // 必须每次都发 SELECT，包括 0。
    // 连接是共享的 multiplexed 连接，库号是连接级状态：上一个操作可能把它切到了 db1，
    // 这里如果因为 db == "0" 就跳过，后面的 SCAN / TYPE 会跑在错误的库上
    // （表现为「db0 里只看到 db1 的 key」）。
    run_command(conn, &["SELECT".into(), db.into()]).await?;
    Ok(())
}

fn tx_step(started: Instant, ok: bool, error: String, affected: u64) -> crate::driver::TxStep {
    crate::driver::TxStep {
        ok,
        error,
        columns: Vec::new(),
        rows: Vec::new(),
        affected,
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

async fn run_command(conn: &mut MultiplexedConnection, args: &[String]) -> Result<Value> {
    if args.is_empty() {
        return Err(AppError::msg("空命令"));
    }
    let mut cmd = redis::cmd(&args[0]);
    for a in &args[1..] {
        cmd.arg(a);
    }
    cmd.query_async(conn)
        .await
        .map_err(|e| AppError::msg(format!("Redis 命令失败：{e}")))
}

/// 解析一行命令，支持单引号 / 双引号 / 反斜杠转义。
fn parse_command(line: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escape = false;
    let mut started = false;
    for ch in line.chars() {
        if escape {
            cur.push(match ch {
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                other => other,
            });
            escape = false;
            started = true;
            continue;
        }
        if ch == '\\' && quote.is_some() {
            escape = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                cur.push(ch);
            }
            started = true;
            continue;
        }
        match ch {
            '\'' | '"' => {
                quote = Some(ch);
                started = true;
            }
            c if c.is_whitespace() => {
                if started {
                    out.push(std::mem::take(&mut cur));
                    started = false;
                }
            }
            c => {
                cur.push(c);
                started = true;
            }
        }
    }
    if quote.is_some() {
        return Err(AppError::msg("命令里的引号没有闭合"));
    }
    if started {
        out.push(cur);
    }
    Ok(out)
}

/// 把 RESP2 的扁平数组转成更适合表格展示的结构。
fn normalize_value(args: &[String], v: Value) -> Value {
    let cmd = args
        .first()
        .map(|s| s.to_ascii_uppercase())
        .unwrap_or_default();
    if cmd == "HGETALL"
        || (cmd == "CONFIG"
            && args
                .get(1)
                .map(|s| s.eq_ignore_ascii_case("GET"))
                .unwrap_or(false))
    {
        return match v {
            Value::Array(items) if items.len().is_multiple_of(2) => Value::Map(
                items
                    .chunks(2)
                    .map(|p| (p[0].clone(), p[1].clone()))
                    .collect(),
            ),
            other => other,
        };
    }
    if cmd == "ZRANGE" && args.iter().any(|a| a.eq_ignore_ascii_case("WITHSCORES")) {
        return match v {
            Value::Array(items) if items.len().is_multiple_of(2) => Value::Map(
                items
                    .chunks(2)
                    .map(|p| (p[0].clone(), p[1].clone()))
                    .collect(),
            ),
            other => other,
        };
    }
    v
}

fn value_text(v: &Value) -> Option<String> {
    match v {
        Value::Nil => None,
        Value::Int(i) => Some(i.to_string()),
        Value::BulkString(b) => Some(String::from_utf8_lossy(b).to_string()),
        Value::SimpleString(s) => Some(s.clone()),
        Value::Okay => Some("OK".into()),
        Value::Double(f) => Some(f.to_string()),
        Value::Boolean(b) => Some(if *b { "true" } else { "false" }.into()),
        Value::BigNumber(n) => Some(n.to_string()),
        Value::VerbatimString { text, .. } => Some(text.clone()),
        Value::Array(items) | Value::Set(items) => Some(
            items
                .iter()
                .filter_map(value_text)
                .collect::<Vec<_>>()
                .join(", "),
        ),
        Value::Map(items) => Some(
            items
                .iter()
                .map(|(k, v)| {
                    format!(
                        "{}: {}",
                        value_text(k).unwrap_or_default(),
                        value_text(v).unwrap_or_default()
                    )
                })
                .collect::<Vec<_>>()
                .join(", "),
        ),
        Value::Attribute { data, .. } => value_text(data),
        Value::Push { data, .. } => Some(
            data.iter()
                .filter_map(value_text)
                .collect::<Vec<_>>()
                .join(" "),
        ),
        Value::ServerError(e) => Some(format!("{e:?}")),
    }
}

fn value_list(v: &Value) -> Vec<String> {
    match v {
        Value::Array(items) | Value::Set(items) => items.iter().filter_map(value_text).collect(),
        _ => value_text(v).into_iter().collect(),
    }
}

fn value_pairs(v: &Value) -> Vec<(String, String)> {
    match v {
        Value::Map(items) => items
            .iter()
            .filter_map(|(k, v)| Some((value_text(k)?, value_text(v)?)))
            .collect(),
        Value::Array(items) => items
            .chunks(2)
            .filter_map(|p| {
                if p.len() == 2 {
                    Some((value_text(&p[0])?, value_text(&p[1])?))
                } else {
                    None
                }
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn cell(v: &Value) -> CellValue {
    match v {
        Value::Nil => CellValue::Null,
        Value::Int(i) => CellValue::Int(*i),
        Value::Double(f) => CellValue::Float(*f),
        Value::Boolean(b) => CellValue::Text(if *b { "true" } else { "false" }.into()),
        Value::BulkString(b) => match String::from_utf8(b.clone()) {
            Ok(s) => CellValue::Text(s),
            Err(_) => CellValue::Bytes {
                len: b.len(),
                preview: base64::Engine::encode(
                    &base64::engine::general_purpose::STANDARD,
                    &b[..b.len().min(48)],
                ),
                raw: b.clone(),
            },
        },
        Value::Array(items) | Value::Set(items) => CellValue::Text(
            items
                .iter()
                .filter_map(value_text)
                .collect::<Vec<_>>()
                .join(", "),
        ),
        Value::Map(items) => CellValue::Text(
            items
                .iter()
                .map(|(k, v)| {
                    format!(
                        "{}: {}",
                        value_text(k).unwrap_or_default(),
                        value_text(v).unwrap_or_default()
                    )
                })
                .collect::<Vec<_>>()
                .join(", "),
        ),
        Value::Attribute { data, .. } => cell(data),
        Value::Push { data, .. } => CellValue::Text(
            data.iter()
                .filter_map(value_text)
                .collect::<Vec<_>>()
                .join(" "),
        ),
        Value::ServerError(e) => CellValue::Text(format!("{e:?}")),
        _ => value_text(v)
            .map(CellValue::Text)
            .unwrap_or(CellValue::Null),
    }
}

fn value_to_table(v: &Value) -> (Vec<ColumnMeta>, Vec<Vec<CellValue>>) {
    let col = |name: &str, ty: &str| ColumnMeta {
        name: name.into(),
        type_name: ty.into(),
        nullable: true,
    };
    match v {
        Value::Map(items) => (
            vec![col("key", "string"), col("value", "string")],
            items.iter().map(|(k, v)| vec![cell(k), cell(v)]).collect(),
        ),
        Value::Array(items) | Value::Set(items) => {
            // 二维数组（例如 SCAN 的结果）按列展开；普通数组按单列展示。
            if items
                .iter()
                .all(|x| matches!(x, Value::Array(_) | Value::Set(_)))
            {
                let width = items
                    .iter()
                    .filter_map(|x| match x {
                        Value::Array(a) | Value::Set(a) => Some(a.len()),
                        _ => None,
                    })
                    .max()
                    .unwrap_or(0);
                let cols = (0..width)
                    .map(|i| col(&format!("col{}", i + 1), "string"))
                    .collect();
                let rows = items
                    .iter()
                    .map(|x| match x {
                        Value::Array(a) | Value::Set(a) => (0..width)
                            .map(|i| a.get(i).map(cell).unwrap_or(CellValue::Null))
                            .collect(),
                        _ => vec![cell(x)],
                    })
                    .collect();
                (cols, rows)
            } else {
                (
                    vec![col("value", "string")],
                    items.iter().map(|x| vec![cell(x)]).collect(),
                )
            }
        }
        _ => (vec![col("value", "string")], vec![vec![cell(v)]]),
    }
}

fn scan_page(v: &Value) -> (String, Vec<String>) {
    match v {
        Value::Array(items) if items.len() >= 2 => {
            let cursor = value_text(&items[0]).unwrap_or_else(|| "0".into());
            let keys = value_list(&items[1]);
            (cursor, keys)
        }
        _ => ("0".into(), Vec::new()),
    }
}

fn quote_arg(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// 执行返回整数的命令（LLEN / SCARD / ZCARD / XLEN …），失败当 0。
async fn int_command(conn: &mut MultiplexedConnection, args: &[String]) -> u64 {
    run_command(conn, args)
        .await
        .ok()
        .and_then(|v| value_text(&v))
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0)
}

/// XRANGE 的结果是 `[[id, [field, value, ...]], ...]`，展平成 (id, "f=v f2=v2")。
fn stream_entries(v: &Value) -> Vec<(String, String)> {
    let items = match v {
        Value::Array(items) => items,
        _ => return Vec::new(),
    };
    items
        .iter()
        .filter_map(|item| {
            let parts = match item {
                Value::Array(p) => p,
                _ => return None,
            };
            let id = parts.first().and_then(value_text)?;
            let fields = parts.get(1).map(value_list).unwrap_or_default();
            let text = fields
                .chunks(2)
                .filter(|p| p.len() == 2)
                .map(|p| format!("{}={}", p[0], p[1]))
                .collect::<Vec<_>>()
                .join(" ");
            Some((id, text))
        })
        .collect()
}

fn unquote_ident(s: &str) -> String {
    let t = s.trim();
    // 单个引号字符（如 "`"）也满足 starts/ends 条件，必须排除长度 < 2 的情况，
    // 否则 t[1..0] 会 panic。
    if t.len() >= 2
        && ((t.starts_with('`') && t.ends_with('`'))
            || (t.starts_with('"') && t.ends_with('"'))
            || (t.starts_with('[') && t.ends_with(']')))
    {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

/// 把数据浏览器生成的 SELECT 翻译成 Redis 命令。
fn translate_query(sql: &str) -> Result<(Vec<String>, u64, u64, bool)> {
    let s = sql.trim().trim_end_matches(';').trim();
    let upper = s.to_ascii_uppercase();
    let limit = parse_limit(&upper).unwrap_or(200);
    let offset = parse_offset(&upper).unwrap_or(0);

    if let Some(rest) = strip_prefix_ci(s, "SELECT COUNT(*) FROM ") {
        let key = unquote_ident(rest.split_whitespace().next().unwrap_or(""));
        return Ok((vec!["__COUNT__".into(), key], limit, offset, false));
    }
    if let Some(rest) = strip_prefix_ci(s, "SELECT * FROM ") {
        let key = unquote_ident(rest.split_whitespace().next().unwrap_or(""));
        return Ok((vec!["__DATA__".into(), key], limit, offset, false));
    }
    Ok((parse_command(s)?, limit, offset, false))
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        s.get(prefix.len()..)
    } else {
        None
    }
}

fn parse_limit(upper: &str) -> Option<u64> {
    let idx = upper.rfind(" LIMIT ")?;
    upper[idx + 7..]
        .split_whitespace()
        .next()
        .and_then(|s| s.parse().ok())
}

fn parse_offset(upper: &str) -> Option<u64> {
    let idx = upper.rfind(" OFFSET ")?;
    upper[idx + 8..]
        .split_whitespace()
        .next()
        .and_then(|s| s.parse().ok())
}

/// `translate_query` 返回的是占位命令，真正执行前按 key 类型展开。
async fn resolve_query(
    conn: &mut MultiplexedConnection,
    args: &[String],
    limit: u64,
    offset: u64,
) -> Result<(Value, bool)> {
    if args.len() != 2 {
        return Ok((run_command(conn, args).await?, false));
    }
    let key = args[1].clone();
    let ty = run_command(conn, &["TYPE".into(), key.clone()])
        .await
        .ok()
        .and_then(|v| value_text(&v))
        .unwrap_or_else(|| "none".into());
    if args[0] == "__COUNT__" {
        let cmd = match ty.as_str() {
            "string" => "STRLEN",
            "hash" => "HLEN",
            "list" => "LLEN",
            "set" => "SCARD",
            "zset" => "ZCARD",
            "stream" => "XLEN",
            _ => return Ok((Value::Int(0), false)),
        };
        return Ok((run_command(conn, &[cmd.into(), key]).await?, false));
    }
    // __DATA__
    let cmd: Vec<String> = match ty.as_str() {
        "string" => vec!["GET".into(), key],
        "hash" => vec!["HGETALL".into(), key],
        "list" => vec![
            "LRANGE".into(),
            key,
            offset.to_string(),
            (offset + limit.saturating_sub(1)).to_string(),
        ],
        "set" => vec!["SMEMBERS".into(), key],
        "zset" => vec![
            "ZRANGE".into(),
            key,
            offset.to_string(),
            (offset + limit.saturating_sub(1)).to_string(),
            "WITHSCORES".into(),
        ],
        "stream" => vec![
            "XRANGE".into(),
            key,
            "-".into(),
            "+".into(),
            "COUNT".into(),
            limit.to_string(),
        ],
        _ => return Ok((Value::Array(Vec::new()), true)),
    };
    let pre_sliced = matches!(ty.as_str(), "list" | "zset" | "stream");
    Ok((run_command(conn, &cmd).await?, pre_sliced))
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn parses_quoted_commands() {
        assert_eq!(
            parse_command("SET greeting 'hello world'").unwrap(),
            vec!["SET", "greeting", "hello world"]
        );
        assert_eq!(
            parse_command(r#"HSET user:1 name "Da Mao""#).unwrap(),
            vec!["HSET", "user:1", "name", "Da Mao"]
        );
        assert!(parse_command("SET a 'unterminated").is_err());
    }

    #[test]
    fn splits_commands_on_newline_and_semicolon() {
        let cmds = REDIS_DIALECT.split_statements("SET a 1\nGET a; DEL a\n# comment\nPING");
        assert_eq!(cmds, vec!["SET a 1", "GET a", "DEL a", "PING"]);
    }

    #[test]
    fn translates_selects() {
        let (args, limit, offset, _) =
            translate_query("SELECT * FROM `user:1` LIMIT 10 OFFSET 5").unwrap();
        assert_eq!(args, vec!["__DATA__", "user:1"]);
        assert_eq!(limit, 10);
        assert_eq!(offset, 5);

        let (args, _, _, _) = translate_query("SELECT COUNT(*) FROM user:1").unwrap();
        assert_eq!(args, vec!["__COUNT__", "user:1"]);
    }

    #[test]
    fn unquote_ident_does_not_panic_on_single_quote() {
        assert_eq!(unquote_ident("`"), "`");
        assert_eq!(unquote_ident("\""), "\"");
        assert_eq!(unquote_ident("`user:1`"), "user:1");
    }

    #[test]
    fn parses_sentinel_hosts() {
        let (nodes, master) = parse_sentinel("sentinel://h1:26379,h2:26379/mymaster").unwrap();
        assert_eq!(nodes, vec!["redis://h1:26379", "redis://h2:26379"]);
        assert_eq!(master, "mymaster");
        assert!(parse_sentinel("127.0.0.1:6379").is_none());
        assert!(parse_sentinel("sentinel:///master").is_none());
    }

    #[test]
    fn builds_urls() {
        let mut cfg = ConnConfig {
            kind: DbKind::Redis,
            host: "127.0.0.1".into(),
            port: 6379,
            username: String::new(),
            password: "p@ss".into(),
            database: Some("2".into()),
            ssl: false,
            ssl_mode: String::new(),
            ssl_ca: None,
            ssl_cert: None,
            ssl_key: None,
            charset: None,
            connect_timeout_secs: None,
            file: None,
            ssh: None,
            proxy: None,
            legacy_syntax: false,
        };
        assert_eq!(redis_url(&cfg), "redis://:p%40ss@127.0.0.1:6379/2");
        cfg.ssl = true;
        cfg.username = "u".into();
        assert_eq!(redis_url(&cfg), "rediss://u:p%40ss@127.0.0.1:6379/2");
    }

    proptest! {
        #[test]
        fn parse_command_never_panics(s in ".*") {
            let _ = parse_command(&s);
        }

        #[test]
        fn translate_query_never_panics(s in ".*") {
            let _ = translate_query(&s);
        }
    }
}
