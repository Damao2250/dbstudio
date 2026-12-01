//! HTTP 隧道 / 代理（对齐 Navicat 17 第 4 章的「HTTP 隧道」与代理设置）。
//!
//! ## 为什么用「本地端口转发」而不是改驱动
//!
//! 驱动层（mysql_async / tokio-postgres / rusqlite）各自管理自己的 TCP 连接，
//! 没有统一的"自定义流"注入点。所以这里和 SSH 隧道用同一套办法：
//! 在 `127.0.0.1` 上开一个随机端口，每个进来的连接先和代理握手，
//! 再把字节双向搬运。驱动只管连本地端口，完全不知道代理存在。
//!
//! ## 与 Navicat 的差异（有意为之）
//!
//! Navicat 的 HTTP 隧道是"把 SQL 用 HTTP POST 发给服务器上的 PHP 脚本执行"。
//! 那等于在 Web 服务器上开一个**执行任意 SQL 的公开接口**，一旦脚本地址泄露
//! 就是整库沦陷。这里实现的是标准 **SOCKS5 / HTTP CONNECT** 代理 ——
//! 同样能穿过只放行 HTTP 出口的网络，但不需要在服务器上部署任何东西，
//! 也不存在"谁能访问这个 URL 谁就能删库"的问题。
//!
//! ## 支持的握手
//!
//! - **SOCKS5**（RFC 1928）：无认证 / 用户名密码（RFC 1929）
//! - **HTTP CONNECT**（RFC 7231 §4.3.6）：无认证 / Basic 认证

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use base64::Engine as _;

use crate::error::{AppError, Result};

/// Proxy-Authorization 用的 base64（`base64` 本来就是依赖，不用手写）
const BASE64: base64::engine::general_purpose::GeneralPurpose =
    base64::engine::general_purpose::STANDARD;

/// 握手超时：代理不可达时不能一直挂着
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyConfig {
    /// `socks5` | `http`
    #[serde(default = "default_kind")]
    pub kind: String,
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

fn default_kind() -> String {
    "socks5".into()
}

fn default_port() -> u16 {
    1080
}

impl ProxyConfig {
    /// 归一化：未知类型一律当 socks5（更通用）
    pub fn normalized_kind(&self) -> &'static str {
        match self.kind.trim().to_ascii_lowercase().as_str() {
            "http" | "https" | "connect" => "http",
            _ => "socks5",
        }
    }

    pub fn is_usable(&self) -> bool {
        !self.host.trim().is_empty() && self.port > 0
    }

    /// 校验：端口范围、主机非空
    pub fn validate(&self) -> Result<()> {
        if self.host.trim().is_empty() {
            return Err(AppError::BadInput("代理主机不能为空".into()));
        }
        if self.port == 0 {
            return Err(AppError::BadInput("代理端口不能为 0".into()));
        }
        Ok(())
    }
}

/// 一个活的本地转发端口
pub struct ProxyTunnel {
    pub local_port: u16,
    accept_task: JoinHandle<()>,
}

impl ProxyTunnel {
    /// 建立本地转发：`127.0.0.1:<随机端口>` → 代理 → `target_host:target_port`
    pub async fn open(cfg: &ProxyConfig, target_host: &str, target_port: u16) -> Result<Self> {
        cfg.validate()?;
        // 先探一次：代理不可达 / 认证失败 / 目标库不通，都要在「连接」这一步
        // 就报出来，而不是等驱动连上来才给一个看不懂的协议错误。
        probe(cfg, target_host, target_port).await?;

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| AppError::msg(format!("代理本地端口绑定失败：{e}")))?;
        let local_port = listener
            .local_addr()
            .map_err(|e| AppError::msg(format!("获取本地端口失败：{e}")))?
            .port();

