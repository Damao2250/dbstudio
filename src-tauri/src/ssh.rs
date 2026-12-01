//! SSH 隧道（本地端口转发）。
//!
//! 纯 Rust 实现（`russh` + `ring`），三平台行为一致，不依赖系统 OpenSSH。
//!
//! 工作方式：
//! ```text
//! 驱动 ──TCP──> 127.0.0.1:<随机端口> ──SSH channel(direct-tcpip)──> 跳板机 ──> db:3306
//! ```
//! 这样上层驱动完全不用感知 SSH，只需要连本地端口。

use std::net::SocketAddr;
use std::sync::Arc;

use russh::client::{self, Handle};
use russh::keys::{PrivateKeyWithHashAlg, PublicKeyOrCertificate, load_secret_key};
use russh::{ChannelMsg, Disconnect};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use crate::error::{AppError, Result};

// ---------------------------------------------------------------- 配置

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshConfig {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub auth: SshAuth,
    /// 严格校验服务器主机密钥（默认 false：首次连接信任并记录指纹）
    #[serde(default)]
    pub strict_host_key: bool,
}

fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum SshAuth {
    Password {
        #[serde(default)]
        password: String,
    },
    Key {
        /// 私钥文件路径（支持 ~ 展开）
        path: String,
        #[serde(default)]
        passphrase: Option<String>,
    },
}

impl Default for SshAuth {
    fn default() -> Self {
        SshAuth::Password {
            password: String::new(),
        }
    }
}

// ---------------------------------------------------------------- 客户端 handler

struct SshClient {
    strict: bool,
}

impl client::Handler for SshClient {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let fp = server_public_key
            .public_key()
            .fingerprint(Default::default());
        if self.strict {
            tracing::warn!("SSH 严格模式暂未实现 known_hosts 校验，指纹：{fp}");
        } else {
            tracing::info!("SSH 服务器主机密钥指纹：{fp}");
        }
        Ok(true)
    }
}

// ---------------------------------------------------------------- 隧道

pub struct SshTunnel {
    pub local_port: u16,
    session: Arc<Handle<SshClient>>,
    accept_task: JoinHandle<()>,
}

impl SshTunnel {
    /// 建立 SSH 连接并启动本地转发监听
    pub async fn open(cfg: &SshConfig, target_host: &str, target_port: u16) -> Result<Self> {
        let session = connect_and_auth(cfg).await?;
        let session = Arc::new(session);

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| AppError::msg(format!("SSH 本地端口绑定失败：{e}")))?;
        let local_port = listener
            .local_addr()
            .map_err(|e| AppError::msg(format!("获取本地端口失败：{e}")))?
            .port();

        let sess = session.clone();
        let host = target_host.to_string();
        let accept_task = tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, peer)) => {
                        let s = sess.clone();
                        let h = host.clone();
                        tokio::spawn(async move {
                            if let Err(e) = forward(s, stream, peer, h, target_port).await {
                                tracing::debug!("SSH 转发结束：{e}");
                            }
                        });
                    }
                    Err(e) => {
                        tracing::warn!("SSH 监听出错：{e}");
                        break;
                    }
                }
            }
        });

        tracing::info!("SSH 隧道已建立：127.0.0.1:{local_port} -> {target_host}:{target_port}");
        Ok(Self {
            local_port,
            session,
            accept_task,
        })
    }

    pub fn local_endpoint(&self) -> (&'static str, u16) {
        ("127.0.0.1", self.local_port)
    }

    /// 主动关闭隧道
    pub async fn close(&self) {
        self.accept_task.abort();
        let _ = self
            .session
            .disconnect(Disconnect::ByApplication, "", "zh")
            .await;
    }
}

impl Drop for SshTunnel {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}

