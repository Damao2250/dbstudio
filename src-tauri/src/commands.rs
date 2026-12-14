//! Tauri 命令层：前端唯一入口。

use std::io::{BufWriter, Read, Write};
use std::sync::Arc;
use std::time::Instant;

use futures_util::{StreamExt, TryStreamExt};
use mongodb::bson::Document as MongoDoc;
use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::Channel;

use crate::AppState;
use crate::driver::dialect::TableSpec;
use crate::driver::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, Connection, DbKind, ExecSummary, ForeignKeyInfo,
    IndexInfo, PageSink, TableInfo,
};
use crate::error::{AppError, Result};
use crate::export::{self, ExportFormat};
use crate::ssh::{SshAuth, SshConfig, SshTunnel};
use crate::store::{ConnectionInput, ConnectionRow, HistoryRow};
use crate::transfer::{TransferSink, TransferSpec};

// ---------------------------------------------------------------- Redis Pub/Sub

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum PubSubEvent {
    Subscribed { channel: String },
    Message { channel: String, payload: String },
    Error { message: String },
    Closed,
}

/// 订阅任务结束时把自己从 `AppState.pubsubs` 里摘掉。
/// 无论正常结束、提前报错还是 panic，都不会留下僵尸条目。
struct PubSubGuard {
    map: Arc<
        std::sync::Mutex<std::collections::HashMap<String, Arc<std::sync::atomic::AtomicBool>>>,
    >,
    id: String,
}

impl Drop for PubSubGuard {
    fn drop(&mut self) {
        if let Ok(mut m) = self.map.lock() {
            m.remove(&self.id);
        }
    }
}

