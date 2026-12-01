//! GaussDB 端到端集成测试（复用 PostgreSQL 协议）。
//!
//! 默认连接 `127.0.0.1:5432`，可用 `DBSTUDIO_GAUSS_HOST` / `PORT` / `USER` / `PASSWORD` / `DB` 覆盖。
//! 连不上就跳过，不阻塞 CI。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    let host = std::env::var("DBSTUDIO_GAUSS_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("DBSTUDIO_GAUSS_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(5432);
    let username = std::env::var("DBSTUDIO_GAUSS_USER").unwrap_or_else(|_| "postgres".into());
    let password = std::env::var("DBSTUDIO_GAUSS_PASSWORD").unwrap_or_else(|_| "postgres".into());
    let database = std::env::var("DBSTUDIO_GAUSS_DB").unwrap_or_else(|_| "postgres".into());
    ConnConfig {
        kind: DbKind::Gauss,
        host,
        port,
        username,
        password,
        database: Some(database),
        ssl: false,
        ssl_mode: String::new(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: Some(2),
        file: None,
        ssh: None,
        proxy: None,

        legacy_syntax: false,
    }
}

#[tokio::test]
async fn gauss_end_to_end() {
    let driver = match driver_for(DbKind::Gauss) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：GaussDB 驱动不可用 ({e})");
            return;
        }
    };
    let version = match driver.test(&cfg()).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：GaussDB 不可用 ({e})");
            return;
        }
    };
    assert!(!version.is_empty());

    let conn = driver.connect(&cfg()).await.expect("connect");
    assert_eq!(conn.kind(), DbKind::Gauss);
    // GaussDB 使用 PostgreSQL 方言
    assert_eq!(conn.dialect().kind(), DbKind::Postgres);
    let (cols, rows) = conn.query_rows("SELECT 1 AS n", 1).await.unwrap();
    assert_eq!(cols.len(), 1);
    assert_eq!(rows.len(), 1);
    let dbs = conn.list_databases().await.unwrap();
    assert!(!dbs.is_empty());
    conn.close().await;
}
