//! 验证「读回默认值 → 重新生成 DDL」的往返一致性。
//!
//! 真实踩过的坑：MySQL 的 COLUMN_DEFAULT 对字符串默认值返回不带引号的裸值
//! （`hello` 而不是 `'hello'`），如果直接拼进 `DEFAULT {}` 就会生成
//! `DEFAULT hello` → 语法错误，表设计器一保存就炸。

use dbstudio_lib::driver::dialect::{ColumnSpec, TableSpec};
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
async fn string_default_survives_roundtrip() {
    let d = driver_for(DbKind::Mysql).unwrap();
    let conn = match d.connect(&cfg()).await {
        Ok(c) => c,
        Err(_) => return,
    };
    let dia = conn.dialect();
    let table = "_dbstudio_default_rt";
    let _ = conn
        .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{table}`"))
        .await;

    // 1. 建一张带各种默认值的表
    let create = format!(
        "CREATE TABLE `damao-test`.`{table}` (
            `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            `s` VARCHAR(50) NOT NULL DEFAULT 'hello',
            `n` INT NOT NULL DEFAULT 42,
            `f` DECIMAL(10,2) DEFAULT 1.50,
            `t` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            `e` VARCHAR(20) DEFAULT ''
        )"
    );
    conn.exec(&create).await.expect("建表");

    // 2. 读回列信息
    let cols = conn.list_columns("damao-test", table).await.expect("读列");
    let s = cols.iter().find(|c| c.name == "s").expect("列 s");
    let n = cols.iter().find(|c| c.name == "n").expect("列 n");
    let t = cols.iter().find(|c| c.name == "t").expect("列 t");

    // 3. 用读回的默认值重新生成 CREATE TABLE，必须能执行
    let spec = TableSpec {
        name: table.into(),
        columns: cols
            .iter()
            .map(|c| ColumnSpec {
                name: c.name.clone(),
                type_name: c.type_name.clone(),
                nullable: c.nullable,
                default: c.default.clone(),
                auto_increment: c.extra.to_lowercase().contains("auto_increment"),
                primary: c.key == "PRI",
                comment: c.comment.clone(),
                original_name: None,
                dropped: false,
            })
            .collect(),
        indexes: vec![],
        foreign_keys: vec![],
        comment: None,
        engine: None,
        charset: None,
    };

    let ddl = dia.create_table("damao-test", &spec);
    let _ = conn
        .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{table}_2`"))
        .await;
    let ddl2: Vec<String> = ddl
        .iter()
        .map(|s| s.replace(table, &format!("{table}_2")))
        .collect();

    for stmt in &ddl2 {
        conn.exec(stmt)
            .await
            .unwrap_or_else(|e| panic!("重新生成的 DDL 执行失败:\n{stmt}\n{e}"));
    }

    // 4. 新表的默认值应该和原表一致
    let cols2 = conn
        .list_columns("damao-test", &format!("{table}_2"))
        .await
        .expect("读新表列");
    let s2 = cols2.iter().find(|c| c.name == "s").expect("新表列 s");
    assert_eq!(
        s.default, s2.default,
        "字符串默认值往返后不一致：原 {:?} → 新 {:?}",
        s.default, s2.default
    );
    assert_eq!(
        n.default,
        cols2.iter().find(|c| c.name == "n").unwrap().default
    );
    assert_eq!(
        t.default,
        cols2.iter().find(|c| c.name == "t").unwrap().default
    );

    let _ = conn
        .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{table}`"))
        .await;
    let _ = conn
        .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{table}_2`"))
        .await;
}
