//! SSH 隧道端到端测试。
//!
//! 在进程内起一个最小 SSH 服务器（russh server），支持密码认证 + `direct-tcpip` 转发，
//! 然后让 `SshTunnel` 通过它连到本机 MySQL，验证整条链路：
//! `驱动 → 127.0.0.1:本地端口 → SSH 通道 → 目标 db:3306`。
//!
//! 本机没有 MySQL 时自动跳过。

use std::net::SocketAddr;
use std::sync::Arc;

use russh::Channel;
use russh::keys::{Algorithm, PrivateKey};
use russh::server::{Auth, Msg, Server as _, Session};
use tokio::net::{TcpListener, TcpStream};

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::ssh::{SshAuth, SshConfig, SshTunnel};

// ---------------------------------------------------------------- 最小 SSH 服务器

#[derive(Clone)]
struct TestServer;

impl russh::server::Server for TestServer {
    type Handler = TestHandler;

    fn new_client(&mut self, _peer: Option<SocketAddr>) -> TestHandler {
        TestHandler
    }
}

struct TestHandler;

impl russh::server::Handler for TestHandler {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        if user == "test" && password == "test" {
            Ok(Auth::Accept)
        } else {
            Ok(Auth::reject())
        }
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        let target = format!("{host_to_connect}:{port_to_connect}");
        tokio::spawn(async move {
            let mut chan = channel.into_stream();
            match TcpStream::connect(&target).await {
                Ok(mut tcp) => {
                    let _ = tokio::io::copy_bidirectional(&mut chan, &mut tcp).await;
                }
                Err(e) => eprintln!("[test-sshd] 连接 {target} 失败: {e}"),
            }
        });
        Ok(())
    }
}

/// 启动测试 SSH 服务器，返回监听端口
async fn start_sshd() -> u16 {
    let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).expect("生成主机密钥");
    let config = Arc::new(russh::server::Config {
        keys: vec![key],
        inactivity_timeout: None,
        auth_rejection_time: std::time::Duration::from_millis(10),
        auth_rejection_time_initial: Some(std::time::Duration::from_millis(0)),
        ..Default::default()
    });

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("绑定");
    let port = listener.local_addr().unwrap().port();

    tokio::spawn(async move {
        let mut server = TestServer;
        let running = server.run_on_socket(config, &listener);
        if let Err(e) = running.await {
            eprintln!("[test-sshd] 退出: {e}");
        }
    });

    // 等监听就绪
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    port
}

fn mysql_cfg() -> ConnConfig {
    ConnConfig {
        kind: DbKind::Mysql,
        host: "127.0.0.1".into(),
        port: 3306,
        username: "root".into(),
        password: "root".into(),
        database: Some("damao-test".into()),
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
    }
}

fn ssh_cfg(port: u16, password: &str) -> SshConfig {
    SshConfig {
        host: "127.0.0.1".into(),
        port,
        username: "test".into(),
        auth: SshAuth::Password {
            password: password.into(),
        },
        strict_host_key: false,
    }
}

// ---------------------------------------------------------------- 测试

#[tokio::test]
async fn tunnel_forwards_to_mysql() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&mysql_cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }

    let ssh_port = start_sshd().await;
    let tunnel = SshTunnel::open(&ssh_cfg(ssh_port, "test"), "127.0.0.1", 3306)
        .await
        .expect("建立隧道");

    // 通过隧道连 MySQL
    let mut via = mysql_cfg();
    via.host = "127.0.0.1".into();
    via.port = tunnel.local_port;

    let conn = driver.connect(&via).await.expect("通过隧道连接 MySQL");
    let (cols, rows) = conn.query_rows("SELECT 1 AS ok", 10).await.unwrap();
    assert_eq!(cols.len(), 1);
    assert_eq!(rows.len(), 1);

    // 再跑一次，验证通道可复用（连接池 + 多条通道）
    let (_, rows2) = conn
        .query_rows("SELECT DATABASE() AS db", 10)
        .await
        .unwrap();
    assert_eq!(rows2.len(), 1);

    conn.close().await;
    tunnel.close().await;
}

#[tokio::test]
async fn tunnel_rejects_wrong_password() {
    let ssh_port = start_sshd().await;
    let r = SshTunnel::open(&ssh_cfg(ssh_port, "wrong"), "127.0.0.1", 3306).await;
    assert!(r.is_err(), "错误密码应当失败");
    let msg = r.err().unwrap().to_string();
    assert!(
        msg.contains("认证失败") || msg.contains("SSH"),
        "err = {msg}"
    );
}

#[tokio::test]
async fn tunnel_fails_on_unreachable_ssh() {
    // 127.0.0.1:1 基本不可能有 SSH
    let r = SshTunnel::open(&ssh_cfg(1, "test"), "127.0.0.1", 3306).await;
    assert!(r.is_err());
}