        let shared = Arc::new(cfg.clone());
        let host = target_host.to_string();
        let accept_task = tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _peer)) => {
                        let c = Arc::clone(&shared);
                        let h = host.clone();
                        tokio::spawn(async move {
                            if let Err(e) = forward(c, stream, h, target_port).await {
                                tracing::debug!("代理转发结束：{e}");
                            }
                        });
                    }
                    Err(e) => {
                        tracing::warn!("代理监听出错：{e}");
                        break;
                    }
                }
            }
        });

        tracing::info!(
            "代理隧道已建立：127.0.0.1:{local_port} -> {}://{}:{} -> {target_host}:{target_port}",
            cfg.normalized_kind(),
            cfg.host,
            cfg.port
        );
        Ok(Self {
            local_port,
            accept_task,
        })
    }

    pub fn local_endpoint(&self) -> (&'static str, u16) {
        ("127.0.0.1", self.local_port)
    }

    pub async fn close(&self) {
        self.accept_task.abort();
    }
}

/// 探活：连一次代理、走完握手、立刻断开。
///
/// 只验证「代理可达 + 认证通过 + 目标可连」，不发送任何应用层数据。
async fn probe(cfg: &ProxyConfig, target_host: &str, target_port: u16) -> Result<()> {
    let mut up = tokio::time::timeout(
        HANDSHAKE_TIMEOUT,
        TcpStream::connect((cfg.host.trim(), cfg.port)),
    )
    .await
    .map_err(|_| AppError::msg(format!("连接代理 {}:{} 超时", cfg.host, cfg.port)))?
    .map_err(|e| AppError::msg(format!("连接代理 {}:{} 失败：{e}", cfg.host, cfg.port)))?;

    let handshake = async {
        match cfg.normalized_kind() {
            "http" => http_connect(&mut up, cfg, target_host, target_port).await,
            _ => socks5_connect(&mut up, cfg, target_host, target_port).await,
        }
    };
    tokio::time::timeout(HANDSHAKE_TIMEOUT, handshake)
        .await
        .map_err(|_| AppError::msg("代理握手超时"))??;
    Ok(())
}

/// 单条连接：连代理 → 握手 → 双向搬运
async fn forward(
    cfg: Arc<ProxyConfig>,
    mut client: TcpStream,
    target_host: String,
    target_port: u16,
) -> Result<()> {
    let mut upstream = tokio::time::timeout(
        HANDSHAKE_TIMEOUT,
        TcpStream::connect((cfg.host.trim(), cfg.port)),
    )
    .await
    .map_err(|_| AppError::msg(format!("连接代理 {}:{} 超时", cfg.host, cfg.port)))?
    .map_err(|e| AppError::msg(format!("连接代理 {}:{} 失败：{e}", cfg.host, cfg.port)))?;

    let handshake = async {
        match cfg.normalized_kind() {
            "http" => http_connect(&mut upstream, &cfg, &target_host, target_port).await,
            _ => socks5_connect(&mut upstream, &cfg, &target_host, target_port).await,
        }
    };
    tokio::time::timeout(HANDSHAKE_TIMEOUT, handshake)
        .await
        .map_err(|_| AppError::msg("代理握手超时"))??;

    // 握手完成后就是纯字节流
    tokio::io::copy_bidirectional(&mut client, &mut upstream)
        .await
        .map_err(|e| AppError::msg(format!("代理转发中断：{e}")))?;
    Ok(())
}

// ---------------------------------------------------------------- SOCKS5

