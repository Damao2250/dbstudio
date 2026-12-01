//! 达梦 DM8 端到端集成测试。
//!
//! 默认连接 `127.0.0.1:5236`，可用 `DBSTUDIO_DM_HOST` / `PORT` / `USER` / `PASSWORD` / `SCHEMA` 覆盖。
//! 连不上就跳过，不阻塞 CI。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    let host = std::env::var("DBSTUDIO_DM_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("DBSTUDIO_DM_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(5236);
    let username = std::env::var("DBSTUDIO_DM_USER").unwrap_or_else(|_| "SYSDBA".into());
    let password = std::env::var("DBSTUDIO_DM_PASSWORD").unwrap_or_else(|_| "SYSDBA".into());
    let database = std::env::var("DBSTUDIO_DM_SCHEMA").ok();
    ConnConfig {
        kind: DbKind::Dm,
        host,
        port,
        username,
        password,
        database,
        ssl: false,
        ssl_mode: String::new(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: Some(3),
        file: None,
        ssh: None,
        proxy: None,

        legacy_syntax: false,
    }
}

#[tokio::test]
async fn dm_end_to_end() {
    let driver = match driver_for(DbKind::Dm) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：达梦驱动不可用 ({e})");
            return;
        }
    };
    let version = match driver.test(&cfg()).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：达梦不可用 ({e})");
            return;
        }
    };
    assert!(version.starts_with("达梦"), "version = {version}");

    let conn = driver.connect(&cfg()).await.expect("connect");
    let (cols, rows) = conn.query_rows("SELECT 1 AS N FROM DUAL", 1).await.unwrap();
    assert_eq!(cols.len(), 1);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0][0].as_text().as_deref(), Some("1"));
    conn.close().await;
}
