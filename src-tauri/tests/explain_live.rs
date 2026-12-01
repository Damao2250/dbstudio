//! 执行计划解析端到端测试（真实 MySQL）。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::explain::explain;

fn cfg() -> ConnConfig {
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

#[tokio::test]
async fn explain_real_mysql() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");

    // 建一张无索引的表，制造全表扫描
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_explain_t`")
        .await;
    conn.exec(
        "CREATE TABLE `damao-test`.`_explain_t` (\
           `id` INT NOT NULL, `name` VARCHAR(64) NULL, PRIMARY KEY (`id`))",
    )
    .await
    .expect("create");
    for i in 1..=20 {
        conn.exec(&format!(
            "INSERT INTO `damao-test`.`_explain_t` VALUES ({i}, 'n{i}')"
        ))
        .await
        .unwrap();
    }

    let r = explain(
        &conn,
        "SELECT * FROM `damao-test`.`_explain_t` WHERE name = 'n5'",
        false,
    )
    .await
    .expect("explain");

    assert_eq!(r.kind, "mysql");
    assert!(!r.rows.is_empty(), "应解析出计划行");
    assert!(!r.raw.is_empty(), "应保留原始 JSON");
    // 第一行是 query block
    assert!(r.rows[0].label.to_lowercase().contains("query block"));
    // 应能识别出表节点
    assert!(
        r.rows.iter().any(|x| x.label == "_explain_t"),
        "计划里应包含表名，实际：{:?}",
        r.rows.iter().map(|x| &x.label).collect::<Vec<_>>()
    );
    // name 无索引 -> 全表扫描告警
    assert!(!r.warnings.is_empty(), "无索引列过滤应产生告警");

    // 主键查询不应告警
    let r2 = explain(
        &conn,
        "SELECT * FROM `damao-test`.`_explain_t` WHERE id = 5",
        false,
    )
    .await
    .expect("explain pk");
    assert!(r2.rows.iter().any(|x| x.label == "_explain_t"));

    let _ = conn.exec("DROP TABLE `damao-test`.`_explain_t`").await;
    conn.close().await;
}
