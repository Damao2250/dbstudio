//! 数据字典导出：真实 MySQL 结构 → HTML / Markdown。

use dbstudio_lib::dictionary::{DictFormat, collect, render};
use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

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
async fn dictionary_from_real_schema() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();

    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_dict_child`")
        .await;
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_dict_parent`")
        .await;
    conn.exec(
        "CREATE TABLE `damao-test`.`_dict_parent` (\
         `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '主键',\
         `name` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '名称') COMMENT='父表'",
    )
    .await
    .unwrap();
    conn.exec(
        "CREATE TABLE `damao-test`.`_dict_child` (\
         `id` INT NOT NULL PRIMARY KEY,\
         `pid` INT NULL,\
         `amount` DECIMAL(12,2) NULL DEFAULT 0.00,\
         KEY `idx_pid` (`pid`),\
         CONSTRAINT `fk_pid` FOREIGN KEY (`pid`) REFERENCES `_dict_parent`(`id`) ON DELETE CASCADE)",
    )
    .await
    .unwrap();

    let model = collect(&conn, "damao-test").await.expect("collect");
    let parent = model
        .tables
        .iter()
        .find(|t| t.name == "_dict_parent")
        .expect("应包含 _dict_parent");
    assert_eq!(parent.comment.as_deref(), Some("父表"));
    assert_eq!(parent.columns.len(), 2);
    assert_eq!(parent.columns[0].comment.as_deref(), Some("主键"));
    assert_eq!(parent.columns[0].key, "PRI");

    let child = model
        .tables
        .iter()
        .find(|t| t.name == "_dict_child")
        .expect("应包含 _dict_child");
    assert!(child.indexes.iter().any(|i| i.name == "idx_pid"));
    assert!(
        child.foreign_keys.iter().any(|f| f.name == "fk_pid"),
        "应包含外键 fk_pid，实际 {:?}",
        child.foreign_keys
    );

    // HTML
    let html = render(&model, DictFormat::Html);
    assert!(html.contains("<!doctype html>"));
    assert!(html.contains("_dict_parent"));
    assert!(html.contains("父表"));
    assert!(html.contains("decimal(12,2)"));
    assert!(html.contains("idx_pid"));
    assert!(html.contains("fk_pid"));

    // Markdown
    let md = render(&model, DictFormat::Markdown);
    assert!(md.contains("## _dict_parent"));
    assert!(md.contains("| `amount` | `decimal(12,2)` |"));

    let _ = conn.exec("DROP TABLE `damao-test`.`_dict_child`").await;
    let _ = conn.exec("DROP TABLE `damao-test`.`_dict_parent`").await;
    conn.close().await;
}