/// 订阅一个 Redis 频道，消息通过 Channel 持续推送到前端。
///
/// 返回的 `subscription_id` 用于 `redis_unsubscribe`。
#[tauri::command]
pub async fn redis_subscribe(
    state: State<'_, AppState>,
    session_id: String,
    channel: String,
    ch: Channel<PubSubEvent>,
) -> Result<String> {
    let conn = state.sessions.get(&session_id)?;
    let client = conn
        .redis_client()
        .ok_or_else(|| AppError::msg("当前连接不是 Redis"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    state
        .pubsubs
        .lock()
        .unwrap()
        .insert(id.clone(), cancel.clone());
    let ch2 = ch.clone();
    let sub_id = id.clone();
    let pubsubs = state.pubsubs.clone();
    tauri::async_runtime::spawn(async move {
        let _guard = PubSubGuard {
            map: pubsubs,
            id: sub_id,
        };
        let mut pubsub = match client.get_async_pubsub().await {
            Ok(p) => p,
            Err(e) => {
                let _ = ch2.send(PubSubEvent::Error {
                    message: format!("Redis 订阅连接失败：{e}"),
                });
                return;
            }
        };
        if let Err(e) = pubsub.subscribe(&channel).await {
            let _ = ch2.send(PubSubEvent::Error {
                message: format!("订阅 {channel} 失败：{e}"),
            });
            return;
        }
        let _ = ch2.send(PubSubEvent::Subscribed {
            channel: channel.clone(),
        });
        {
            let mut stream = pubsub.on_message();
            loop {
                if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                    break;
                }
                tokio::select! {
                    msg = stream.next() => {
                        if let Some(msg) = msg {
                            let payload: String = msg.get_payload().unwrap_or_default();
                            let _ = ch2.send(PubSubEvent::Message {
                                channel: msg.get_channel_name().to_string(),
                                payload,
                            });
                        }
                    }
                    _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => {}
                }
            }
        }
        let _ = pubsub.unsubscribe(&channel).await;
        let _ = ch2.send(PubSubEvent::Closed);
    });
    Ok(id)
}

#[tauri::command]
pub async fn redis_unsubscribe(state: State<'_, AppState>, subscription_id: String) -> Result<()> {
    if let Some(c) = state.pubsubs.lock().unwrap().remove(&subscription_id) {
        c.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub async fn redis_publish(
    state: State<'_, AppState>,
    session_id: String,
    channel: String,
    message: String,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let client = conn
        .redis_client()
        .ok_or_else(|| AppError::msg("当前连接不是 Redis"))?;
    let mut c = client
        .get_multiplexed_async_connection()
        .await
        .map_err(|e| AppError::msg(format!("Redis 发布连接失败：{e}")))?;
    let n: i64 = redis::cmd("PUBLISH")
        .arg(&channel)
        .arg(&message)
        .query_async(&mut c)
        .await
        .map_err(|e| AppError::msg(format!("Redis PUBLISH 失败：{e}")))?;
    Ok(n.max(0) as u64)
}

/// Redis：SCAN 键（带类型），供左侧键列表 / 搜索使用。
#[tauri::command]
pub async fn redis_scan(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    pattern: Option<String>,
    cursor: Option<String>,
    count: Option<u64>,
    kind: Option<String>,
) -> Result<crate::driver::RedisScanPage> {
    let conn = state.sessions.get(&session_id)?;
    conn.redis_scan(
        &database,
        pattern.as_deref().unwrap_or("*"),
        cursor.as_deref().unwrap_or("0"),
        count.unwrap_or(500),
        kind.as_deref(),
    )
    .await
}

/// Redis：读取单个 key 的完整内容（类型 / TTL / 编码 / 元素）。
#[tauri::command]
pub async fn redis_key_detail(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    key: String,
) -> Result<crate::driver::RedisKeyDetail> {
    let conn = state.sessions.get(&session_id)?;
    conn.redis_key_detail(&database, &key).await
}

// ---------------------------------------------------------------- MongoDB 导入 / 导出

/// 把一个集合导出成 JSON 数组文件。
#[tauri::command]
pub async fn mongo_export(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    collection: String,
    path: String,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let client = conn
        .mongo_client()
        .ok_or_else(|| AppError::msg("当前连接不是 MongoDB"))?;
    let coll = client
        .database(&database)
        .collection::<MongoDoc>(&collection);
    let mut cursor = coll
        .find(MongoDoc::new())
        .await
        .map_err(|e| AppError::msg(format!("MongoDB 查询失败：{e}")))?;
    let mut out = String::from(
        "[
",
    );
    let mut first = true;
    let mut n = 0u64;
    while let Some(doc) = cursor
        .try_next()
        .await
        .map_err(|e| AppError::msg(format!("MongoDB 读取失败：{e}")))?
    {
        if !first {
            out.push_str(
                ",
",
            );
        }
        first = false;
        out.push_str(
            &serde_json::to_string(&doc)
                .map_err(|e| AppError::msg(format!("序列化文档失败：{e}")))?,
        );
        n += 1;
    }
    out.push_str(
        "
]
",
    );
    std::fs::write(&path, out).map_err(|e| AppError::msg(format!("写入文件失败：{e}")))?;
    Ok(n)
}

/// 从 JSON 数组 / JSON Lines 文件导入文档。
#[tauri::command]
pub async fn mongo_import(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    collection: String,
    path: String,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let client = conn
        .mongo_client()
        .ok_or_else(|| AppError::msg("当前连接不是 MongoDB"))?;
    let text =
        std::fs::read_to_string(&path).map_err(|e| AppError::msg(format!("读取文件失败：{e}")))?;
    let docs: Vec<MongoDoc> = if text.trim_start().starts_with('[') {
        serde_json::from_str(&text).map_err(|e| AppError::msg(format!("JSON 解析失败：{e}")))?
    } else {
        text.lines()
            .enumerate()
            .filter(|(_, l)| !l.trim().is_empty())
            .map(|(i, l)| {
                serde_json::from_str::<MongoDoc>(l)
                    .map_err(|e| AppError::msg(format!("第 {} 行 JSON 解析失败：{e}", i + 1)))
            })
            .collect::<Result<Vec<_>>>()?
    };
    if docs.is_empty() {
        return Ok(0);
    }
    let coll = client
        .database(&database)
        .collection::<MongoDoc>(&collection);
    let res = coll
        .insert_many(docs)
        .await
        .map_err(|e| AppError::msg(format!("MongoDB 写入失败：{e}")))?;
    Ok(res.inserted_ids.len() as u64)
}

/// MongoDump 归档魔数（16 字节）。
const MONGO_DUMP_MAGIC: &[u8; 16] = b"DBSTUDIO_MONGO\0\0";

/// 把整个 MongoDB 数据库导出成 BSON 归档（MongoDump）。
///
/// 格式：魔数 + 集合数 + 每个集合（名称 + 文档长度前缀 BSON + 0 结束标记）。
#[tauri::command]
pub async fn mongo_dump(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    path: String,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let client = conn
        .mongo_client()
        .ok_or_else(|| AppError::msg("当前连接不是 MongoDB"))?;
    let db = client.database(&database);
    let names = db
        .list_collection_names()
        .await
        .map_err(|e| AppError::msg(format!("列出集合失败：{e}")))?
        .into_iter()
        .filter(|n| !n.starts_with("system."))
        .collect::<Vec<_>>();
    let file =
        std::fs::File::create(&path).map_err(|e| AppError::msg(format!("创建归档失败：{e}")))?;
    let mut w = BufWriter::new(file);
    w.write_all(MONGO_DUMP_MAGIC)
        .map_err(|e| AppError::msg(format!("写入归档失败：{e}")))?;
    w.write_all(&(names.len() as u32).to_le_bytes())
        .map_err(|e| AppError::msg(format!("写入归档失败：{e}")))?;
    let mut total = 0u64;
    for name in names {
        let bytes = name.as_bytes();
        w.write_all(&(bytes.len() as u32).to_le_bytes())
            .map_err(|e| AppError::msg(format!("写入归档失败：{e}")))?;
        w.write_all(bytes)
            .map_err(|e| AppError::msg(format!("写入归档失败：{e}")))?;
        let coll = db.collection::<MongoDoc>(&name);
        let mut cursor = coll
            .find(MongoDoc::new())
            .await
            .map_err(|e| AppError::msg(format!("查询集合 {name} 失败：{e}")))?;
        while let Some(doc) = cursor
            .try_next()
            .await
            .map_err(|e| AppError::msg(format!("读取集合 {name} 失败：{e}")))?
        {
            let raw = mongodb::bson::to_vec(&doc)
                .map_err(|e| AppError::msg(format!("序列化文档失败：{e}")))?;
            w.write_all(&(raw.len() as u32).to_le_bytes())
                .map_err(|e| AppError::msg(format!("写入归档失败：{e}")))?;
            w.write_all(&raw)
                .map_err(|e| AppError::msg(format!("写入归档失败：{e}")))?;
            total += 1;
        }
        w.write_all(&0u32.to_le_bytes())
            .map_err(|e| AppError::msg(format!("写入归档失败：{e}")))?;
    }
    w.flush()
        .map_err(|e| AppError::msg(format!("刷新归档失败：{e}")))?;
    Ok(total)
}

/// 从 MongoDump 归档还原整个数据库。
#[tauri::command]
pub async fn mongo_restore(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    path: String,
    drop: bool,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let client = conn
        .mongo_client()
        .ok_or_else(|| AppError::msg("当前连接不是 MongoDB"))?;
    let mut file =
        std::fs::File::open(&path).map_err(|e| AppError::msg(format!("打开归档失败：{e}")))?;
    let mut magic = [0u8; 16];
    file.read_exact(&mut magic)
        .map_err(|e| AppError::msg(format!("读取归档头失败：{e}")))?;
    if &magic != MONGO_DUMP_MAGIC {
        return Err(AppError::msg("不是 DB Studio MongoDump 归档"));
    }
    let mut u32buf = [0u8; 4];
    file.read_exact(&mut u32buf)
        .map_err(|e| AppError::msg(format!("读取集合数失败：{e}")))?;
    let ncoll = u32::from_le_bytes(u32buf) as usize;
    if ncoll > 100_000 {
        return Err(AppError::msg("归档集合数异常，文件可能已损坏"));
    }
    let db = client.database(&database);
    let mut total = 0u64;
    for _ in 0..ncoll {
        file.read_exact(&mut u32buf)
            .map_err(|e| AppError::msg(format!("读取集合名失败：{e}")))?;
        let nlen = u32::from_le_bytes(u32buf) as usize;
        if nlen == 0 || nlen > 1024 {
            return Err(AppError::msg("归档里的集合名长度异常"));
        }
        let mut name = vec![0u8; nlen];
        file.read_exact(&mut name)
            .map_err(|e| AppError::msg(format!("读取集合名失败：{e}")))?;
        let name =
            String::from_utf8(name).map_err(|e| AppError::msg(format!("集合名编码错误：{e}")))?;
        let coll = db.collection::<MongoDoc>(&name);
        if drop {
            let _ = coll.drop().await;
        }
        let mut batch: Vec<MongoDoc> = Vec::new();
        loop {
            file.read_exact(&mut u32buf)
                .map_err(|e| AppError::msg(format!("读取文档长度失败：{e}")))?;
            let len = u32::from_le_bytes(u32buf) as usize;
            if len == 0 {
                break;
            }
            // BSON 单文档上限 16MB；超过这个值一定是坏文件或恶意构造。
            if len > 16 * 1024 * 1024 {
                return Err(AppError::msg("归档里的文档长度异常"));
            }
            let mut raw = vec![0u8; len];
            file.read_exact(&mut raw)
                .map_err(|e| AppError::msg(format!("读取文档失败：{e}")))?;
            let doc: MongoDoc = mongodb::bson::from_slice(&raw)
                .map_err(|e| AppError::msg(format!("解析 BSON 失败：{e}")))?;
            batch.push(doc);
            if batch.len() >= 1000 {
                let n = batch.len();
                coll.insert_many(std::mem::take(&mut batch))
                    .await
                    .map_err(|e| AppError::msg(format!("写入集合 {name} 失败：{e}")))?;
                total += n as u64;
            }
        }
        if !batch.is_empty() {
            let n = batch.len();
            coll.insert_many(batch)
                .await
                .map_err(|e| AppError::msg(format!("写入集合 {name} 失败：{e}")))?;
            total += n as u64;
        }
    }
    Ok(total)
}

// ---------------------------------------------------------------- 事件

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum QueryEvent {
    Started {
        query_id: String,
        stmt_index: usize,
        sql: String,
        columns: Vec<ColumnMeta>,
    },
    Page {
        stmt_index: usize,
        rows: Vec<Vec<CellValue>>,
    },
    Finished {
        stmt_index: usize,
        summary: ExecSummary,
    },
    Done {
        summary: ExecSummary,
    },
    Error {
        message: String,
    },
}

struct ChannelSink {
    ch: Channel<QueryEvent>,
}

impl PageSink for ChannelSink {
    fn started(&mut self, query_id: &str, stmt_index: usize, sql: &str, columns: &[ColumnMeta]) {
        let _ = self.ch.send(QueryEvent::Started {
            query_id: query_id.to_string(),
            stmt_index,
            sql: sql.to_string(),
            columns: columns.to_vec(),
        });
    }
    fn page(&mut self, stmt_index: usize, rows: Vec<Vec<CellValue>>) {
        let _ = self.ch.send(QueryEvent::Page { stmt_index, rows });
    }
    fn finished(&mut self, stmt_index: usize, summary: &ExecSummary) {
        let _ = self.ch.send(QueryEvent::Finished {
            stmt_index,
            summary: summary.clone(),
        });
    }
    fn failed(&mut self, message: &str) {
        let _ = self.ch.send(QueryEvent::Error {
            message: message.to_string(),
        });
    }
}

/// 记录一条命令监控条目。
///
/// 只记录用户主动执行的 SQL（查询 / DDL-DML / 运行文件），
/// 不记录内部元数据查询，避免监控被刷屏。
#[allow(clippy::too_many_arguments)]
fn record_command(
    connection_id: &str,
    sql: &str,
    started_ms: i64,
    duration_ms: u64,
    rows: u64,
    affected: u64,
    success: bool,
    error: Option<String>,
    source: &str,
) {
    crate::command_monitor::record(crate::command_monitor::CommandEntry {
        id: 0,
        connection_id: connection_id.to_string(),
        sql: sql.to_string(),
        started_at: started_ms,
        duration_ms,
        rows,
        affected,
        success,
        error,
        source: source.to_string(),
    });
}

// ---------------------------------------------------------------- 连接配置

#[tauri::command]
pub fn connections_list(state: State<'_, AppState>) -> Result<Vec<ConnectionRow>> {
    state.store.list_connections()
}

#[tauri::command]
pub fn connection_save(
    state: State<'_, AppState>,
    input: ConnectionInput,
) -> Result<ConnectionRow> {
    state.store.save_connection(input)
}

#[tauri::command]
pub async fn connection_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    // 先关会话再删配置：否则直接调用命令（或前端异常）会留下活连接和隧道。
    state.sessions.close(&id).await;
    state.store.delete_connection(&id)
}

/// 导出连接配置文件（**不含任何密码**，见 connprofile 模块文档）。
///
/// 不传 `ids` 就导出全部连接。
#[tauri::command]
pub fn connection_export(state: State<'_, AppState>, ids: Option<Vec<String>>) -> Result<String> {
    let all = state.store.list_connections()?;
    let picked: Vec<ConnectionRow> = match ids {
        Some(list) if !list.is_empty() => all
            .into_iter()
            .filter(|c| list.iter().any(|id| id == &c.id))
            .collect(),
        _ => all,
    };
    if picked.is_empty() {
        return Err(crate::error::AppError::BadInput("没有可导出的连接".into()));
    }
    crate::connprofile::export(&picked, env!("CARGO_PKG_VERSION"))
}

/// 导入连接配置文件，返回导入摘要。
///
/// 重名不覆盖，自动加 ` (2)` 后缀；密码需要用户事后补填。
#[tauri::command]
pub fn connection_import(
    state: State<'_, AppState>,
    json: String,
) -> Result<crate::connprofile::ImportSummary> {
    let existing: Vec<String> = state
        .store
        .list_connections()?
        .into_iter()
        .map(|c| c.name)
        .collect();
    let (inputs, summary) = crate::connprofile::parse(&json, &existing)?;
    for input in inputs {
        state.store.save_connection(input)?;
    }
    Ok(summary)
}

#[tauri::command]
pub async fn connection_test(state: State<'_, AppState>, input: ConnectionInput) -> Result<String> {
    let mut cfg = resolve_config(&state, &input)?;
    if matches!(cfg.kind, DbKind::Snowflake | DbKind::Sqlite) {
        cfg.ssh = None;
        cfg.proxy = None;
    }
    let driver = crate::driver::driver_for(cfg.kind)?;

    // SSH 和代理都要改写目标地址，串起来语义不清；和 SessionManager 保持同一规则。
    if cfg.ssh.is_some() && cfg.proxy.as_ref().is_some_and(|p| p.is_usable()) {
        return Err(AppError::BadInput(
            "SSH 隧道和代理不能同时启用，请只保留一个".into(),
        ));
    }

    // 有代理配置时先建临时转发，测完即关
    let proxy = match cfg.proxy.clone().filter(|p| p.is_usable()) {
        Some(p) => {
            let t = crate::proxy::ProxyTunnel::open(&p, &cfg.host, cfg.port).await?;
            cfg.host = "127.0.0.1".into();
            cfg.port = t.local_port;
            Some(t)
        }
        None => None,
    };

    // 有 SSH 配置时先建临时隧道，测完即关
    let tunnel = match cfg.ssh.clone() {
        Some(ssh) => match SshTunnel::open(&ssh, &cfg.host, cfg.port).await {
            Ok(t) => {
                cfg.host = "127.0.0.1".into();
                cfg.port = t.local_port;
                Some(t)
            }
            Err(e) => {
                if let Some(p) = &proxy {
                    p.close().await;
                }
                return Err(e);
            }
        },
        None => None,
    };

    let res = driver.test(&cfg).await;
    if let Some(t) = tunnel {
        t.close().await;
    }
    if let Some(p) = proxy {
        p.close().await;
    }
    res
}

fn resolve_config(state: &State<'_, AppState>, input: &ConnectionInput) -> Result<ConnConfig> {
    if let Some(id) = input.id.as_ref().filter(|s| !s.is_empty())
        && input
            .password
            .as_ref()
            .map(|p| p.is_empty())
            .unwrap_or(true)
        && let Ok(mut cfg) = state.store.conn_config(id)
    {
        // 编辑已有连接时，表单里的类型 / 隧道配置也要覆盖旧值。
        // 否则「改了数据源类型但密码留空」会拿旧类型去测试。
        cfg.kind = input.kind;
        cfg.host = input.host.clone();
        cfg.port = input.port.unwrap_or(cfg.port);
        cfg.username = input.username.clone();
        cfg.database = input.database.clone();
        cfg.ssl = input.ssl;
        cfg.ssl_mode = input.ssl_mode.clone().unwrap_or_default();
        cfg.ssl_ca = input.ssl_ca.clone();
        cfg.ssl_cert = input.ssl_cert.clone();
        cfg.ssl_key = input.ssl_key.clone();
        cfg.charset = input.charset.clone();
        cfg.connect_timeout_secs = input.connect_timeout_secs;
        cfg.file = input.file.clone();
        cfg.ssh = input.ssh.as_ref().map(build_ssh);
        cfg.proxy = input.proxy.as_ref().and_then(build_proxy);
        return Ok(cfg);
    }
    Ok(ConnConfig {
        kind: input.kind,
        host: input.host.clone(),
        port: input.port.unwrap_or_else(|| input.kind.default_port()),
        username: input.username.clone(),
        password: input.password.clone().unwrap_or_default(),
        database: input.database.clone(),
        ssl: input.ssl,
        ssl_mode: input.ssl_mode.clone().unwrap_or_default(),
        ssl_ca: input.ssl_ca.clone(),
        ssl_cert: input.ssl_cert.clone(),
        ssl_key: input.ssl_key.clone(),
        charset: input.charset.clone(),
        connect_timeout_secs: input.connect_timeout_secs,
        file: input.file.clone(),
        ssh: input.ssh.as_ref().map(build_ssh),
        proxy: input.proxy.as_ref().and_then(build_proxy),
        legacy_syntax: input.legacy_syntax.unwrap_or(false),
    })
}

/// 前端代理表单 -> 隧道配置（主机为空视为不使用代理）
fn build_proxy(pi: &crate::store::ProxyInput) -> Option<crate::proxy::ProxyConfig> {
    if pi.host.trim().is_empty() {
        return None;
    }
    Some(crate::proxy::ProxyConfig {
        kind: if pi.kind.trim().is_empty() {
            "socks5".into()
        } else {
            pi.kind.trim().to_ascii_lowercase()
        },
        host: pi.host.trim().to_string(),
        port: pi.port,
        username: pi.username.clone().filter(|u| !u.trim().is_empty()),
        password: pi.password.clone().filter(|p| !p.is_empty()),
    })
}

/// 前端 SSH 表单 -> 隧道配置
fn build_ssh(si: &crate::store::SshInput) -> SshConfig {
    let auth = if si.auth_type == "key" {
        SshAuth::Key {
            path: si.key_path.clone().unwrap_or_default(),
            passphrase: si.passphrase.clone().filter(|p| !p.is_empty()),
        }
    } else {
        SshAuth::Password {
            password: si.password.clone().unwrap_or_default(),
        }
    };
    SshConfig {
        host: si.host.clone(),
        port: if si.port == 0 { 22 } else { si.port },
        username: si.username.clone(),
        auth,
        strict_host_key: false,
    }
}

// ---------------------------------------------------------------- 会话

#[derive(Debug, Serialize)]
pub struct SessionInfo {
    pub session_id: String,
    pub kind: DbKind,
    pub version: String,
    /// 连接配置里的默认数据库（用于 SQL 补全的 schema 选择）
    pub database: Option<String>,
}

#[tauri::command]
pub async fn session_open(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<SessionInfo> {
    let mut cfg = state.store.conn_config(&connection_id)?;
    if matches!(cfg.kind, DbKind::Snowflake | DbKind::Sqlite) {
        cfg.ssh = None;
        cfg.proxy = None;
    }
    let database = cfg.database.clone();
    // 已存在就复用，不报错。
    //
    // 前端可能因为页面重载 / 对话框重复打开而丢掉本地会话状态，
    // 此时后端还握着连接。以前这里直接返回「该会话已存在，请先断开再重连」，
    // 用户就卡在「界面未连接、点连接又报错」的死角。
    let conn = match state.sessions.existing(&connection_id) {
        Some(c) => c,
        None => state.sessions.open(&connection_id, cfg).await?,
    };
    Ok(SessionInfo {
        session_id: connection_id,
        kind: conn.kind(),
        version: conn.server_version(),
        database,
    })
}

/// 当前活着的会话 id。前端启动 / 页面重载后用它把会话认领回来。
#[tauri::command]
pub fn session_list(state: State<'_, AppState>) -> Vec<String> {
    state.sessions.ids()
}

#[tauri::command]
pub async fn session_close(state: State<'_, AppState>, session_id: String) -> Result<()> {
    state.sessions.close(&session_id).await;
    Ok(())
}

// ---------------------------------------------------------------- 查询

/// 扫描 SQL 里的 `:name` 参数（跳过字符串 / 注释 / PG 的 `::` 转换）。
#[tauri::command]
pub fn query_params_scan(sql: String) -> Vec<crate::params::Param> {
    crate::params::scan(&sql)
}

/// 用给定值替换 `:name` 参数，返回可直接执行的 SQL。
#[tauri::command]
pub fn query_params_apply(
    state: State<'_, AppState>,
    session_id: String,
    sql: String,
    values: Vec<crate::params::ParamValue>,
) -> Result<String> {
    let conn = state.sessions.get(&session_id)?;
    let map = crate::params::to_cell_values(&values)?;
    crate::params::substitute(&sql, &map, conn.dialect())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn query_execute(
    state: State<'_, AppState>,
    on_event: Channel<QueryEvent>,
    session_id: String,
    sql: String,
    // 当前库上下文：用户在某个库下打开查询标签，直接写裸表名时要靠它。
    database: Option<String>,
    query_id: Option<String>,
    page_size: Option<usize>,
    max_rows: Option<u64>,
) -> Result<ExecSummary> {
    let conn = state.sessions.get(&session_id)?;
    // 前端会传自己生成的 id，这样「取消」按钮能命中正在跑的查询。
    // 没传（旧前端 / 其它调用方）时退回后端生成。
    let query_id = query_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let started_at = chrono::Utc::now().timestamp();
    let started_ms = chrono::Utc::now().timestamp_millis();
    let t0 = Instant::now();

    let mut sink = ChannelSink {
        ch: on_event.clone(),
    };

    let result = conn
        .execute(
            &query_id,
            &sql,
            database.as_deref(),
            page_size.unwrap_or(500),
            max_rows.unwrap_or(200_000),
            &mut sink,
        )
        .await;

    let elapsed = t0.elapsed().as_millis() as i64;
    match &result {
        Ok(summary) => {
            let _ = state.store.record_history(
                &session_id,
                &sql,
                started_at,
                elapsed,
                summary.rows as i64,
                true,
                None,
            );
            record_command(
                &session_id,
                &sql,
                started_ms,
                elapsed as u64,
                summary.rows,
                summary.affected,
                true,
                None,
                "query",
            );
            let _ = on_event.send(QueryEvent::Done {
                summary: summary.clone(),
            });
        }
        Err(e) => {
            let _ = state.store.record_history(
                &session_id,
                &sql,
                started_at,
                elapsed,
                0,
                false,
                Some(&e.to_string()),
            );
            record_command(
                &session_id,
                &sql,
                started_ms,
                elapsed as u64,
                0,
                0,
                false,
                Some(e.to_string()),
                "query",
            );
        }
    }
    result
}

#[tauri::command]
pub async fn query_cancel(
    state: State<'_, AppState>,
    session_id: String,
    query_id: String,
) -> Result<()> {
    state.sessions.get(&session_id)?.cancel(&query_id).await
}

/// 执行不关心结果集的语句（DDL / DML），返回影响行数
#[tauri::command]
pub async fn sql_exec(state: State<'_, AppState>, session_id: String, sql: String) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let stmts = conn.dialect().split_statements(&sql);
    let mut total = 0u64;
    for s in stmts {
        // 用 has_sql 而不是 starts_with("--")：
        // 「注释 + 语句」是一整块，按前缀判断会把整条语句吞掉
        if !crate::driver::sql_split::has_sql(&s) {
            continue;
        }
        let started_ms = chrono::Utc::now().timestamp_millis();
        let t0 = Instant::now();
        match conn.exec(&s).await {
            Ok(n) => {
                total += n;
                record_command(
                    &session_id,
                    &s,
                    started_ms,
                    t0.elapsed().as_millis() as u64,
                    0,
                    n,
                    true,
                    None,
                    "exec",
                );
            }
            Err(e) => {
                record_command(
                    &session_id,
                    &s,
                    started_ms,
                    t0.elapsed().as_millis() as u64,
                    0,
                    0,
                    false,
                    Some(e.to_string()),
                    "exec",
                );
                return Err(e);
            }
        }
    }
    Ok(total)
}

/// 运行命令文件：逐条执行，返回每条的结果。
///
/// 与 `sql_exec` 的区别：
/// - 逐条上报结果（前端能显示「第 N/M 条」）
/// - `continue_on_error` 时单条失败不中断，把错误记下来继续
#[derive(Debug, Clone, Serialize)]
pub struct RunFileStep {
    pub index: usize,
    pub sql: String,
    pub ok: bool,
    pub affected: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunFileResult {
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub steps: Vec<RunFileStep>,
}

#[tauri::command]
pub async fn run_sql_file(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    continue_on_error: bool,
    max_steps: Option<usize>,
) -> Result<RunFileResult> {
    let conn = state.sessions.get(&session_id)?;
    let raw = std::fs::read(&path)?;
    let text = String::from_utf8(raw)
        .map_err(|_| AppError::msg("SQL 文件不是有效的 UTF-8，请转换编码后再执行"))?;
    let text = text.trim_start_matches('\u{feff}').to_string();

    let mut stmts = conn.dialect().split_statements(&text);
    stmts.retain(|s| crate::driver::sql_split::has_sql(s));
    if let Some(cap) = max_steps {
        stmts.truncate(cap);
    }

    let total = stmts.len();
    let mut steps = Vec::with_capacity(total);
    let mut succeeded = 0usize;
    let mut failed = 0usize;

    let cancel = std::sync::atomic::AtomicBool::new(false);
    let results = conn.run_script(&stmts, continue_on_error, &cancel).await;
    for (index, (sql, step)) in stmts.into_iter().zip(results).enumerate() {
        let started_ms = step.started_ms;
        match step.result {
            Ok(n) => {
                succeeded += 1;
                record_command(
                    &session_id,
                    &sql,
                    started_ms,
                    step.elapsed_ms,
                    0,
                    n,
                    true,
                    None,
                    "file",
                );
                steps.push(RunFileStep {
                    index,
                    sql,
                    ok: true,
                    affected: n,
                    error: None,
                });
            }
            Err(e) => {
                failed += 1;
                record_command(
                    &session_id,
                    &sql,
                    started_ms,
                    step.elapsed_ms,
                    0,
                    0,
                    false,
                    Some(e.to_string()),
                    "file",
                );
                steps.push(RunFileStep {
                    index,
                    sql,
                    ok: false,
                    affected: 0,
                    error: Some(e.to_string()),
                });
                if !continue_on_error {
                    break;
                }
            }
        }
    }

    Ok(RunFileResult {
        total,
        succeeded,
        failed,
        steps,
    })
}

// ---------------------------------------------------------------- 库内查找

#[tauri::command]
pub async fn db_search(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    options: crate::search::SearchOptions,
) -> Result<crate::search::SearchResult> {
    let conn = state.sessions.get(&session_id)?;
    crate::search::search(conn.as_ref(), &database, &options).await
}

// ---------------------------------------------------------------- 代码段

#[tauri::command]
pub fn snippet_list(state: State<'_, AppState>) -> Result<Vec<crate::snippet::Snippet>> {
    crate::snippet::list_snippets(&state.store)
}

#[tauri::command]
pub fn snippet_save(
    state: State<'_, AppState>,
    input: crate::snippet::SnippetInput,
) -> Result<crate::snippet::Snippet> {
    crate::snippet::save_snippet(&state.store, input)
}

#[tauri::command]
pub fn snippet_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    crate::snippet::delete_snippet(&state.store, &id)
}

// ---------------------------------------------------------------- 收藏夹

#[tauri::command]
pub fn favorite_list(state: State<'_, AppState>) -> Result<Vec<crate::snippet::Favorite>> {
    crate::snippet::list_favorites(&state.store)
}

#[tauri::command]
pub fn favorite_save(
    state: State<'_, AppState>,
    input: crate::snippet::FavoriteInput,
) -> Result<crate::snippet::Favorite> {
    crate::snippet::save_favorite(&state.store, input)
}

#[tauri::command]
pub fn favorite_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    crate::snippet::delete_favorite(&state.store, id.as_str())
}

// ---------------------------------------------------------------- 元数据

#[tauri::command]
pub async fn meta_databases(state: State<'_, AppState>, session_id: String) -> Result<Vec<String>> {
    state.sessions.get(&session_id)?.list_databases().await
}

#[tauri::command]
pub async fn meta_tables(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
) -> Result<Vec<TableInfo>> {
    state
        .sessions
        .get(&session_id)?
        .list_tables(&database)
        .await
}

/// 表空间列表（懒加载）。
///
/// 单独一个命令而不是塞进 `meta_tables`：MySQL 的 `INNODB_TABLESPACES`
/// 在大库上要 16~21 秒，不能阻塞对象树首屏。
#[tauri::command]
pub async fn meta_tablespaces(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
) -> Result<Vec<TableInfo>> {
    state
        .sessions
        .get(&session_id)?
        .list_tablespaces(&database)
        .await
}

/// 取某一列的去重值（列头筛选下拉里的值列表用）。
///
/// 只取前 `limit` 个，避免大表把内存打爆；调用方通过 `truncated` 判断是否还有更多。
#[derive(Debug, Clone, serde::Serialize)]
pub struct DistinctValues {
    pub values: Vec<Option<String>>,
    pub truncated: bool,
}

#[tauri::command]
pub async fn column_distinct_values(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    column: String,
    limit: Option<u64>,
) -> Result<DistinctValues> {
    let conn = state.sessions.get(&session_id)?;
    let d = conn.dialect();
    let limit = limit.unwrap_or(200).clamp(1, 1000);
    let sql = d.distinct_values(&database, &table, &column, limit + 1);
    let (_, rows) = conn.query_rows(&sql, limit + 1).await?;
    let truncated = rows.len() as u64 > limit;
    let values = rows
        .into_iter()
        .take(limit as usize)
        .map(|r| r.first().and_then(|v| v.as_text()))
        .collect();
    Ok(DistinctValues { values, truncated })
}

#[tauri::command]
pub async fn meta_columns(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<Vec<ColumnInfo>> {
    state
        .sessions
        .get(&session_id)?
        .list_columns(&database, &table)
        .await
}

#[tauri::command]
pub async fn meta_indexes(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<Vec<IndexInfo>> {
    state
        .sessions
        .get(&session_id)?
        .list_indexes(&database, &table)
        .await
}

#[tauri::command]
pub async fn meta_foreign_keys(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
) -> Result<Vec<ForeignKeyInfo>> {
    state
        .sessions
        .get(&session_id)?
        .list_foreign_keys(&database)
        .await
}

#[tauri::command]
pub async fn object_drop(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    name: String,
    kind: String,
) -> Result<()> {
    state
        .sessions
        .get(&session_id)?
        .drop_object(&database, &name, &kind)
        .await
}

#[tauri::command]
pub async fn meta_object_ddl(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    name: String,
    kind: String,
) -> Result<String> {
    state
        .sessions
        .get(&session_id)?
        .object_ddl(&database, &name, &kind)
        .await
}

#[tauri::command]
pub async fn meta_ddl(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<String> {
    state
        .sessions
        .get(&session_id)?
        .table_ddl(&database, &table)
        .await
}

#[tauri::command]
pub async fn meta_primary_key(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<Vec<String>> {
    state
        .sessions
        .get(&session_id)?
        .primary_key(&database, &table)
        .await
}

// ---------------------------------------------------------------- 数据浏览 / 编辑

#[derive(Debug, Serialize)]
pub struct DataPage {
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<CellValue>>,
    pub total: Option<u64>,
    pub sql: String,
}

// 参数多是因为分页 / 筛选 / 排序都要跨 IPC 传；拆成结构体会让前端契约更绕。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn data_page(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    limit: Option<u64>,
    offset: Option<u64>,
    order_by: Option<String>,
    filter: Option<String>,
    // 是否统计总行数。翻页 / 排序时传 false 复用前端已有的 total，
    // 避免对大表反复执行 COUNT(*)。
    with_total: Option<bool>,
) -> Result<DataPage> {
    let conn = state.sessions.get(&session_id)?;
    let d = conn.dialect();
    let limit = limit.unwrap_or(200);
    let offset = offset.unwrap_or(0);
    let sql = d.select_page(
        &database,
        &table,
        limit,
        offset,
        order_by.as_deref(),
        filter.as_deref(),
    );
    let (columns, rows) = conn.query_rows(&sql, limit).await?;
    let total = if with_total.unwrap_or(true) {
        conn.query_rows(&d.count_sql(&database, &table, filter.as_deref()), 1)
            .await
            .ok()
            .and_then(|(_, r)| {
                r.first()
                    .and_then(|row| row.first().and_then(|v| v.as_text()))
            })
            .and_then(|s| s.parse::<u64>().ok())
    } else {
        None
    };
    Ok(DataPage {
        columns,
        rows,
        total,
        sql,
    })
}

#[derive(Debug, Serialize)]
pub struct RowOpResult {
    pub sql: String,
    pub affected: u64,
}

#[tauri::command]
pub async fn row_insert(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    values: Vec<(String, CellValue)>,
) -> Result<RowOpResult> {
    let conn = state.sessions.get(&session_id)?;
    let sql = conn.dialect().insert_row(&database, &table, &values);
    let affected = conn.exec_row(&sql).await?;
    Ok(RowOpResult { sql, affected })
}

fn validate_row_key(keys: &[String], pk: &[(String, CellValue)]) -> Result<()> {
    if keys.is_empty()
        || pk.len() != keys.len()
        || keys
            .iter()
            .any(|k| pk.iter().filter(|(name, _)| name == k).count() != 1)
    {
        return Err(AppError::msg("主键不完整或表结构已变更，请重新打开表"));
    }
    if pk
        .iter()
        .any(|(_, value)| matches!(value, CellValue::Null | CellValue::Bytes { .. }))
    {
        return Err(AppError::msg("主键为空或仅有二进制预览，无法安全定位记录"));
    }
    Ok(())
}

async fn checked_row_write(conn: &dyn Connection, sql: String) -> Result<RowOpResult> {
    let affected = conn.exec_row(&sql).await?;
    if affected == 0 {
        return Err(AppError::msg(
            "未修改记录：数据可能已被修改或删除，请刷新后确认",
        ));
    }
    if affected != 1 {
        return Err(AppError::msg(format!(
            "实际影响 {affected} 行，请立即核对数据"
        )));
    }
    Ok(RowOpResult { sql, affected })
}

#[tauri::command]
pub async fn row_update(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    set: Vec<(String, CellValue)>,
    pk: Vec<(String, CellValue)>,
    original: Vec<(String, CellValue)>,
) -> Result<RowOpResult> {
    let conn = state.sessions.get(&session_id)?;
    let keys = conn.primary_key(&database, &table).await?;
    let sql = grid_update_sql(conn.as_ref(), &database, &table, &keys, set, pk, original)?;
    checked_row_write(conn.as_ref(), sql).await
}

type CellPairs = Vec<(String, CellValue)>;

fn grid_update_sql(
    conn: &dyn Connection,
    database: &str,
    table: &str,
    keys: &[String],
    set: CellPairs,
    pk: CellPairs,
    original: CellPairs,
) -> Result<String> {
    validate_row_key(keys, &pk)?;
    if set.is_empty()
        || set.len() != original.len()
        || set
            .iter()
            .zip(&original)
            .any(|((name, _), (old_name, old))| {
                name != old_name || matches!(old, CellValue::Bytes { .. })
            })
    {
        return Err(AppError::msg("缺少完整的原字段值，无法检查并发修改"));
    }
    let mut conditions = pk;
    conditions.extend(
        original
            .into_iter()
            .filter(|(name, _)| !keys.contains(name)),
    );
    Ok(conn
        .dialect()
        .update_row(database, table, &set, &conditions))
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum GridChange {
    Update {
        pk: CellPairs,
        set: CellPairs,
        original: CellPairs,
    },
    Delete {
        pk: CellPairs,
    },
}

#[tauri::command]
pub async fn row_batch(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    changes: Vec<GridChange>,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    apply_grid_batch(conn.as_ref(), database, table, changes).await
}

pub async fn apply_grid_batch(
    conn: &dyn Connection,
    database: String,
    table: String,
    changes: Vec<GridChange>,
) -> Result<u64> {
    if changes.is_empty() {
        return Ok(0);
    }
    let keys = conn.primary_key(&database, &table).await?;
    let mut writes = Vec::with_capacity(changes.len());
    for change in changes {
        let sql = match change {
            GridChange::Update { pk, set, original } => {
                if set.iter().any(|(name, _)| keys.contains(name)) {
                    return Err(AppError::msg("批量写入不能修改主键"));
                }
                grid_update_sql(conn, &database, &table, &keys, set, pk, original)?
            }
            GridChange::Delete { pk } => {
                validate_row_key(&keys, &pk)?;
                conn.dialect().delete_row(&database, &table, &pk)
            }
        };
        writes.push(Ok((1, sql)));
    }
    conn.write_atomic(crate::driver::atomic::WriteBatch {
        database,
        table,
        clear: None,
        expected: writes.len() as u64,
        writes: Box::new(writes.into_iter()),
        cancel: Default::default(),
    })
    .await
}

#[tauri::command]
pub async fn row_delete(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    pk: Vec<(String, CellValue)>,
) -> Result<RowOpResult> {
    let conn = state.sessions.get(&session_id)?;
    validate_row_key(&conn.primary_key(&database, &table).await?, &pk)?;
    let sql = conn.dialect().delete_row(&database, &table, &pk);
    checked_row_write(conn.as_ref(), sql).await
}

// ---------------------------------------------------------------- 表设计器

#[tauri::command]
pub fn table_preview_create(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    spec: TableSpec,
) -> Result<Vec<String>> {
    let conn = state.sessions.get(&session_id)?;
    Ok(conn.dialect().create_table(&database, &spec))
}

#[tauri::command]
pub fn table_preview_alter(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    desired: TableSpec,
    original: TableSpec,
) -> Result<Vec<String>> {
    let conn = state.sessions.get(&session_id)?;
    Ok(conn
        .dialect()
        .alter_table(&database, &table, &desired, &original))
}

#[tauri::command]
pub async fn table_drop(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let sql = conn.dialect().drop_table(&database, &table);
    conn.exec(&sql).await
}

#[tauri::command]
pub async fn table_truncate(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let stmts = conn.dialect().truncate_statements(&database, &table);
    let mut affected = 0;
    for (i, sql) in stmts.iter().enumerate() {
        match conn.exec(sql).await {
            Ok(n) => affected = affected.max(n),
            // 第一条是主操作，失败必须报错；
            // 后续是收尾语句（SQLite 重置 sqlite_sequence），
            // 表没有 AUTOINCREMENT 时 sqlite_sequence 根本不存在，失败属正常
            Err(e) if i > 0 => {
                let _ = e;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(affected)
}

// ---------------------------------------------------------------- 导出

#[tauri::command]
pub async fn export_query(
    state: State<'_, AppState>,
    session_id: String,
    sql: String,
    path: String,
    format: ExportFormat,
    table: Option<String>,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let (columns, rows) = conn.query_rows(&sql, 1_000_000).await?;
    let p = export::check_path(&path)?;
    export::export(
        &p,
        format,
        table.as_deref().unwrap_or("exported"),
        &columns,
        &rows,
        conn.dialect(),
    )
}

// ---------------------------------------------------------------- 历史

#[tauri::command]
pub fn history_list(state: State<'_, AppState>, limit: Option<i64>) -> Result<Vec<HistoryRow>> {
    state.store.list_history(limit.unwrap_or(200))
}

/// 命令监控：最近的用户执行记录（新的在前）。
#[tauri::command]
pub fn command_monitor_list(limit: Option<usize>) -> Vec<crate::command_monitor::CommandEntry> {
    crate::command_monitor::list(limit.unwrap_or(300))
}

#[tauri::command]
pub fn command_monitor_clear() -> Result<()> {
    crate::command_monitor::clear();
    Ok(())
}

#[tauri::command]
pub fn log_dir() -> Result<String> {
    crate::logging::dir()
        .map(|p| p.display().to_string())
        .ok_or_else(|| AppError::msg("日志目录未初始化"))
}

#[tauri::command]
pub fn log_file() -> Result<String> {
    crate::logging::current_file()
        .map(|p| p.display().to_string())
        .ok_or_else(|| AppError::msg("日志文件未初始化"))
}

/// 前端调试日志入口（选项 → 高级 → 输出调试日志）。
///
/// 只写本地 tracing 文件，不落库、不上传。消息截断到 4000 字符，
/// 避免误把整段结果集写进日志。
#[tauri::command]
pub fn log_client(level: String, message: String) -> Result<()> {
    let msg: String = message.chars().take(4000).collect();
    match level.as_str() {
        "error" => tracing::error!(target: "dbstudio_ui", "{msg}"),
        "warn" => tracing::warn!(target: "dbstudio_ui", "{msg}"),
        "debug" => tracing::debug!(target: "dbstudio_ui", "{msg}"),
        _ => tracing::info!(target: "dbstudio_ui", "{msg}"),
    }
    Ok(())
}

#[tauri::command]
pub fn driver_capabilities(kind: DbKind) -> Result<crate::driver::DriverCapabilities> {
    Ok(crate::driver::capabilities_for(kind))
}

#[tauri::command]
pub fn app_info() -> Result<serde_json::Value> {
    Ok(serde_json::json!({
        "name": "DB Studio",
        "version": env!("CARGO_PKG_VERSION"),
        "author": "Damao",
        "drivers": [
            "mysql", "mariadb", "postgres", "sqlite", "sqlserver", "redis",
            "mongodb", "gauss", "oracle", "snowflake", "dm"
        ],
        // 编译时间（Unix 秒）。用来判断当前跑的是不是旧二进制 ——
        // 后端命令报 "not found" 时，先看这个时间对不对。
        "build_time": env!("DBSTUDIO_BUILD_TS").parse::<u64>().unwrap_or(0),
    }))
}

// ---------------------------------------------------------------- AI 助手

#[tauri::command]
pub fn ai_config_get(state: State<'_, AppState>) -> Result<crate::ai::AiConfig> {
    Ok(crate::ai::load_config(&state.store))
}

#[tauri::command]
pub fn ai_config_save(
    state: State<'_, AppState>,
    input: crate::ai::AiConfigInput,
) -> Result<crate::ai::AiConfig> {
    crate::ai::save_config(&state.store, input)
}

#[tauri::command]
pub fn ai_provider_presets() -> Vec<(String, String, String)> {
    crate::ai::provider_presets()
}

/// 发一轮对话。系统提示词由后端按上下文组装，前端只传用户/助手消息。
#[tauri::command]
pub async fn ai_chat(
    state: State<'_, AppState>,
    messages: Vec<crate::ai::ChatMessage>,
    context: Option<crate::ai::AiContext>,
) -> Result<crate::ai::AiReply> {
    // 先把配置读出来再 await，避免把 State 跨 await 持有
    let cfg = crate::ai::load_config(&state.store);
    let mut all = Vec::with_capacity(messages.len() + 1);
    all.push(crate::ai::ChatMessage {
        role: "system".into(),
        content: crate::ai::build_system_prompt(&context.unwrap_or_default()),
    });
    all.extend(messages);
    crate::ai::chat(&cfg, &all).await
}

/// 测试连接。传了 `input` 就测当前表单（含还没保存的 key），否则测已保存配置。
#[tauri::command]
pub async fn ai_test(
    state: State<'_, AppState>,
    input: Option<crate::ai::AiConfigInput>,
) -> Result<String> {
    match input {
        Some(i) => {
            let cfg = crate::ai::config_from_input(&i);
            let key = i.api_key.as_deref().filter(|k| !k.trim().is_empty());
            crate::ai::test(&cfg, key).await
        }
        None => {
            let cfg = crate::ai::load_config(&state.store);
            crate::ai::test(&cfg, None).await
        }
    }
}

/// 启动时命令行里带的 `dbstudio://connect?...` URI（没有则 None）。
///
/// 前端挂载时调一次，用来预填「新建连接」对话框。
/// 只做字符串透传，解析在前端 `lib/uri.ts` 里做（便于单测）。
#[tauri::command]
pub fn startup_uri() -> Result<Option<String>> {
    Ok(std::env::args().find(|a| a.starts_with("dbstudio://")))
}

// ---------------------------------------------------------------- 数据传输

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum TransferEvent {
    Started {
        source_columns: Vec<String>,
        target_columns: Vec<String>,
    },
    Progress {
        rows: u64,
        elapsed_ms: u64,
    },
    Log {
        message: String,
    },
    Done {
        rows: u64,
        elapsed_ms: u64,
    },
    Error {
        message: String,
    },
}

struct ChannelTransferSink {
    ch: Channel<TransferEvent>,
}

impl TransferSink for ChannelTransferSink {
    fn started(&mut self, source_columns: &[ColumnMeta], target_columns: &[String]) {
        let _ = self.ch.send(TransferEvent::Started {
            source_columns: source_columns.iter().map(|c| c.name.clone()).collect(),
            target_columns: target_columns.to_vec(),
        });
    }
    fn progress(&mut self, rows: u64, elapsed_ms: u64) {
        let _ = self.ch.send(TransferEvent::Progress { rows, elapsed_ms });
    }
    fn log(&mut self, message: &str) {
        let _ = self.ch.send(TransferEvent::Log {
            message: message.to_string(),
        });
    }
    fn finished(&mut self, rows: u64, elapsed_ms: u64) {
        let _ = self.ch.send(TransferEvent::Done { rows, elapsed_ms });
    }
    fn failed(&mut self, message: &str) {
        let _ = self.ch.send(TransferEvent::Error {
            message: message.to_string(),
        });
    }
}

#[derive(Debug, Serialize)]
pub struct TransferPreview {
    pub source_columns: Vec<ColumnMeta>,
    pub sample: Vec<Vec<CellValue>>,
    pub sql: String,
}

/// 预览源查询的列与样例行
#[tauri::command]
pub async fn transfer_preview(
    state: State<'_, AppState>,
    session_id: String,
    sql: String,
    limit: Option<u64>,
) -> Result<TransferPreview> {
    let conn = state.sessions.get(&session_id)?;
    let n = limit.unwrap_or(20);
    let preview_sql = conn
        .dialect()
        .limit_offset(sql.trim().trim_end_matches(';'), n, 0);
    let (source_columns, sample) = conn.query_rows(&preview_sql, n).await?;
    Ok(TransferPreview {
        source_columns,
        sample,
        sql: preview_sql,
    })
}

#[tauri::command]
pub async fn transfer_start(
    state: State<'_, AppState>,
    on_event: Channel<TransferEvent>,
    transfer_id: String,
    spec: TransferSpec,
) -> Result<u64> {
    let source = state.sessions.get(&spec.source_session)?;
    let target = state.sessions.get(&spec.target_session)?;

    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut transfers = state.transfers.lock().unwrap();
        if transfer_id.trim().is_empty() || transfers.contains_key(&transfer_id) {
            return Err(AppError::msg("传输任务 ID 为空或重复"));
        }
        transfers.insert(transfer_id.clone(), cancel.clone());
    }

    let mut sink = ChannelTransferSink {
        ch: on_event.clone(),
    };

    let result = crate::transfer::run(source, target, &spec, cancel, &mut sink).await;

    state.transfers.lock().unwrap().remove(&transfer_id);
    if let Err(e) = &result {
        let _ = on_event.send(TransferEvent::Error {
            message: e.to_string(),
        });
    }
    result
}

#[tauri::command]
pub fn transfer_cancel(state: State<'_, AppState>, transfer_id: String) -> Result<bool> {
    let tasks = state
        .transfers
        .lock()
        .map_err(|_| AppError::msg("无法读取传输任务"))?;
    Ok(cancel_transfer(&tasks, &transfer_id))
}

fn cancel_transfer(
    map: &std::collections::HashMap<String, Arc<std::sync::atomic::AtomicBool>>,
    transfer_id: &str,
) -> bool {
    let Some(flag) = map.get(transfer_id) else {
        return false;
    };
    flag.store(true, std::sync::atomic::Ordering::Release);
    true
}

// ---------------------------------------------------------------- 结构同步

/// 比较两个库的结构，返回差异 + 迁移脚本（**不执行**）
#[tauri::command]
pub async fn schema_compare(
    state: State<'_, AppState>,
    source_session: String,
    source_db: String,
    target_session: String,
    target_db: String,
    options: Option<crate::schema_sync::CompareOptions>,
) -> Result<crate::schema_sync::CompareResult> {
    let src = state.sessions.get(&source_session)?;
    let tgt = state.sessions.get(&target_session)?;
    let opts = options.unwrap_or_default();

    let src_model = crate::schema_sync::load_schema(&src, &source_db).await?;
    let tgt_model = crate::schema_sync::load_schema(&tgt, &target_db).await?;

    Ok(crate::schema_sync::compare(
        &src_model,
        &tgt_model,
        src.kind(),
        tgt.kind(),
        &target_db,
        &opts,
    ))
}

/// 执行迁移脚本（前端必须展示脚本并二次确认）
#[tauri::command]
pub async fn schema_apply(
    state: State<'_, AppState>,
    target_session: String,
    statements: Vec<String>,
) -> Result<u64> {
    let conn = state.sessions.get(&target_session)?;
    let mut executed = 0u64;
    for stmt in &statements {
        if !crate::driver::sql_split::has_sql(stmt) {
            continue;
        }
        conn.exec(stmt.trim()).await?;
        executed += 1;
    }
    Ok(executed)
}

// ---------------------------------------------------------------- 执行计划

#[tauri::command]
pub async fn explain_sql(
    state: State<'_, AppState>,
    session_id: String,
    sql: String,
    analyze: Option<bool>,
) -> Result<crate::explain::ExplainResult> {
    let conn = state.sessions.get(&session_id)?;
    crate::explain::explain(&conn, &sql, analyze.unwrap_or(false)).await
}

// ---------------------------------------------------------------- 元数据快照（补全用）

#[tauri::command]
pub async fn schema_snapshot(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
) -> Result<Vec<crate::introspect::TableSchema>> {
    let conn = state.sessions.get(&session_id)?;
    crate::introspect::snapshot(&conn, &database).await
}

// ---------------------------------------------------------------- 备份 / 还原

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum BackupEvent {
    Log {
        message: String,
    },
    Progress {
        table: String,
        rows: u64,
        bytes: u64,
    },
    Done {
        rows: u64,
        bytes: u64,
        path: String,
    },
    Error {
        message: String,
    },
}

struct ChannelBackupSink {
    ch: Channel<BackupEvent>,
}

impl crate::backup::BackupSink for ChannelBackupSink {
    fn log(&mut self, message: &str) {
        let _ = self.ch.send(BackupEvent::Log {
            message: message.to_string(),
        });
    }
    fn progress(&mut self, table: &str, rows: u64, bytes: u64) {
        let _ = self.ch.send(BackupEvent::Progress {
            table: table.to_string(),
            rows,
            bytes,
        });
    }
    fn finished(&mut self, rows: u64, bytes: u64, path: &str) {
        let _ = self.ch.send(BackupEvent::Done {
            rows,
            bytes,
            path: path.to_string(),
        });
    }
    fn failed(&mut self, message: &str) {
        let _ = self.ch.send(BackupEvent::Error {
            message: message.to_string(),
        });
    }
}

/// SQL Server 原生备份：`BACKUP DATABASE ... TO DISK`。
///
/// 路径是 **SQL Server 服务端** 可访问的路径，不是客户端路径。
#[tauri::command]
pub async fn sqlserver_backup(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    path: String,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    if conn.kind() != DbKind::SqlServer {
        return Err(AppError::msg("原生 .bak 备份只支持 SQL Server"));
    }
    let db = database.replace(']', "]]");
    let p = path.replace('\'', "''");
    conn.exec(&format!(
        "BACKUP DATABASE [{db}] TO DISK = N'{p}' WITH INIT, FORMAT"
    ))
    .await?;
    Ok(())
}

/// SQL Server 原生还原：`RESTORE DATABASE ... FROM DISK`。
#[tauri::command]
pub async fn sqlserver_restore(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    path: String,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    if conn.kind() != DbKind::SqlServer {
        return Err(AppError::msg("原生 .bak 还原只支持 SQL Server"));
    }
    let db = database.replace(']', "]]");
    let p = path.replace('\'', "''");
    conn.exec(&format!(
        "RESTORE DATABASE [{db}] FROM DISK = N'{p}' WITH REPLACE"
    ))
    .await?;
    Ok(())
}

/// Oracle 数据泵参数（服务端目录对象 + dump/log 文件名）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataPumpSpec {
    /// export / import
    pub mode: String,
    /// Oracle DIRECTORY 对象名
    pub directory: String,
    pub dumpfile: String,
    #[serde(default)]
    pub logfile: String,
    #[serde(default)]
    pub schemas: Vec<String>,
    #[serde(default)]
    pub tables: Vec<String>,
    #[serde(default)]
    pub job_name: String,
}

fn dp_ident(s: &str) -> Result<String> {
    let t = s.trim();
    if t.is_empty()
        || !t
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$' || c == '#')
    {
        return Err(AppError::msg(format!("非法 Oracle 标识符：{s}")));
    }
    Ok(t.to_uppercase())
}

fn dp_file(s: &str) -> Result<String> {
    let t = s.trim();
    if t.is_empty()
        || !t
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.' || c == '%')
    {
        return Err(AppError::msg(format!("非法数据泵文件名：{s}")));
    }
    Ok(t.to_string())
}

fn datapump_job_name(spec: &DataPumpSpec) -> Result<String> {
    if spec.job_name.trim().is_empty() {
        Ok(format!(
            "DBSTUDIO_{}",
            chrono::Local::now().format("%Y%m%d_%H%M%S")
        ))
    } else {
        dp_ident(&spec.job_name)
    }
}

/// 生成 DBMS_DATAPUMP 匿名块。单独抽出来便于单测。
fn build_datapump_plsql(spec: &DataPumpSpec) -> Result<String> {
    let mode = if spec.mode.eq_ignore_ascii_case("import") {
        "IMPORT"
    } else {
        "EXPORT"
    };
    let job_mode = if !spec.tables.is_empty() {
        "TABLE"
    } else if !spec.schemas.is_empty() {
        "SCHEMA"
    } else {
        "FULL"
    };
    let job = datapump_job_name(spec)?;
    let dir = dp_ident(&spec.directory)?;
    let dump = dp_file(&spec.dumpfile)?;
    let mut out = format!(
        "DECLARE
  h NUMBER;
BEGIN
  h := DBMS_DATAPUMP.OPEN('{mode}','{job_mode}',NULL,'{job}');
"
    );
    out.push_str(&format!(
        "  DBMS_DATAPUMP.ADD_FILE(h,'{dump}','{dir}');
"
    ));
    if !spec.logfile.trim().is_empty() {
        let log = dp_file(&spec.logfile)?;
        out.push_str(&format!(
            "  DBMS_DATAPUMP.ADD_FILE(h,'{log}','{dir}');
"
        ));
    }
    if !spec.schemas.is_empty() {
        let list = spec
            .schemas
            .iter()
            .map(|s| dp_ident(s).map(|v| format!("''{v}''")))
            .collect::<Result<Vec<_>>>()?
            .join(",");
        out.push_str(&format!(
            "  DBMS_DATAPUMP.METADATA_FILTER(h,'SCHEMA_EXPR','IN ({list})');
"
        ));
    }
    if !spec.tables.is_empty() {
        let list = spec
            .tables
            .iter()
            .map(|s| {
                let t = s.trim();
                if t.is_empty()
                    || !t.chars().all(|c| {
                        c.is_ascii_alphanumeric() || c == '_' || c == '$' || c == '#' || c == '.'
                    })
                {
                    return Err(AppError::msg(format!("非法表名：{s}")));
                }
                Ok(format!("''{}''", t.to_uppercase()))
            })
            .collect::<Result<Vec<_>>>()?
            .join(",");
        out.push_str(&format!(
            "  DBMS_DATAPUMP.METADATA_FILTER(h,'NAME_EXPR','IN ({list})');
"
        ));
    }
    out.push_str(
        "  DBMS_DATAPUMP.START_JOB(h);
END;",
    );
    Ok(out)
}

/// 启动 Oracle 数据泵导出 / 导入（服务端异步作业）。
#[tauri::command]
pub async fn oracle_datapump(
    state: State<'_, AppState>,
    session_id: String,
    spec: DataPumpSpec,
) -> Result<String> {
    let conn = state.sessions.get(&session_id)?;
    if conn.kind() != DbKind::Oracle {
        return Err(AppError::msg("数据泵只支持 Oracle"));
    }
    let job = datapump_job_name(&spec)?;
    let plsql = build_datapump_plsql(&spec)?;
    conn.exec(&plsql).await?;
    Ok(job)
}

/// 查询数据泵作业状态。
#[tauri::command]
pub async fn oracle_datapump_status(
    state: State<'_, AppState>,
    session_id: String,
    job_name: String,
) -> Result<Vec<(String, String)>> {
    let conn = state.sessions.get(&session_id)?;
    if conn.kind() != DbKind::Oracle {
        return Err(AppError::msg("数据泵只支持 Oracle"));
    }
    let job = dp_ident(&job_name)?;
    let sql = format!(
        "SELECT job_name, state, percent_done, error_count FROM user_datapump_jobs WHERE job_name = '{}'",
        job.replace('\'', "''")
    );
    let (_, rows) = match conn.query_rows(&sql, 10).await {
        Ok(v) => v,
        Err(_) => {
            let sql = format!(
                "SELECT job_name, state, percent_done, error_count FROM dba_datapump_jobs WHERE job_name = '{}'",
                job.replace('\'', "''")
            );
            conn.query_rows(&sql, 10).await?
        }
    };
    Ok(rows
        .into_iter()
        .map(|r| {
            let name = r.first().and_then(|v| v.as_text()).unwrap_or_default();
            let state = r.get(1).and_then(|v| v.as_text()).unwrap_or_default();
            let pct = r.get(2).and_then(|v| v.as_text()).unwrap_or_default();
            let err = r.get(3).and_then(|v| v.as_text()).unwrap_or_default();
            (name, format!("{state} · {pct}% · 错误 {err}"))
        })
        .collect())
}

#[tauri::command]
pub async fn backup_start(
    state: State<'_, AppState>,
    on_event: Channel<BackupEvent>,
    session_id: String,
    database: String,
    path: String,
    options: Option<crate::backup::BackupOptions>,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let job_id = format!("backup:{}", uuid::Uuid::new_v4());
    state
        .jobs
        .lock()
        .unwrap()
        .insert(job_id.clone(), cancel.clone());

    let mut sink = ChannelBackupSink {
        ch: on_event.clone(),
    };
    let r = crate::backup::dump(conn, &database, &path, &opts, cancel, &mut sink).await;

    state.jobs.lock().unwrap().remove(&job_id);
    match r {
        Ok((rows, _)) => Ok(rows),
        Err(e) => {
            let _ = on_event.send(BackupEvent::Error {
                message: e.to_string(),
            });
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn restore_start(
    state: State<'_, AppState>,
    on_event: Channel<BackupEvent>,
    session_id: String,
    path: String,
    options: Option<crate::backup::RestoreOptions>,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let job_id = format!("restore:{}", uuid::Uuid::new_v4());
    state
        .jobs
        .lock()
        .unwrap()
        .insert(job_id.clone(), cancel.clone());

    let mut sink = ChannelBackupSink {
        ch: on_event.clone(),
    };
    let r = crate::backup::restore(conn, &path, &opts, cancel, &mut sink).await;

    state.jobs.lock().unwrap().remove(&job_id);
    match r {
        Ok(n) => Ok(n),
        Err(e) => {
            let _ = on_event.send(BackupEvent::Error {
                message: e.to_string(),
            });
            Err(e)
        }
    }
}

#[tauri::command]
pub fn backup_cancel(state: State<'_, AppState>) -> Result<usize> {
    let map = state.jobs.lock().unwrap();
    let mut n = 0;
    for (id, flag) in map.iter() {
        // 只取消备份 / 还原，别误伤导入和行级同步
        if id.starts_with("backup:") || id.starts_with("restore:") {
            flag.store(true, std::sync::atomic::Ordering::Relaxed);
            n += 1;
        }
    }
    Ok(n)
}

// ---------------------------------------------------------------- 计划任务

#[tauri::command]
pub fn task_list() -> Vec<crate::schedule::Task> {
    crate::schedule::load_tasks()
}

#[tauri::command]
pub fn task_save(mut task: crate::schedule::Task) -> Result<crate::schedule::Task> {
    // 校验 cron
    crate::schedule::CronSpec::parse(&task.cron)?;
    if task.id.is_empty() {
        task.id = uuid::Uuid::new_v4().to_string();
    }
    let mut tasks = crate::schedule::load_tasks();
    match tasks.iter_mut().find(|t| t.id == task.id) {
        Some(slot) => *slot = task.clone(),
        None => tasks.push(task.clone()),
    }
    crate::schedule::save_tasks(&tasks)?;
    Ok(task)
}

#[tauri::command]
pub fn task_delete(id: String) -> Result<()> {
    let mut tasks = crate::schedule::load_tasks();
    tasks.retain(|t| t.id != id);
    crate::schedule::save_tasks(&tasks)
}

#[tauri::command]
pub async fn task_run_now(
    state: State<'_, AppState>,
    id: String,
) -> Result<crate::schedule::TaskOutcome> {
    let task = crate::schedule::load_tasks()
        .into_iter()
        .find(|t| t.id == id)
        .ok_or_else(|| AppError::msg("任务不存在"))?;
    let result = crate::schedule::run_task(&state.store, &task).await;

    // 执行期间用户可能删除了任务：只更新仍然存在的条目，绝不把它写回来。
    let (ok, message) = match &result {
        Ok(o) => (o.ok, o.message.clone()),
        Err(e) => (false, e.to_string()),
    };
    let mut latest = crate::schedule::load_tasks();
    if let Some(t) = latest.iter_mut().find(|t| t.id == id) {
        t.last_run = Some(chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
        t.last_status = Some(if ok { "ok".into() } else { "error".into() });
        t.last_message = Some(message);
    }
    let _ = crate::schedule::save_tasks(&latest);
    result
}

// ---------------------------------------------------------------- SQL 格式化

#[tauri::command]
pub fn format_sql(sql: String) -> String {
    crate::sql_format::format(&sql)
}

// ---------------------------------------------------------------- 导入向导

struct ChannelImportSink {
    ch: Channel<crate::import::ImportEvent>,
}

impl crate::import::ImportSink for ChannelImportSink {
    fn log(&mut self, message: &str) {
        let _ = self.ch.send(crate::import::ImportEvent::Log {
            message: message.to_string(),
        });
    }
    fn progress(&mut self, rows: u64, total: u64) {
        let _ = self
            .ch
            .send(crate::import::ImportEvent::Progress { rows, total });
    }
    fn finished(&mut self, rows: u64) {
        let _ = self.ch.send(crate::import::ImportEvent::Done { rows });
    }
    fn failed(&mut self, message: &str) {
        let _ = self.ch.send(crate::import::ImportEvent::Error {
            message: message.to_string(),
        });
    }
}

#[tauri::command]
pub fn import_sheets(path: String) -> Result<Vec<String>> {
    crate::import::excel_sheets(&path)
}

#[tauri::command]
pub async fn import_preview(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    path: String,
    options: Option<crate::import::ImportOptions>,
) -> Result<crate::import::ImportPreview> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    crate::import::preview(&conn, &database, &table, &path, &opts, 50).await
}

#[tauri::command]
pub async fn import_cancel(state: State<'_, AppState>, session_id: String) -> Result<()> {
    let flag = state
        .jobs
        .lock()
        .unwrap()
        .get(&format!("import:{session_id}"))
        .cloned();
    if let Some(flag) = flag {
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub async fn import_run(
    state: State<'_, AppState>,
    on_event: Channel<crate::import::ImportEvent>,
    spec: crate::import::ImportSpec,
) -> Result<u64> {
    let conn = state.sessions.get(&spec.session_id)?;
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    // 用 session_id 作为导入任务 id，前端不需要额外拿 job_id 就能取消。
    let job_id = format!("import:{}", spec.session_id);
    state
        .jobs
        .lock()
        .unwrap()
        .insert(job_id.clone(), cancel.clone());

    let mut sink = ChannelImportSink {
        ch: on_event.clone(),
    };
    let r = crate::import::run(conn, &spec, cancel, &mut sink).await;
    state.jobs.lock().unwrap().remove(&job_id);

    match r {
        Ok(n) => Ok(n),
        Err(e) => {
            let _ = on_event.send(crate::import::ImportEvent::Error {
                message: e.to_string(),
            });
            Err(e)
        }
    }
}

// ---------------------------------------------------------------- 服务器监控

#[tauri::command]
pub async fn server_processes(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<crate::driver::ProcessRow>> {
    state.sessions.get(&session_id)?.server_processes().await
}

#[tauri::command]
pub async fn server_kill(state: State<'_, AppState>, session_id: String, id: String) -> Result<()> {
    state.sessions.get(&session_id)?.server_kill(&id).await
}

#[tauri::command]
pub async fn server_status(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<(String, String)>> {
    state.sessions.get(&session_id)?.server_status().await
}

#[tauri::command]
pub async fn server_variables(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<(String, String)>> {
    state.sessions.get(&session_id)?.server_variables().await
}

// ---------------------------------------------------------------- 数据字典

#[tauri::command]
pub async fn dictionary_export(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    format: crate::dictionary::DictFormat,
    path: String,
    options: Option<crate::dictionary::DictOptions>,
) -> Result<u64> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    let model = crate::dictionary::collect_with_options(&conn, &database, &opts).await?;
    let text = crate::dictionary::render_with_options(&model, format, &opts);
    std::fs::write(&path, text.as_bytes())
        .map_err(|e| AppError::msg(format!("写入文件失败：{e}")))?;
    Ok(text.len() as u64)
}

/// 把文本写到用户选定的路径（Ctrl+S 保存 SQL 用）
#[tauri::command]
pub async fn save_text_file(path: String, text: String) -> Result<u64> {
    std::fs::write(&path, text.as_bytes())
        .map_err(|e| AppError::msg(format!("写入文件失败：{e}")))?;
    Ok(text.len() as u64)
}

/// 读文本文件（导入连接配置用）。
///
/// 加 8 MiB 上限：配置文件是给人看的 JSON，超过这个尺寸肯定是选错文件了，
/// 直接读进内存会把界面卡死。
#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String> {
    const MAX: u64 = 8 * 1024 * 1024;
    let meta = std::fs::metadata(&path).map_err(|e| AppError::msg(format!("读取文件失败：{e}")))?;
    if meta.len() > MAX {
        return Err(AppError::BadInput(format!(
            "文件过大（{} 字节），连接配置文件不应超过 8 MiB",
            meta.len()
        )));
    }
    std::fs::read_to_string(&path).map_err(|e| AppError::msg(format!("读取文件失败：{e}")))
}

#[tauri::command]
pub async fn data_dictionary(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    format: crate::dictionary::DictFormat,
    options: Option<crate::dictionary::DictOptions>,
) -> Result<String> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    let model = crate::dictionary::collect_with_options(&conn, &database, &opts).await?;
    Ok(crate::dictionary::render_with_options(
        &model, format, &opts,
    ))
}

// ---------------------------------------------------------------- 用户 / 权限

#[tauri::command]
pub async fn users_list(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<crate::users::UserRow>> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::list(conn.as_ref()).await
}

#[tauri::command]
pub async fn user_grants(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    host: String,
) -> Result<Vec<String>> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::grants(conn.as_ref(), &name, &host).await
}

#[tauri::command]
pub async fn user_create(
    state: State<'_, AppState>,
    session_id: String,
    spec: crate::users::UserSpec,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::create(conn.as_ref(), &spec).await
}

#[tauri::command]
pub async fn user_drop(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    host: String,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::drop_user(conn.as_ref(), &name, &host).await
}

#[tauri::command]
pub async fn user_set_password(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    host: String,
    password: String,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::set_password(conn.as_ref(), &name, &host, &password).await
}

#[tauri::command]
pub async fn user_grant(
    state: State<'_, AppState>,
    session_id: String,
    spec: crate::users::GrantSpec,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::grant(conn.as_ref(), &spec).await
}

#[tauri::command]
pub async fn user_revoke(
    state: State<'_, AppState>,
    session_id: String,
    spec: crate::users::GrantSpec,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::revoke(conn.as_ref(), &spec).await
}

#[tauri::command]
pub fn user_privileges() -> Vec<&'static str> {
    crate::users::privilege_list()
}

// ---------------------------------------------------------------- 数据同步

/// 计划缓存：前端拿到 plan_id 后调用 apply，避免把整份数据在 IPC 里来回传
struct PlanCache {
    map: std::collections::HashMap<String, CachedPlan>,
}

struct CachedPlan {
    target: SyncTarget,
    plan: crate::data_sync::DataSyncPlan,
    data: crate::data_sync::PlanData,
}

struct SyncTarget {
    session: String,
    database: String,
    table: String,
    options: crate::data_sync::DataSyncOptions,
}

impl SyncTarget {
    fn validate(
        &self,
        session: &str,
        database: &str,
        table: &str,
        options: &crate::data_sync::DataSyncOptions,
    ) -> Result<()> {
        if self.session != session
            || self.database != database
            || self.table != table
            || &self.options != options
        {
            return Err(AppError::msg("同步目标或选项已改变，请重新比对"));
        }
        Ok(())
    }
}

impl PlanCache {
    fn new() -> Self {
        Self {
            map: std::collections::HashMap::new(),
        }
    }
}

static PLAN_CACHE: std::sync::OnceLock<std::sync::Mutex<PlanCache>> = std::sync::OnceLock::new();

fn plan_cache() -> &'static std::sync::Mutex<PlanCache> {
    PLAN_CACHE.get_or_init(|| std::sync::Mutex::new(PlanCache::new()))
}

#[derive(Debug, Clone, Serialize)]
pub struct DataSyncPlanResult {
    pub plan_id: String,
    pub plan: crate::data_sync::DataSyncPlan,
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn data_sync_plan(
    state: State<'_, AppState>,
    src_session_id: String,
    src_database: String,
    src_table: String,
    tgt_session_id: String,
    tgt_database: String,
    tgt_table: String,
    options: crate::data_sync::DataSyncOptions,
) -> Result<DataSyncPlanResult> {
    let src = state.sessions.get(&src_session_id)?;
    let tgt = state.sessions.get(&tgt_session_id)?;
    let (plan, data) = crate::data_sync::plan(
        &src,
        &src_database,
        &src_table,
        &tgt,
        &tgt_database,
        &tgt_table,
        &options,
    )
    .await?;
    let plan_id = uuid::Uuid::new_v4().to_string();
    plan_cache().lock().unwrap().map.insert(
        plan_id.clone(),
        CachedPlan {
            target: SyncTarget {
                session: tgt_session_id,
                database: tgt_database,
                table: tgt_table,
                options,
            },
            plan: plan.clone(),
            data,
        },
    );
    Ok(DataSyncPlanResult { plan_id, plan })
}

#[tauri::command]
pub async fn data_sync_apply(
    state: State<'_, AppState>,
    on_event: Channel<crate::data_sync::DataSyncResult>,
    plan_id: String,
    tgt_session_id: String,
    tgt_database: String,
    tgt_table: String,
    options: crate::data_sync::DataSyncOptions,
) -> Result<crate::data_sync::DataSyncResult> {
    let CachedPlan { target, plan, data } = plan_cache()
        .lock()
        .unwrap()
        .map
        .remove(&plan_id)
        .ok_or_else(|| AppError::msg("同步计划已过期，请重新比对"))?;

    target.validate(&tgt_session_id, &tgt_database, &tgt_table, &options)?;
    let tgt = state.sessions.get(&target.session)?;
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let job_id = format!("sync:{}", uuid::Uuid::new_v4());
    state
        .jobs
        .lock()
        .unwrap()
        .insert(job_id.clone(), cancel.clone());

    struct Sink(Channel<crate::data_sync::DataSyncResult>);
    impl crate::data_sync::SyncSink for Sink {
        fn log(&mut self, m: &str) {
            let _ = self.0.send(crate::data_sync::DataSyncResult {
                inserted: 0,
                updated: 0,
                deleted: 0,
            });
            tracing::info!("数据同步：{m}");
        }
        fn progress(&mut self, _d: u64, _t: u64) {}
        fn finished(&mut self, _r: &crate::data_sync::DataSyncResult) {}
        fn failed(&mut self, _m: &str) {}
    }

    let mut sink = Sink(on_event);
    let r = crate::data_sync::apply(
        tgt,
        &target.database,
        &target.table,
        &plan,
        data,
        &target.options,
        cancel,
        &mut sink,
    )
    .await;

    state.jobs.lock().unwrap().remove(&job_id);
    r
}

/// 推荐可用的匹配列（优先主键，其次唯一索引）
#[tauri::command]
pub async fn data_sync_key_candidates(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<Vec<String>> {
    let conn = state.sessions.get(&session_id)?;
    let pk = conn
        .primary_key(&database, &table)
        .await
        .unwrap_or_default();
    if !pk.is_empty() {
        return Ok(pk);
    }
    let idx = conn
        .list_indexes(&database, &table)
        .await
        .unwrap_or_default();
    if let Some(u) = idx.iter().find(|i| i.unique) {
        return Ok(u.columns.clone());
    }
    Ok(Vec::new())
}

// ---------------------------------------------------------------- 插件（自定义数据源）

#[tauri::command]
pub fn plugin_list() -> Vec<crate::plugin::PluginDef> {
    crate::plugin::load()
}

#[tauri::command]
pub fn plugin_save(mut def: crate::plugin::PluginDef) -> Result<crate::plugin::PluginDef> {
    // 命令必须能解析
    crate::plugin::split_command(&def.command)?;
    if def.name.trim().is_empty() {
        return Err(AppError::msg("插件名不能为空"));
    }
    if def.id.is_empty() {
        def.id = uuid::Uuid::new_v4().to_string();
    }
    let mut list = crate::plugin::load();
    match list.iter_mut().find(|p| p.id == def.id) {
        Some(slot) => *slot = def.clone(),
        None => list.push(def.clone()),
    }
    crate::plugin::save(&list)?;
    Ok(def)
}

#[tauri::command]
pub fn plugin_delete(id: String) -> Result<()> {
    let mut list = crate::plugin::load();
    list.retain(|p| p.id != id);
    crate::plugin::save(&list)
}

#[tauri::command]
pub async fn plugin_test(id: String) -> Result<String> {
    let list = crate::plugin::load();
    let p = list
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| AppError::msg("插件不存在"))?;
    crate::plugin::test(p).await
}

#[tauri::command]
pub async fn plugin_query(id: String, sql: String) -> Result<crate::plugin::PluginResult> {
    let list = crate::plugin::load();
    let p = list
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| AppError::msg("插件不存在"))?;
    crate::plugin::query(p, &sql).await
}

// ---------------------------------------------------------------- 第 2 批：数据生成 / 剖析 / 模式分析 / 角色

fn kind_name(k: crate::datagen::GenKind) -> String {
    serde_json::to_value(k)
        .ok()
        .and_then(|v| v.as_str().map(|x| x.to_string()))
        .unwrap_or_default()
}

#[tauri::command]
pub async fn datagen_kinds() -> Result<Vec<(String, String)>> {
    use crate::datagen::GenKind::*;
    let kinds = [
        Sequence,
        Integer,
        Decimal,
        DateTime,
        Boolean,
        Enum,
        Text,
        Uuid,
        Regex,
        PersonName,
        Gender,
        Title,
        MaritalStatus,
        Phone,
        Email,
        JobTitle,
        SocialId,
        PaymentMethod,
        CardType,
        CardNumber,
        CardExpiry,
        Company,
        Department,
        Industry,
        Address,
        City,
        Region,
        ProductName,
        ProductCategory,
        Color,
        Size,
        WeightUnit,
        Barcode,
        Sku,
        IpAddress,
        MacAddress,
        FilePath,
        FileName,
        FileExt,
        Url,
        Hostname,
        ForeignKey,
        Fixed,
        Null,
    ];
    Ok(kinds
        .iter()
        .map(|k| (kind_name(*k), k.label().to_string()))
        .collect())
}

/// 按列类型推荐生成器
#[tauri::command]
pub async fn datagen_suggest(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    table: String,
) -> Result<Vec<(String, String)>> {
    let conn = state.sessions.get(&session_id)?;
    let cols = conn.list_columns(&db, &table).await?;
    Ok(cols
        .iter()
        .map(|c| {
            let k = crate::datagen::suggest_kind(&c.type_name, &c.name);
            (c.name.clone(), kind_name(k))
        })
        .collect())
}

/// 预览生成的数据（不写库）
#[tauri::command]
pub async fn datagen_preview(spec: crate::datagen::GenSpec) -> Result<Vec<Vec<String>>> {
    if spec.rows > 1000 {
        return Err(AppError::msg("预览最多 1000 行"));
    }
    Ok(crate::datagen::generate(&spec))
}

/// 生成并插入
#[tauri::command]
pub async fn datagen_insert(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    table: String,
    spec: crate::datagen::GenSpec,
) -> Result<u64> {
    if spec.rows == 0 {
        return Ok(0);
    }
    if spec.rows > 1_000_000 {
        return Err(AppError::msg("单次最多生成 100 万行"));
    }
    let conn = state.sessions.get(&session_id)?;
    datagen_insert_inner(conn.as_ref(), &db, &table, &spec).await
}

/// 生成并插入（不依赖 tauri State，便于集成测试直接调用）
pub async fn datagen_insert_inner(
    conn: &dyn Connection,
    db: &str,
    table: &str,
    spec: &crate::datagen::GenSpec,
) -> Result<u64> {
    if spec.columns.is_empty() {
        // 没有列时 SQL 会变成 INSERT INTO t () VALUES ()，语法错误，
        // 而且报错信息对用户毫无意义。入口就拒绝。
        return Err(AppError::msg("没有选择任何列，无法生成数据"));
    }
    let d = conn.dialect();
    let qualified = d.qualify(db, table);
    let cols: Vec<String> = spec.columns.iter().map(|c| d.quote(&c.column)).collect();
    let col_list = cols.join(", ");

    let rows = crate::datagen::generate(spec);
    let mut inserted = 0u64;
    // 每 200 行一批，避免单条 SQL 过长
    for chunk in rows.chunks(200) {
        let mut values = Vec::with_capacity(chunk.len());
        for line in chunk {
            let vals: Vec<String> = line
                .iter()
                .zip(spec.columns.iter())
                .map(|(v, g)| {
                    let is_null = v.is_empty()
                        && (g.null_ratio > 0.0 || g.kind == crate::datagen::GenKind::Null);
                    if is_null {
                        "NULL".to_string()
                    } else {
                        d.literal(&crate::driver::CellValue::Text(v.clone()))
                    }
                })
                .collect();
            values.push(format!("({})", vals.join(", ")));
        }
        let sql = format!(
            "INSERT INTO {qualified} ({col_list}) VALUES {}",
            values.join(", ")
        );
        conn.exec(&sql).await?;
        inserted += chunk.len() as u64;
    }
    Ok(inserted)
}

#[tauri::command]
pub async fn db_profile(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    table: String,
    options: Option<crate::profiling::ProfileOptions>,
) -> Result<crate::profiling::ProfileResult> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    crate::profiling::profile(conn.as_ref(), &db, &table, &opts).await
}

#[tauri::command]
pub async fn db_analyze(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    options: Option<crate::schema_analysis::AnalysisOptions>,
) -> Result<crate::schema_analysis::AnalysisResult> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    crate::schema_analysis::analyze(conn.as_ref(), &db, &opts).await
}

#[tauri::command]
pub async fn role_list(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<crate::users::RoleRow>> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::list_roles(conn.as_ref()).await
}

#[tauri::command]
pub async fn role_members(
    state: State<'_, AppState>,
    session_id: String,
    role: String,
) -> Result<Vec<String>> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::role_members(conn.as_ref(), &role).await
}

#[tauri::command]
pub async fn role_create(
    state: State<'_, AppState>,
    session_id: String,
    spec: crate::users::RoleSpec,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::create_role(conn.as_ref(), &spec).await
}

#[tauri::command]
pub async fn role_drop(state: State<'_, AppState>, session_id: String, name: String) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::drop_role(conn.as_ref(), &name).await
}

#[tauri::command]
pub async fn role_grant(
    state: State<'_, AppState>,
    session_id: String,
    role: String,
    user: String,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::grant_role(conn.as_ref(), &role, &user).await
}

#[tauri::command]
pub async fn role_revoke(
    state: State<'_, AppState>,
    session_id: String,
    role: String,
    user: String,
) -> Result<()> {
    let conn = state.sessions.get(&session_id)?;
    crate::users::revoke_role(conn.as_ref(), &role, &user).await
}

// ---------------------------------------------------------------- 第 3 批：模型器 / BI / 调试器

// ---- 模型器

#[tauri::command]
pub async fn model_list(state: State<'_, AppState>) -> Result<Vec<crate::model::ModelDoc>> {
    Ok(crate::model::load_all(&state.store))
}

#[tauri::command]
pub async fn model_save(
    state: State<'_, AppState>,
    doc: crate::model::ModelDoc,
) -> Result<crate::model::ModelDoc> {
    crate::model::save(&state.store, doc)
}

#[tauri::command]
pub async fn model_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    crate::model::delete(&state.store, &id)
}

#[tauri::command]
pub async fn model_build(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    kind: crate::model::ModelKind,
    conn_id: String,
) -> Result<crate::model::ModelDoc> {
    let conn = state.sessions.get(&session_id)?;
    crate::model::build_from_db(conn.as_ref(), &db, kind, &conn_id).await
}

#[tauri::command]
pub async fn model_auto_layout(mut doc: crate::model::ModelDoc) -> Result<crate::model::ModelDoc> {
    crate::model::auto_layout(&mut doc);
    Ok(doc)
}

/// 比较两个模型（纯计算，不读写存储）。
#[tauri::command]
pub fn model_compare(
    left: crate::model::ModelDoc,
    right: crate::model::ModelDoc,
) -> Result<crate::model::ModelDiff> {
    Ok(crate::model::compare(&left, &right))
}

/// 模型转换：概念 / 逻辑 / 物理（关系型 / 维度 / 数仓）。
#[tauri::command]
pub fn model_convert(
    doc: crate::model::ModelDoc,
    target: crate::model::ModelKind,
) -> Result<crate::model::ModelDoc> {
    Ok(crate::model::convert(&doc, target))
}

/// 正向工程：模型导出为 SQL 脚本。
#[tauri::command]
pub fn model_to_sql(doc: crate::model::ModelDoc, dialect: String) -> Result<String> {
    Ok(crate::model::to_sql(&doc, &dialect))
}

#[tauri::command]
pub async fn model_kinds() -> Result<Vec<(String, String)>> {
    use crate::model::ModelKind::*;
    let kinds = [
        Conceptual,
        Logical,
        PhysicalRelational,
        PhysicalDimensional,
        PhysicalWarehouse,
    ];
    Ok(kinds
        .iter()
        .map(|k| {
            let name = serde_json::to_value(k)
                .ok()
                .and_then(|v| v.as_str().map(|x| x.to_string()))
                .unwrap_or_default();
            (name, k.label().to_string())
        })
        .collect())
}

// ---- BI 工作区

#[tauri::command]
pub async fn dashboard_list(state: State<'_, AppState>) -> Result<Vec<crate::bi::Dashboard>> {
    Ok(crate::bi::load_all(&state.store))
}

#[tauri::command]
pub async fn dashboard_save(
    state: State<'_, AppState>,
    doc: crate::bi::Dashboard,
) -> Result<crate::bi::Dashboard> {
    crate::bi::save(&state.store, doc)
}

#[tauri::command]
pub async fn dashboard_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    crate::bi::delete(&state.store, &id)
}

#[tauri::command]
pub async fn dashboard_duplicate(
    state: State<'_, AppState>,
    id: String,
) -> Result<crate::bi::Dashboard> {
    crate::bi::duplicate(&state.store, &id)
}

#[tauri::command]
pub async fn dashboard_widget_kinds() -> Result<Vec<(String, String)>> {
    use crate::bi::WidgetKind::*;
    let kinds = [
        Bar,
        StackedBar,
        HorizontalBar,
        Line,
        Area,
        Pie,
        Donut,
        Scatter,
        Radar,
        Funnel,
        Gauge,
        Table,
        Kpi,
        Text,
        Waterfall,
        Hurricane,
        Combo,
        Heatmap,
        Treemap,
        Pivot,
        Image,
        Shape,
    ];
    Ok(kinds
        .iter()
        .map(|k| {
            let name = serde_json::to_value(k)
                .ok()
                .and_then(|v| v.as_str().map(|x| x.to_string()))
                .unwrap_or_default();
            (name, k.label().to_string())
        })
        .collect())
}

#[tauri::command]
pub async fn dashboard_palettes() -> Result<Vec<(String, Vec<String>)>> {
    Ok(crate::bi::palettes()
        .into_iter()
        .map(|(n, c)| {
            (
                n.to_string(),
                c.into_iter().map(|x| x.to_string()).collect(),
            )
        })
        .collect())
}

#[tauri::command]
pub async fn dashboard_auto_arrange(mut doc: crate::bi::Dashboard) -> Result<crate::bi::Dashboard> {
    crate::bi::auto_arrange(&mut doc.widgets);
    Ok(doc)
}

/// 执行一张图表卡片的 SQL，返回列名 + 行
#[tauri::command]
pub async fn dashboard_run_widget(
    state: State<'_, AppState>,
    session_id: String,
    sql: String,
    limit: Option<u64>,
) -> Result<(Vec<String>, Vec<Vec<CellValue>>)> {
    let conn = state.sessions.get(&session_id)?;
    let (cols, rows) = conn.query_rows(&sql, limit.unwrap_or(5000)).await?;
    Ok((cols.into_iter().map(|c| c.name).collect(), rows))
}

// ---- 调试器

#[tauri::command]
pub async fn debug_routines(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
) -> Result<Vec<crate::debugger::Routine>> {
    let conn = state.sessions.get(&session_id)?;
    crate::debugger::list_routines(conn.as_ref(), &db).await
}

#[tauri::command]
pub async fn debug_run(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    routine: crate::debugger::Routine,
    options: Option<crate::debugger::DebugOptions>,
) -> Result<crate::debugger::DebugResult> {
    let conn = state.sessions.get(&session_id)?;
    let opts = options.unwrap_or_default();
    crate::debugger::debug(conn.as_ref(), &db, &routine, &opts).await
}

#[tauri::command]
pub async fn debug_pg_start(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    routine: crate::debugger::Routine,
    args: Vec<String>,
) -> Result<crate::debugger::PgDebugResult> {
    let conn = state.sessions.get(&session_id)?;
    let debug_id = format!(
        "pgdbg-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let (session, res) =
        crate::debugger::pg_debug_start(conn.as_ref(), &db, &routine, &args, &debug_id).await?;
    if let Some(session) = session {
        state.pg_debugs.lock().unwrap().insert(debug_id, session);
    }
    Ok(res)
}

#[tauri::command]
pub async fn debug_pg_step(
    state: State<'_, AppState>,
    debug_id: String,
    action: String,
) -> Result<crate::debugger::PgDebugResult> {
    let session = state
        .pg_debugs
        .lock()
        .unwrap()
        .remove(&debug_id)
        .ok_or_else(|| AppError::BadInput("调试会话不存在或已结束".into()))?;
    let result = crate::debugger::pg_debug_step(&session, &action).await;
    match &result {
        Ok(r) if !r.finished => {
            state.pg_debugs.lock().unwrap().insert(debug_id, session);
        }
        _ => crate::debugger::pg_debug_stop(&session).await,
    }
    result
}

#[tauri::command]
pub async fn debug_pg_stop(state: State<'_, AppState>, debug_id: String) -> Result<()> {
    let session = { state.pg_debugs.lock().unwrap().remove(&debug_id) };
    if let Some(session) = session {
        crate::debugger::pg_debug_stop(&session).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn debug_script(
    state: State<'_, AppState>,
    session_id: String,
    db: String,
    routine: crate::debugger::Routine,
    args: Vec<String>,
) -> Result<String> {
    let conn = state.sessions.get(&session_id)?;
    Ok(crate::debugger::debug_script(
        &routine,
        &db,
        &args,
        conn.kind(),
    ))
}

#[cfg(test)]
mod tests {
    #[test]
    fn transfer_cancel_is_scoped_to_one_task() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };
        let flags = std::collections::HashMap::from([
            ("a".to_string(), Arc::new(AtomicBool::new(false))),
            ("b".to_string(), Arc::new(AtomicBool::new(false))),
        ]);
        assert!(!super::cancel_transfer(&flags, "missing"));
        assert!(super::cancel_transfer(&flags, "a"));
        assert!(flags["a"].load(Ordering::Acquire));
        assert!(!flags["b"].load(Ordering::Acquire));
    }

    #[test]
    fn sync_plan_rejects_changed_destination_or_options() {
        let mut options = crate::data_sync::DataSyncOptions::default();
        let target = super::SyncTarget {
            session: "s".into(),
            database: "db".into(),
            table: "a".into(),
            options: options.clone(),
        };
        assert!(target.validate("s", "db", "a", &options).is_ok());
        assert!(target.validate("s2", "db", "a", &options).is_err());
        assert!(target.validate("s", "db2", "a", &options).is_err());
        assert!(target.validate("s", "db", "b", &options).is_err());
        options.do_delete = true;
        assert!(target.validate("s", "db", "a", &options).is_err());
    }

    #[test]
    fn grid_requires_complete_unique_key() {
        use crate::driver::CellValue;
        let keys = vec!["tenant".to_string(), "id".to_string()];
        let id = ("id".to_string(), CellValue::Int(3));
        assert!(super::validate_row_key(&keys, std::slice::from_ref(&id)).is_err());
        assert!(super::validate_row_key(&keys, &[id.clone(), id.clone()]).is_err());
        assert!(
            super::validate_row_key(&keys, &[id.clone(), ("tenant".into(), CellValue::Null)])
                .is_err()
        );
        assert!(
            super::validate_row_key(&keys, &[id, ("tenant".into(), CellValue::Int(7))]).is_ok()
        );
    }

    /// `app_info` 必须带编译时间戳。
    ///
    /// 这个时间戳是排查「后端命令 not found」的关键线索：
    /// 如果它比源码旧，说明跑的是上一次成功编译的旧二进制
    /// （Windows 上 cargo 链接失败时 `tauri dev` 会静默沿用旧产物）。
    #[test]
    fn app_info_reports_build_time() {
        let v = super::app_info().expect("app_info 不该失败");
        let ts = v["build_time"].as_u64().expect("build_time 必须是数字");
        // 2023-11-14 之后都算合理（防止 build.rs 没跑、值为 0）
        assert!(ts > 1_700_000_000, "编译时间戳不合理: {ts}");
        assert_eq!(v["name"], "DB Studio");
        assert!(v["drivers"].as_array().unwrap().len() >= 11);
        // 署名不能丢
        assert_eq!(v["author"], "Damao");
    }

    #[test]
    fn datapump_export_schema_plsql() {
        let spec = super::DataPumpSpec {
            mode: "export".into(),
            directory: "DATA_PUMP_DIR".into(),
            dumpfile: "scott.dmp".into(),
            logfile: "scott.log".into(),
            schemas: vec!["scott".into()],
            tables: vec![],
            job_name: "JOB1".into(),
        };
        let sql = super::build_datapump_plsql(&spec).unwrap();
        assert!(sql.contains("DBMS_DATAPUMP.OPEN('EXPORT','SCHEMA'"));
        assert!(!sql.contains("'SCOTT.DMP'"));
        assert!(sql.contains("'scott.dmp'"));
        assert!(sql.contains("SCHEMA_EXPR"));
        assert!(sql.contains("''SCOTT''"));
    }

    #[test]
    fn datapump_import_table_plsql() {
        let spec = super::DataPumpSpec {
            mode: "import".into(),
            directory: "DATA_PUMP_DIR".into(),
            dumpfile: "scott.dmp".into(),
            logfile: String::new(),
            schemas: vec![],
            tables: vec!["scott.emp".into()],
            job_name: "JOB2".into(),
        };
        let sql = super::build_datapump_plsql(&spec).unwrap();
        assert!(sql.contains("DBMS_DATAPUMP.OPEN('IMPORT','TABLE'"));
        assert!(sql.contains("NAME_EXPR"));
        assert!(sql.contains("''SCOTT.EMP''"));
    }

    #[test]
    fn datapump_rejects_bad_identifiers() {
        let spec = super::DataPumpSpec {
            mode: "export".into(),
            directory: "DIR;DROP".into(),
            dumpfile: "x.dmp".into(),
            logfile: String::new(),
            schemas: vec![],
            tables: vec![],
            job_name: String::new(),
        };
        assert!(super::build_datapump_plsql(&spec).is_err());
    }
}
