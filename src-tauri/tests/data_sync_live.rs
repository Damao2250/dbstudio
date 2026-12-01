//! 数据同步：真实 MySQL 双表比对与执行。

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use dbstudio_lib::data_sync::{DataSyncOptions, DataSyncResult, SyncSink, apply, plan};
use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

struct Sink {
    logs: Vec<String>,
    result: Option<DataSyncResult>,
}
impl SyncSink for Sink {
    fn log(&mut self, m: &str) {
        self.logs.push(m.to_string());
    }
    fn progress(&mut self, _d: u64, _t: u64) {}
    fn finished(&mut self, r: &DataSyncResult) {
        self.result = Some(r.clone());
    }
    fn failed(&mut self, _m: &str) {}
}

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

async fn setup(conn: &Arc<dyn dbstudio_lib::driver::Connection>, src: &str, tgt: &str) {
    for t in [src, tgt] {
        let _ = conn
            .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{t}`"))
            .await;
        conn.exec(&format!(
            "CREATE TABLE `damao-test`.`{t}` (\
             `id` INT NOT NULL PRIMARY KEY, `name` VARCHAR(32), `amount` DECIMAL(10,2))"
        ))
        .await
        .unwrap();
    }
    // 源表：1,2,3,4
    for (id, name, amt) in [
        (1, "a", "10.00"),
        (2, "b", "20.00"),
        (3, "c", "30.00"),
        (4, "d", "40.00"),
    ] {
        conn.exec(&format!(
            "INSERT INTO `damao-test`.`{src}` VALUES ({id}, '{name}', {amt})"
        ))
        .await
        .unwrap();
    }
    // 目标表：1(同), 2(金额不同), 3(名字不同), 9(目标端独有)
    for (id, name, amt) in [
        (1, "a", "10.00"),
        (2, "b", "99.00"),
        (3, "X", "30.00"),
        (9, "z", "90.00"),
    ] {
        conn.exec(&format!(
            "INSERT INTO `damao-test`.`{tgt}` VALUES ({id}, '{name}', {amt})"
        ))
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn diff_and_apply() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();
    setup(&conn, "_ds_src", "_ds_tgt").await;

    let opts = DataSyncOptions {
        key_columns: vec!["id".into()],
        do_insert: true,
        do_update: true,
        do_delete: false,
        batch_size: 100,
    };

    let (p, data) = plan(
        &conn,
        "damao-test",
        "_ds_src",
        &conn,
        "damao-test",
        "_ds_tgt",
        &opts,
    )
    .await
    .expect("plan");

    assert_eq!(p.source_rows, 4);
    assert_eq!(p.target_rows, 4);
    assert_eq!(p.inserts, 1, "id=4 应插入");
    assert_eq!(p.updates, 2, "id=2/3 应更新");
    assert_eq!(p.deletes, 1, "id=9 是目标端独有");
    assert_eq!(p.unchanged, 1, "id=1 未变");
    assert_eq!(p.common_columns, vec!["id", "name", "amount"]);

    // 样例里应能看到具体差异
    assert!(p.update_samples.iter().any(|s| s.detail.contains("amount")));

    let mut sink = Sink {
        logs: vec![],
        result: None,
    };
    let r = apply(
        conn.clone(),
        "damao-test",
        "_ds_tgt",
        &p,
        data,
        &opts,
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await
    .expect("apply");

    assert_eq!(r.inserted, 1);
    assert_eq!(r.updated, 2);
    assert_eq!(r.deleted, 0, "do_delete=false 不应删除");

    // 校验目标表内容
    let (_, rows) = conn
        .query_rows(
            "SELECT id, name, amount FROM `damao-test`.`_ds_tgt` ORDER BY id",
            20,
        )
        .await
        .unwrap();
    assert_eq!(rows.len(), 5, "4 条源 + 1 条目标独有");
    assert_eq!(rows[1][2].as_text().unwrap(), "20.00", "id=2 金额应被更新");
    assert_eq!(rows[2][1].as_text().unwrap(), "c", "id=3 名字应被更新");
    assert_eq!(rows[4][0].as_text().unwrap(), "9", "id=9 应保留");

    // 再比一次：应该没有差异了（除了目标端独有的 9）
    let (p2, _d2) = plan(
        &conn,
        "damao-test",
        "_ds_src",
        &conn,
        "damao-test",
        "_ds_tgt",
        &opts,
    )
    .await
    .unwrap();
    assert_eq!(p2.inserts, 0);
    assert_eq!(p2.updates, 0);
    assert_eq!(p2.unchanged, 4);

    for t in ["_ds_src", "_ds_tgt"] {
        let _ = conn.exec(&format!("DROP TABLE `damao-test`.`{t}`")).await;
    }
    conn.close().await;
}

#[tokio::test]
async fn delete_when_enabled() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();
    setup(&conn, "_ds_src2", "_ds_tgt2").await;

    let opts = DataSyncOptions {
        key_columns: vec!["id".into()],
        do_insert: false,
        do_update: false,
        do_delete: true,
        batch_size: 100,
    };
    let (p, data) = plan(
        &conn,
        "damao-test",
        "_ds_src2",
        &conn,
        "damao-test",
        "_ds_tgt2",
        &opts,
    )
    .await
    .unwrap();
    assert_eq!(p.deletes, 1);

    let mut sink = Sink {
        logs: vec![],
        result: None,
    };
    let r = apply(
        conn.clone(),
        "damao-test",
        "_ds_tgt2",
        &p,
        data,
        &opts,
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await
    .unwrap();
    assert_eq!(r.deleted, 1);

    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM `damao-test`.`_ds_tgt2`", 1)
        .await
        .unwrap();
    assert_eq!(rows[0][0].as_text().unwrap(), "3", "id=9 应被删除");

    for t in ["_ds_src2", "_ds_tgt2"] {
        let _ = conn.exec(&format!("DROP TABLE `damao-test`.`{t}`")).await;
    }
    conn.close().await;
}

#[tokio::test]
async fn rejects_missing_key() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();
    setup(&conn, "_ds_src3", "_ds_tgt3").await;

    let opts = DataSyncOptions::default(); // key_columns 为空
    let r = plan(
        &conn,
        "damao-test",
        "_ds_src3",
        &conn,
        "damao-test",
        "_ds_tgt3",
        &opts,
    )
    .await;
    assert!(r.is_err(), "没选主键应报错");

    let opts = DataSyncOptions {
        key_columns: vec!["不存在".into()],
        ..Default::default()
    };
    let r = plan(
        &conn,
        "damao-test",
        "_ds_src3",
        &conn,
        "damao-test",
        "_ds_tgt3",
        &opts,
    )
    .await;
    assert!(r.is_err(), "主键列不存在应报错");

    for t in ["_ds_src3", "_ds_tgt3"] {
        let _ = conn.exec(&format!("DROP TABLE `damao-test`.`{t}`")).await;
    }
    conn.close().await;
}
