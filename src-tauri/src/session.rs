//! 会话管理：session_id -> 池化连接句柄。
//!
//! 句柄内部是连接池，因此可以在 `&self` 上并发查询；
//! 事务隔离由上层（每个编辑器 tab 一个 session）保证。

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use crate::driver::{ConnConfig, Connection, DbKind, driver_for};
use crate::error::{AppError, Result};
use crate::proxy::ProxyTunnel;
use crate::ssh::SshTunnel;

/// 一个会话 = 驱动连接 + 可选的隧道（隧道必须活到会话结束，否则连接会断）
struct SessionEntry {
    conn: Arc<dyn Connection>,
    tunnel: Option<Arc<SshTunnel>>,
    proxy: Option<Arc<ProxyTunnel>>,
}

#[derive(Default)]
pub struct SessionManager {
    sessions: RwLock<HashMap<String, SessionEntry>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn open(&self, session_id: &str, mut cfg: ConnConfig) -> Result<Arc<dyn Connection>> {
        // 同一个 session_id 重复 open 会覆盖旧条目，旧连接和隧道就泄漏了。
        // 前端已有防重入，这里再兜一层，直接拒绝。
        if self.sessions.read().unwrap().contains_key(session_id) {
            return Err(AppError::msg("该会话已存在，请先断开再重连"));
        }
        // Snowflake 走 HTTPS API，host 是账户标识而不是可转发的 TCP 目标；
        // SQLite 是本地文件，两者都不应走 SSH / 代理。
        if matches!(cfg.kind, DbKind::Snowflake | DbKind::Sqlite) {
            cfg.ssh = None;
            cfg.proxy = None;
        }
        // SSH 隧道和代理都要改写目标地址，串起来语义不清（代理→SSH？SSH→代理？），
        // 直接拒绝比给出一个"看起来连上了其实没走代理"的结果好。
        if cfg.ssh.is_some() && cfg.proxy.as_ref().is_some_and(|p| p.is_usable()) {
            return Err(AppError::BadInput(
                "SSH 隧道和代理不能同时启用，请只保留一个".into(),
            ));
        }

        // 有代理配置时先建本地转发，再把目标地址改写成 127.0.0.1:<本地端口>
        let proxy = match cfg.proxy.clone().filter(|p| p.is_usable()) {
            Some(p) => {
                let t = ProxyTunnel::open(&p, &cfg.host, cfg.port).await?;
                cfg.host = "127.0.0.1".into();
                cfg.port = t.local_port;
                Some(Arc::new(t))
            }
            None => None,
        };

        // 有 SSH 配置时先建隧道，再把目标地址改写成 127.0.0.1:<本地端口>
        let tunnel = match cfg.ssh.clone() {
            Some(ssh) => match SshTunnel::open(&ssh, &cfg.host, cfg.port).await {
                Ok(t) => {
                    cfg.host = "127.0.0.1".into();
                    cfg.port = t.local_port;
                    Some(Arc::new(t))
                }
                Err(e) => {
                    // SSH 失败时别把已经建好的代理隧道漏掉
                    if let Some(p) = &proxy {
                        p.close().await;
                    }
                    return Err(e);
                }
            },
            None => None,
        };

        let driver = match driver_for(cfg.kind) {
            Ok(d) => d,
            Err(e) => {
                if let Some(t) = &tunnel {
                    t.close().await;
                }
                if let Some(p) = &proxy {
                    p.close().await;
                }
                return Err(e);
            }
        };
        let conn = match driver.connect(&cfg).await {
            Ok(c) => c,
            Err(e) => {
                if let Some(t) = &tunnel {
                    t.close().await;
                }
                if let Some(p) = &proxy {
                    p.close().await;
                }
                return Err(e);
            }
        };

        self.sessions.write().unwrap().insert(
            session_id.to_string(),
            SessionEntry {
                conn: conn.clone(),
                tunnel,
                proxy,
            },
        );
        Ok(conn)
    }

    pub fn get(&self, session_id: &str) -> Result<Arc<dyn Connection>> {
        self.sessions
            .read()
            .unwrap()
            .get(session_id)
            .map(|e| e.conn.clone())
            .ok_or_else(|| AppError::NoSession(session_id.to_string()))
    }

    /// 已存在的会话（不报错）。供 `session_open` 做幂等复用。
    pub fn existing(&self, session_id: &str) -> Option<Arc<dyn Connection>> {
        self.sessions
            .read()
            .unwrap()
            .get(session_id)
            .map(|e| e.conn.clone())
    }

    /// 当前活着的会话 id（前端页面重载后用来认领会话）。
    pub fn ids(&self) -> Vec<String> {
        self.sessions.read().unwrap().keys().cloned().collect()
    }

    pub async fn close(&self, session_id: &str) {
        let removed = self.sessions.write().unwrap().remove(session_id);
        if let Some(entry) = removed {
            entry.conn.close().await;
            if let Some(t) = entry.tunnel {
                t.close().await;
            }
            if let Some(p) = entry.proxy {
                p.close().await;
            }
        }
    }

    pub fn kind_of(&self, session_id: &str) -> Option<DbKind> {
        self.sessions
            .read()
            .unwrap()
            .get(session_id)
            .map(|e| e.conn.kind())
    }

    pub fn list(&self) -> Vec<(String, DbKind, String)> {
        self.sessions
            .read()
            .unwrap()
            .iter()
            .map(|(id, e)| (id.clone(), e.conn.kind(), e.conn.server_version()))
            .collect()
    }
}
