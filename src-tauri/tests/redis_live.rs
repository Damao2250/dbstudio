//! Redis 端到端集成测试。
//!
//! 默认连接 `127.0.0.1:6379`，可用 `DBSTUDIO_REDIS_HOST` / `PORT` / `PASSWORD` / `DB` 覆盖。
//! 连不上就跳过，不阻塞 CI。

use dbstudio_lib::driver::{CollectSink, ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    let host = std::env::var("DBSTUDIO_REDIS_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("DBSTUDIO_REDIS_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(6379);
    let password = std::env::var("DBSTUDIO_REDIS_PASSWORD").unwrap_or_default();
    let database = std::env::var("DBSTUDIO_REDIS_DB").unwrap_or_else(|_| "0".into());
    ConnConfig {
        kind: DbKind::Redis,
        host,
        port,
        username: String::new(),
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
async fn redis_end_to_end() {
    let driver = match driver_for(DbKind::Redis) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：Redis 驱动不可用 ({e})");
            return;
        }
    };
    let version = match driver.test(&cfg()).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：Redis 不可用 ({e})");
            return;
        }
    };
    assert!(version.starts_with("Redis"), "version = {version}");

    let conn = driver.connect(&cfg()).await.expect("connect");
    let key = "_dbstudio_it:hash";

    // 1. 基础命令
    conn.exec(&format!("DEL {key}")).await.unwrap();
    conn.exec(&format!("HSET {key} name damao score 42"))
        .await
        .unwrap();
    let (cols, rows) = conn
        .query_rows(&format!("HGETALL {key}"), 100)
        .await
        .unwrap();
    assert_eq!(cols.len(), 2);
    assert_eq!(rows.len(), 2);

    // 2. 数据浏览器生成的 SELECT 翻译
    let (cols, rows) = conn
        .query_rows(&format!("SELECT * FROM `{key}`"), 100)
        .await
        .unwrap();
    assert_eq!(cols.len(), 2);
    assert_eq!(rows.len(), 2);
    let (_, count) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{key}`"), 1)
        .await
        .unwrap();
    assert_eq!(count[0][0].as_text().as_deref(), Some("2"));

    // 3. 元数据
    let dbs = conn.list_databases().await.unwrap();
    assert!(dbs.iter().any(|d| d == "0"));
    let tables = conn.list_tables("0").await.unwrap();
    assert!(
        tables
            .iter()
            .any(|t| t.name == key && t.comment.as_deref() == Some("hash"))
    );
    let columns = conn.list_columns("0", key).await.unwrap();
    assert!(columns.iter().any(|c| c.name == "name"));

    // 4. DDL / 备份脚本
    let ddl = conn.table_ddl("0", key).await.unwrap();
    assert!(ddl.contains("HSET"));
    assert!(ddl.contains(key));

    // 5. 清理
    conn.exec(&format!("DEL {key}")).await.unwrap();
    conn.close().await;
}

#[tokio::test]
async fn redis_transaction_reports_exec_runtime_error() {
    let driver = match driver_for(DbKind::Redis) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：Redis 驱动不可用 ({e})");
            return;
        }
    };
    if let Err(e) = driver.test(&cfg()).await {
        eprintln!("跳过：Redis 不可用 ({e})");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");
    let key = "_dbstudio_it:tx";
    let out = conn
        .run_in_transaction(&[format!("SET {key} text"), format!("INCR {key}")], false)
        .await
        .expect("transaction");
    assert!(out.in_transaction, "MULTI 应该可用");
    assert!(out.steps[0].ok, "SET 应该成功");
    assert!(!out.steps[1].ok, "INCR 对字符串应该在 EXEC 时报错");
    assert!(!out.steps[1].error.is_empty());
    conn.exec(&format!("DEL {key}")).await.unwrap();
    conn.close().await;
}

#[tokio::test]
async fn redis_cancel_unblocks_blpop() {
    use std::time::{Duration, Instant};

    let driver = match driver_for(DbKind::Redis) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：Redis 驱动不可用 ({e})");
            return;
        }
    };
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            if std::env::var("DBSTUDIO_REQUIRE_LIVE").as_deref() == Ok("1") {
                panic!("Redis 不可用：{e}");
            }
            eprintln!("跳过：Redis 不可用 ({e})");
            return;
        }
    };

    let key = "_dbstudio_it:blpop";
    let c = conn.clone();
    let task = tokio::spawn(async move {
        let mut sink = CollectSink {
            max_rows: 1,
            ..Default::default()
        };
        c.execute(
            "redis-cancel",
            &format!("BLPOP {key} 0"),
            None,
            10,
            10,
            &mut sink,
        )
        .await
    });

    tokio::time::sleep(Duration::from_millis(500)).await;
    let started = Instant::now();
    conn.cancel("redis-cancel").await.expect("cancel");
    let done = tokio::time::timeout(Duration::from_secs(5), task).await;
    assert!(done.is_ok(), "cancel 后 BLPOP 仍在阻塞");
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "cancel 耗时过长：{:?}",
        started.elapsed()
    );
}
