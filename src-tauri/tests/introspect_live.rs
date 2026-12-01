//! 元数据快照测试（真实 MySQL / SQLite）。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::introspect::snapshot;

#[tokio::test]
async fn snapshot_mysql() {
    let cfg = ConnConfig {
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
    };

    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg).await.unwrap();

    conn.exec("DROP TABLE IF EXISTS `damao-test`.`_snap_t`")
        .await
        .unwrap();
    conn.exec(
        "CREATE TABLE `damao-test`.`_snap_t` (`id` INT NOT NULL, `name` VARCHAR(64), PRIMARY KEY(`id`))",
    )
    .await
    .unwrap();

    let tables = snapshot(&conn, "damao-test").await.expect("snapshot");
    let t = tables
        .iter()
        .find(|t| t.name == "_snap_t")
        .expect("应包含 _snap_t");
    assert_eq!(t.columns, vec!["id".to_string(), "name".to_string()]);

    let _ = conn.exec("DROP TABLE `damao-test`.`_snap_t`").await;
    conn.close().await;
}

#[tokio::test]
async fn snapshot_sqlite() {
    let path = std::env::temp_dir().join("dbstudio_snap.db");
    let _ = std::fs::remove_file(&path);
    let cfg = ConnConfig {
        kind: DbKind::Sqlite,
        host: String::new(),
        port: 0,
        username: String::new(),
        password: String::new(),
        database: None,
        ssl: false,
        ssl_mode: String::new(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: None,
        file: Some(path.to_string_lossy().to_string()),
        ssh: None,
        proxy: None,
        legacy_syntax: false,
    };

    let driver = driver_for(DbKind::Sqlite).unwrap();
    let conn = driver.connect(&cfg).await.unwrap();
    conn.exec("CREATE TABLE t1 (a INTEGER, b TEXT)")
        .await
        .unwrap();
    conn.exec("CREATE TABLE t2 (x REAL)").await.unwrap();

    let tables = snapshot(&conn, "main").await.expect("snapshot");
    assert_eq!(tables.len(), 2);
    let t1 = tables.iter().find(|t| t.name == "t1").unwrap();
    assert_eq!(t1.columns, vec!["a".to_string(), "b".to_string()]);
    let t2 = tables.iter().find(|t| t.name == "t2").unwrap();
    assert_eq!(t2.columns, vec!["x".to_string()]);

    conn.close().await;
    let _ = std::fs::remove_file(&path);
}