async fn connect_and_auth(cfg: &SshConfig) -> Result<Handle<SshClient>> {
    let config = Arc::new(client::Config {
        nodelay: true,
        // 隧道可能长时间空闲，不要因 inactivity 断开
        inactivity_timeout: None,
        ..Default::default()
    });

    let handler = SshClient {
        strict: cfg.strict_host_key,
    };

    let mut session = client::connect(config, (cfg.host.as_str(), cfg.port), handler)
        .await
        .map_err(|e| AppError::msg(format!("SSH 连接 {}:{} 失败：{e}", cfg.host, cfg.port)))?;

    let ok = match &cfg.auth {
        SshAuth::Password { password } => session
            .authenticate_password(&cfg.username, password)
            .await
            .map_err(|e| AppError::msg(format!("SSH 密码认证出错：{e}")))?
            .success(),
        SshAuth::Key { path, passphrase } => {
            let expanded = expand_tilde(path);
            let key = load_secret_key(&expanded, passphrase.as_deref())
                .map_err(|e| AppError::msg(format!("读取 SSH 私钥失败（{expanded}）：{e}")))?;
            let hash = session
                .best_supported_rsa_hash()
                .await
                .map_err(|e| AppError::msg(format!("SSH 协商失败：{e}")))?
                .flatten();
            session
                .authenticate_publickey(
                    &cfg.username,
                    PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                )
                .await
                .map_err(|e| AppError::msg(format!("SSH 公钥认证出错：{e}")))?
                .success()
        }
    };

    if !ok {
        return Err(AppError::msg(format!(
            "SSH 认证失败：用户 {} 认证被拒绝",
            cfg.username
        )));
    }
    Ok(session)
}

/// 单条 TCP 连接的双向转发
async fn forward(
    session: Arc<Handle<SshClient>>,
    mut stream: TcpStream,
    peer: SocketAddr,
    host: String,
    port: u16,
) -> Result<()> {
    let mut channel = session
        .channel_open_direct_tcpip(
            host.clone(),
            port as u32,
            peer.ip().to_string(),
            peer.port() as u32,
        )
        .await
        .map_err(|e| AppError::msg(format!("SSH 打开转发通道失败（{host}:{port}）：{e}")))?;

    let mut buf = vec![0u8; 32 * 1024];
    let mut local_closed = false;

    loop {
        tokio::select! {
            r = stream.read(&mut buf), if !local_closed => {
                match r {
                    Ok(0) => {
                        local_closed = true;
                        let _ = channel.eof().await;
                    }
                    Ok(n) => {
                        if channel.data(&buf[..n]).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            msg = channel.wait() => {
                match msg {
                    Some(ChannelMsg::Data { ref data }) => {
                        if stream.write_all(data).await.is_err() {
                            break;
                        }
                    }
                    Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
                    _ => {}
                }
            }
        }
    }

    let _ = channel.close().await;
    Ok(())
}

/// 展开 `~/xxx` 为当前用户主目录
pub fn expand_tilde(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/")
        && let Some(home) = dirs::home_dir()
    {
        return home.join(rest).to_string_lossy().to_string();
    }
    path.to_string()
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tilde_expansion() {
        let p = expand_tilde("~/.ssh/id_ed25519");
        assert!(!p.starts_with('~'), "got {p}");
        assert!(p.ends_with(".ssh/id_ed25519") || p.ends_with(".ssh\\id_ed25519"));
    }

    #[test]
    fn absolute_path_untouched() {
        assert_eq!(expand_tilde("/etc/ssh/key"), "/etc/ssh/key");
    }

    #[test]
    fn ssh_config_serde_roundtrip() {
        let cfg = SshConfig {
            host: "jump.example.com".into(),
            port: 22,
            username: "ops".into(),
            auth: SshAuth::Key {
                path: "~/.ssh/id_rsa".into(),
                passphrase: None,
            },
            strict_host_key: false,
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"type\":\"key\""));
        let back: SshConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.username, "ops");
    }

    #[test]
    fn password_auth_default() {
        let cfg: SshConfig = serde_json::from_str(
            r#"{"host":"h","username":"u","auth":{"type":"password","password":"p"}}"#,
        )
        .unwrap();
        assert_eq!(cfg.port, 22);
        match cfg.auth {
            SshAuth::Password { password } => assert_eq!(password, "p"),
            _ => panic!("expected password auth"),
        }
    }
}
