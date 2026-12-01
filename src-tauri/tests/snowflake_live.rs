//! Snowflake 端到端集成测试。
//!
//! 需要设置 `DBSTUDIO_SNOWFLAKE_ACCOUNT` / `USER` / `PASSWORD`（可选 `DB`）。
//! 未配置或连不上就跳过，不阻塞 CI。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

fn cfg() -> Option<ConnConfig> {
    let account = std::env::var("DBSTUDIO_SNOWFLAKE_ACCOUNT").ok()?;
    let username = std::env::var("DBSTUDIO_SNOWFLAKE_USER").ok()?;
    let password = std::env::var("DBSTUDIO_SNOWFLAKE_PASSWORD").ok()?;
    let database = std::env::var("DBSTUDIO_SNOWFLAKE_DB").ok();
    Some(ConnConfig {
        kind: DbKind::Snowflake,
        host: account,
        port: 443,
        username,
        password,
        database,
        ssl: true,
        ssl_mode: "require".into(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: Some(10),
        file: None,
        ssh: None,
        proxy: None,
        legacy_syntax: false,
    })
}

#[tokio::test]
async fn snowflake_end_to_end() {
    let Some(cfg) = cfg() else {
        eprintln!("跳过：未设置 DBSTUDIO_SNOWFLAKE_*");
        return;
    };
    let driver = match driver_for(DbKind::Snowflake) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：Snowflake 驱动不可用 ({e})");
            return;
        }
    };
    let version = match driver.test(&cfg).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：Snowflake 不可用 ({e})");
            return;
        }
    };
    assert!(version.starts_with("Snowflake"), "version = {version}");

    let conn = driver.connect(&cfg).await.expect("connect");
    let (cols, rows) = conn.query_rows("SELECT 1 AS N", 1).await.unwrap();
    assert_eq!(cols.len(), 1);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0][0].as_text().as_deref(), Some("1"));
    conn.close().await;
}
