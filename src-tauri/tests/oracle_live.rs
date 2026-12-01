//! Oracle 端到端集成测试。
//!
//! 默认连接 `127.0.0.1:1521/ORCL`，可用 `DBSTUDIO_ORACLE_HOST` / `PORT` / `DB` / `USER` / `PASSWORD` 覆盖。
//! 连不上就跳过，不阻塞 CI。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    let host = std::env::var("DBSTUDIO_ORACLE_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("DBSTUDIO_ORACLE_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(1521);
    let username = std::env::var("DBSTUDIO_ORACLE_USER").unwrap_or_else(|_| "system".into());
    let password = std::env::var("DBSTUDIO_ORACLE_PASSWORD").unwrap_or_default();
    let database = std::env::var("DBSTUDIO_ORACLE_DB").unwrap_or_else(|_| "ORCL".into());
    ConnConfig {
        kind: DbKind::Oracle,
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
        connect_timeout_secs: Some(3),
        file: None,
        ssh: None,
        proxy: None,

        legacy_syntax: false,
    }
}

#[tokio::test]
async fn oracle_end_to_end() {
    let driver = match driver_for(DbKind::Oracle) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：Oracle 驱动不可用 ({e})");
            return;
        }
    };
    let version = match driver.test(&cfg()).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：Oracle 不可用 ({e})");
            return;
        }
    };
    assert!(version.starts_with("Oracle"), "version = {version}");

    let conn = driver.connect(&cfg()).await.expect("connect");
    let (cols, rows) = conn.query_rows("SELECT 1 AS n FROM dual", 1).await.unwrap();
    assert_eq!(cols.len(), 1);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0][0].as_text().as_deref(), Some("1"));

    let dbs = conn.list_databases().await.unwrap();
    assert!(!dbs.is_empty());

    let tables = conn.list_tables("SYSTEM").await.unwrap_or_default();
    let _ = tables.len();

    conn.close().await;
}