/// SOCKS5 握手 + CONNECT（RFC 1928 / RFC 1929）
async fn socks5_connect(s: &mut TcpStream, cfg: &ProxyConfig, host: &str, port: u16) -> Result<()> {
    let user = cfg.username.as_deref().unwrap_or("").trim();
    let pass = cfg.password.as_deref().unwrap_or("");
    let with_auth = !user.is_empty();

    // 1) 方法协商
    let methods: &[u8] = if with_auth { &[0x00, 0x02] } else { &[0x00] };
    let mut req = vec![0x05u8, methods.len() as u8];
    req.extend_from_slice(methods);
    s.write_all(&req).await.map_err(io_err)?;

    let mut resp = [0u8; 2];
    s.read_exact(&mut resp).await.map_err(io_err)?;
    if resp[0] != 0x05 {
        return Err(AppError::msg(format!(
            "代理不是 SOCKS5（版本字节 {}）",
            resp[0]
        )));
    }
    match resp[1] {
        0x00 => {}
        0x02 => {
            if !with_auth {
                return Err(AppError::msg("代理要求用户名密码，但没配置"));
            }
            // 2) 用户名密码子协商
            let mut auth = vec![0x01u8, user.len() as u8];
            auth.extend_from_slice(user.as_bytes());
            auth.push(pass.len() as u8);
            auth.extend_from_slice(pass.as_bytes());
            s.write_all(&auth).await.map_err(io_err)?;
            let mut ar = [0u8; 2];
            s.read_exact(&mut ar).await.map_err(io_err)?;
            if ar[1] != 0x00 {
                return Err(AppError::msg("代理认证失败（用户名或密码不对）"));
            }
        }
        0xFF => return Err(AppError::msg("代理不接受任何认证方式")),
        m => return Err(AppError::msg(format!("代理要求不支持的认证方式 0x{m:02x}"))),
    }

    // 3) CONNECT 请求
    let mut req = vec![0x05u8, 0x01, 0x00];
    push_socks_addr(&mut req, host, port);
    s.write_all(&req).await.map_err(io_err)?;

    // 4) 应答：VER REP RSV ATYP ADDR PORT
    let mut head = [0u8; 4];
    s.read_exact(&mut head).await.map_err(io_err)?;
    if head[1] != 0x00 {
        return Err(AppError::msg(format!(
            "代理拒绝连接：{}",
            socks5_reason(head[1])
        )));
    }
    // 把 BND.ADDR + BND.PORT 读完，否则残留字节会污染后续协议
    match head[3] {
        0x01 => {
            let mut b = [0u8; 4 + 2];
            s.read_exact(&mut b).await.map_err(io_err)?;
        }
        0x04 => {
            let mut b = [0u8; 16 + 2];
            s.read_exact(&mut b).await.map_err(io_err)?;
        }
        0x03 => {
            let mut len = [0u8; 1];
            s.read_exact(&mut len).await.map_err(io_err)?;
            let mut b = vec![0u8; len[0] as usize + 2];
            s.read_exact(&mut b).await.map_err(io_err)?;
        }
        a => return Err(AppError::msg(format!("代理返回未知地址类型 0x{a:02x}"))),
    }
    Ok(())
}

/// 目标地址编码：IP 字面量用 ATYP=1/4，域名用 ATYP=3
fn push_socks_addr(buf: &mut Vec<u8>, host: &str, port: u16) {
    match host.parse::<std::net::Ipv4Addr>() {
        Ok(ip) => {
            buf.push(0x01);
            buf.extend_from_slice(&ip.octets());
        }
        Err(_) => match host.parse::<std::net::Ipv6Addr>() {
            Ok(ip) => {
                buf.push(0x04);
                buf.extend_from_slice(&ip.octets());
            }
            Err(_) => {
                buf.push(0x03);
                let h = host.as_bytes();
                let n = h.len().min(255);
                buf.push(n as u8);
                buf.extend_from_slice(&h[..n]);
            }
        },
    }
    buf.extend_from_slice(&port.to_be_bytes());
}

fn socks5_reason(code: u8) -> &'static str {
    match code {
        0x01 => "代理内部故障",
        0x02 => "规则不允许该连接",
        0x03 => "网络不可达",
        0x04 => "主机不可达",
        0x05 => "目标拒绝连接",
        0x06 => "TTL 过期",
        0x07 => "不支持的命令",
        0x08 => "不支持的地址类型",
        _ => "未知原因",
    }
}

// ---------------------------------------------------------------- HTTP CONNECT

/// HTTP CONNECT 隧道（RFC 7231 §4.3.6）
async fn http_connect(s: &mut TcpStream, cfg: &ProxyConfig, host: &str, port: u16) -> Result<()> {
    let authority = if host.contains(':') && !host.starts_with('[') {
        // IPv6 字面量要加方括号
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let mut req = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: Keep-Alive\r\n"
    );
    let user = cfg.username.as_deref().unwrap_or("").trim();
    if !user.is_empty() {
        let pass = cfg.password.as_deref().unwrap_or("");
        let token = BASE64.encode(format!("{user}:{pass}").as_bytes());
        req.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
    }
    req.push_str("\r\n");
    s.write_all(req.as_bytes()).await.map_err(io_err)?;

    // 读到 \r\n\r\n 为止；限制长度避免恶意代理灌爆内存
    let mut buf = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    while buf.len() < 8192 {
        let n = s.read(&mut byte).await.map_err(io_err)?;
        if n == 0 {
            return Err(AppError::msg("代理在握手阶段断开连接"));
        }
        buf.push(byte[0]);
        if buf.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let head = String::from_utf8_lossy(&buf);
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|c| c.parse::<u16>().ok())
        .ok_or_else(|| AppError::msg(format!("代理返回了无法解析的响应：{head}")))?;
    match status {
        200..=299 => Ok(()),
        407 => Err(AppError::msg("代理要求认证（407），请填用户名密码")),
        _ => Err(AppError::msg(format!(
            "代理拒绝 CONNECT：{}",
            head.lines().next().unwrap_or("")
        ))),
    }
}

fn io_err(e: std::io::Error) -> AppError {
    AppError::msg(format!("代理握手失败：{e}"))
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn cfg(kind: &str, port: u16) -> ProxyConfig {
        ProxyConfig {
            kind: kind.into(),
            host: "127.0.0.1".into(),
            port,
            username: None,
            password: None,
        }
    }

    #[test]
    fn kind_normalization() {
        assert_eq!(cfg("socks5", 1).normalized_kind(), "socks5");
        assert_eq!(cfg("SOCKS5", 1).normalized_kind(), "socks5");
        assert_eq!(cfg("http", 1).normalized_kind(), "http");
        assert_eq!(cfg("HTTPS", 1).normalized_kind(), "http");
        assert_eq!(cfg("connect", 1).normalized_kind(), "http");
        assert_eq!(cfg("", 1).normalized_kind(), "socks5");
        assert_eq!(cfg("未知", 1).normalized_kind(), "socks5");
    }

    #[test]
    fn validate_rejects_bad_input() {
        let mut c = cfg("socks5", 1080);
        assert!(c.validate().is_ok());
        c.host = "  ".into();
        assert!(c.validate().is_err());
        c.host = "h".into();
        c.port = 0;
        assert!(c.validate().is_err());
    }

    #[test]
    fn is_usable() {
        assert!(cfg("socks5", 1080).is_usable());
        let mut c = cfg("socks5", 0);
        c.host = "h".into();
        assert!(!c.is_usable());
    }

    #[test]
    fn socks_addr_ipv4() {
        let mut b = Vec::new();
        push_socks_addr(&mut b, "1.2.3.4", 3306);
        assert_eq!(b, vec![0x01, 1, 2, 3, 4, 0x0c, 0xea]);
    }

    #[test]
    fn socks_addr_domain() {
        let mut b = Vec::new();
        push_socks_addr(&mut b, "db.local", 5432);
        assert_eq!(b[0], 0x03);
        assert_eq!(b[1], 8);
        assert_eq!(&b[2..10], b"db.local");
        assert_eq!(&b[10..], &5432u16.to_be_bytes());
    }

    #[test]
    fn socks_addr_ipv6() {
        let mut b = Vec::new();
        push_socks_addr(&mut b, "::1", 80);
        assert_eq!(b[0], 0x04);
        assert_eq!(b.len(), 1 + 16 + 2);
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        // 用标准库实现，这里只钉住"我们用的是标准 base64 而不是 URL-safe"
        assert_eq!(BASE64.encode(b""), "");
        assert_eq!(BASE64.encode(b"f"), "Zg==");
        assert_eq!(BASE64.encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(BASE64.encode(b"user:pass"), "dXNlcjpwYXNz");
    }

    /// 起一个最小 SOCKS5 服务器，验证握手字节序列正确
    #[tokio::test]
    async fn socks5_handshake_no_auth() {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        let srv = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut b = [0u8; 3];
            s.read_exact(&mut b).await.unwrap();
            assert_eq!(b, [0x05, 0x01, 0x00]);
            s.write_all(&[0x05, 0x00]).await.unwrap();

            // CONNECT 1.2.3.4:3306
            let mut req = [0u8; 10];
            s.read_exact(&mut req).await.unwrap();
            assert_eq!(req[..4], [0x05, 0x01, 0x00, 0x01]);
            assert_eq!(req[4..8], [1, 2, 3, 4]);
            assert_eq!(&req[8..], &3306u16.to_be_bytes());

            s.write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await
                .unwrap();
            // 之后回一个字节，证明隧道通了
            s.write_all(b"OK").await.unwrap();
        });

        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        socks5_connect(&mut c, &cfg("socks5", port), "1.2.3.4", 3306)
            .await
            .unwrap();
        let mut buf = [0u8; 2];
        c.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"OK");
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn socks5_handshake_with_auth() {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        let srv = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut b = [0u8; 4];
            s.read_exact(&mut b).await.unwrap();
            assert_eq!(b, [0x05, 0x02, 0x00, 0x02]);
            s.write_all(&[0x05, 0x02]).await.unwrap();

            // 用户名密码子协商
            let mut h = [0u8; 2];
            s.read_exact(&mut h).await.unwrap();
            assert_eq!(h, [0x01, 4]);
            let mut u = [0u8; 4];
            s.read_exact(&mut u).await.unwrap();
            assert_eq!(&u, b"user");
            let mut pl = [0u8; 1];
            s.read_exact(&mut pl).await.unwrap();
            let mut p = vec![0u8; pl[0] as usize];
            s.read_exact(&mut p).await.unwrap();
            assert_eq!(&p, b"pass");
            s.write_all(&[0x01, 0x00]).await.unwrap();

            // CONNECT db.local:5432 = 3 + 1(ATYP) + 1(len) + 8 + 2 = 15 字节。
            // 必须读完整，否则服务端关闭时还有未读数据会发 RST，客户端拿到 ECONNRESET。
            let mut req = [0u8; 15];
            s.read_exact(&mut req).await.unwrap();
            assert_eq!(req[..4], [0x05, 0x01, 0x00, 0x03]);
            assert_eq!(req[4], 8);
            assert_eq!(&req[5..13], b"db.local");
            assert_eq!(&req[13..], &5432u16.to_be_bytes());
            s.write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await
                .unwrap();
        });

        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let mut pc = cfg("socks5", port);
        pc.username = Some("user".into());
        pc.password = Some("pass".into());
        socks5_connect(&mut c, &pc, "db.local", 5432).await.unwrap();
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn socks5_rejected_reports_reason() {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut b = [0u8; 3];
            s.read_exact(&mut b).await.unwrap();
            s.write_all(&[0x05, 0x00]).await.unwrap();
            let mut req = [0u8; 10];
            s.read_exact(&mut req).await.unwrap();
            // 0x05 = 目标拒绝连接
            s.write_all(&[0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await
                .unwrap();
        });

        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let e = socks5_connect(&mut c, &cfg("socks5", port), "1.2.3.4", 1)
            .await
            .unwrap_err();
        assert!(e.to_string().contains("目标拒绝连接"));
    }

    /// 逐字节读到 `\r\n\r\n`，返回收到的头部。
    /// 对端提前关闭时返回已读内容，避免在 EOF 上空转。
    async fn read_http_head(s: &mut TcpStream) -> Vec<u8> {
        let mut buf = Vec::new();
        let mut b = [0u8; 1];
        while !buf.ends_with(b"\r\n\r\n") {
            match s.read(&mut b).await {
                Ok(0) => break,
                Ok(_) => buf.push(b[0]),
                Err(_) => break,
            }
        }
        buf
    }

    #[tokio::test]
    async fn http_connect_handshake() {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        let srv = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let buf = read_http_head(&mut s).await;
            let head = String::from_utf8_lossy(&buf);
            assert!(head.starts_with("CONNECT db.local:5432 HTTP/1.1\r\n"));
            assert!(head.contains("Host: db.local:5432"));
            s.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            s.write_all(b"OK").await.unwrap();
        });

        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        http_connect(&mut c, &cfg("http", port), "db.local", 5432)
            .await
            .unwrap();
        let mut buf = [0u8; 2];
        c.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"OK");
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn http_connect_sends_basic_auth() {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        let srv = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let buf = read_http_head(&mut s).await;
            let head = String::from_utf8_lossy(&buf);
            assert!(head.contains("Proxy-Authorization: Basic dXNlcjpwYXNz"));
            s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
        });

        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let mut pc = cfg("http", port);
        pc.username = Some("user".into());
        pc.password = Some("pass".into());
        http_connect(&mut c, &pc, "1.2.3.4", 3306).await.unwrap();
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn http_connect_407_is_reported() {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let _head = read_http_head(&mut s).await;
            s.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                .await
                .unwrap();
        });

        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let e = http_connect(&mut c, &cfg("http", port), "h", 1)
            .await
            .unwrap_err();
        assert!(e.to_string().contains("407"));
    }

    /// 端到端：起一个 SOCKS5 服务器 + 一个假"数据库"服务器，
    /// 验证 ProxyTunnel 真的把字节搬过去了
    #[tokio::test]
    async fn tunnel_forwards_bytes_end_to_end() {
        // 假数据库：收到什么就回什么。
        // 要能接受多次连接 —— 探活那次连上来立刻断开，不能 panic。
        let db = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let db_port = db.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = db.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 4];
                    if s.read_exact(&mut buf).await.is_ok() {
                        let _ = s.write_all(&buf).await;
                    }
                });
            }
        });

        // 假 SOCKS5 代理：握手后把流量转给假数据库。
        // 要能接受多次连接 —— open() 会先探活一次，之后才是真实转发。
        let px = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let px_port = px.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = px.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut b = [0u8; 3];
                    if s.read_exact(&mut b).await.is_err() {
                        return;
                    }
                    let _ = s.write_all(&[0x05, 0x00]).await;
                    let mut req = [0u8; 10];
                    if s.read_exact(&mut req).await.is_err() {
                        return;
                    }
                    let _ = s
                        .write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                        .await;
                    let Ok(mut up) = TcpStream::connect(("127.0.0.1", db_port)).await else {
                        return;
                    };
                    let _ = tokio::io::copy_bidirectional(&mut s, &mut up).await;
                });
            }
        });

        let t = ProxyTunnel::open(&cfg("socks5", px_port), "127.0.0.1", db_port)
            .await
            .unwrap();
        let (h, p) = t.local_endpoint();
        let mut c = TcpStream::connect((h, p)).await.unwrap();
        c.write_all(b"PING").await.unwrap();
        let mut buf = [0u8; 4];
        c.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"PING");
        t.close().await;
    }

    #[tokio::test]
    async fn tunnel_open_fails_fast_on_unreachable_proxy() {
        // 端口 1 基本不可能有服务：必须在 open 阶段就失败，
        // 而不是等驱动连上来才报一个看不懂的协议错误
        let r = ProxyTunnel::open(&cfg("socks5", 1), "127.0.0.1", 3306).await;
        let e = match r {
            Ok(t) => {
                t.close().await;
                panic!("代理不可达时 open 应该失败");
            }
            Err(e) => e,
        };
        assert!(e.to_string().contains("连接代理"), "{e}");
    }
}
