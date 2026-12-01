//! 备份 / 还原端到端测试（真实 MySQL）。

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use dbstudio_lib::backup::{BackupOptions, BackupSink, RestoreOptions, dump, restore};
use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

struct TestSink {
    logs: Vec<String>,
    done: bool,
    errors: Vec<String>,
}

impl TestSink {
    fn new() -> Self {
        Self {
            logs: vec![],
            done: false,
            errors: vec![],
        }
    }
}

impl BackupSink for TestSink {
    fn log(&mut self, m: &str) {
        self.logs.push(m.to_string());
    }
    fn progress(&mut self, _t: &str, _r: u64, _b: u64) {}
    fn finished(&mut self, _r: u64, _b: u64, _p: &str) {
        self.done = true;
    }
    fn failed(&mut self, m: &str) {
        self.errors.push(m.to_string());
    }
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

#[tokio::test]
async fn backup_and_restore_roundtrip() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");

    // 准备表：含 BLOB，验证完整二进制
    let _ = conn.exec("DROP TABLE IF EXISTS `damao-test`.`_bk_t`").await;
    conn.exec(
        "CREATE TABLE `damao-test`.`_bk_t` (\
           `id` INT NOT NULL PRIMARY KEY,\
           `name` VARCHAR(64) NULL,\
           `blob_col` VARBINARY(64) NULL)",
    )
    .await
    .expect("create");

    for i in 1..=30 {
        conn.exec(&format!(
            "INSERT INTO `damao-test`.`_bk_t` VALUES ({i}, 'name-{i}', UNHEX('DEADBEEF{i:02X}'))"
        ))
        .await
        .unwrap();
    }

    let path = std::env::temp_dir().join("dbstudio_backup_it.sql");
    let path_str = path.to_string_lossy().to_string();
    let _ = std::fs::remove_file(&path);

    // ---- 备份 ----
    let mut sink = TestSink::new();
    let (rows, bytes) = dump(
        conn.clone(),
        "damao-test",
        &path_str,
        &BackupOptions {
            tables: Some(vec!["_bk_t".into()]),
            ..Default::default()
        },
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await
    .expect("dump");

    assert_eq!(rows, 30, "应导出 30 行");
    assert!(bytes > 0, "文件应非空");
    assert!(sink.done);
    assert!(sink.errors.is_empty());

    let script = std::fs::read_to_string(&path).expect("read dump");
    assert!(script.contains("CREATE TABLE"), "应包含建表语句");
    assert!(script.contains("INSERT INTO"), "应包含插入语句");
    assert!(script.contains("DEADBEEF"), "BLOB 应以十六进制完整导出");
    assert!(
        script.contains("SET FOREIGN_KEY_CHECKS=0"),
        "应有关外键检查"
    );

    // ---- 删表后还原 ----
    conn.exec("DROP TABLE `damao-test`.`_bk_t`").await.unwrap();

    let mut sink2 = TestSink::new();
    let n = restore(
        conn.clone(),
        &path_str,
        &RestoreOptions::default(),
        Arc::new(AtomicBool::new(false)),
        &mut sink2,
    )
    .await
    .expect("restore");
    assert!(n >= 2, "至少执行建表 + 插入，实际 {n}");
    assert!(sink2.done);

    // ---- 校验 ----
    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM `damao-test`.`_bk_t`", 1)
        .await
        .unwrap();
    assert_eq!(rows[0][0].as_text().unwrap(), "30", "还原后应有 30 行");

    let (_, rows) = conn
        .query_rows(
            "SELECT HEX(blob_col) FROM `damao-test`.`_bk_t` WHERE id = 7",
            1,
        )
        .await
        .unwrap();
    assert_eq!(
        rows[0][0].as_text().unwrap().to_uppercase(),
        "DEADBEEF07",
        "BLOB 内容应完整还原"
    );

    // 清理
    let _ = conn.exec("DROP TABLE `damao-test`.`_bk_t`").await;
    let _ = std::fs::remove_file(&path);
    conn.close().await;
}

#[tokio::test]
async fn backup_gzip_roundtrip() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");

    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_bk_gz`")
        .await;
    conn.exec("CREATE TABLE `damao-test`.`_bk_gz` (`id` INT PRIMARY KEY, `v` VARCHAR(32))")
        .await
        .unwrap();
    for i in 1..=10 {
        conn.exec(&format!(
            "INSERT INTO `damao-test`.`_bk_gz` VALUES ({i}, 'v{i}')"
        ))
        .await
        .unwrap();
    }

    let path = std::env::temp_dir().join("dbstudio_backup_gz.sql.gz");
    let path_str = path.to_string_lossy().to_string();
    let _ = std::fs::remove_file(&path);

    let mut sink = TestSink::new();
    dump(
        conn.clone(),
        "damao-test",
        &path_str,
        &BackupOptions {
            compress: true,
            tables: Some(vec!["_bk_gz".into()]),
            ..Default::default()
        },
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await
    .expect("dump gz");

    // gzip 魔数
    let raw = std::fs::read(&path).unwrap();
    assert_eq!(&raw[..2], &[0x1f, 0x8b], "应为 gzip 格式");

    conn.exec("DROP TABLE `damao-test`.`_bk_gz`").await.unwrap();
    let mut sink2 = TestSink::new();
    restore(
        conn.clone(),
        &path_str,
        &RestoreOptions::default(),
        Arc::new(AtomicBool::new(false)),
        &mut sink2,
    )
    .await
    .expect("restore gz");

    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM `damao-test`.`_bk_gz`", 1)
        .await
        .unwrap();
    assert_eq!(rows[0][0].as_text().unwrap(), "10");

    let _ = conn.exec("DROP TABLE `damao-test`.`_bk_gz`").await;
    let _ = std::fs::remove_file(&path);
    conn.close().await;
}

#[tokio::test]
async fn restore_reports_error() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");

    let path = std::env::temp_dir().join("dbstudio_bad.sql");
    std::fs::write(&path, "SELECT 1;\nTHIS IS NOT SQL;\nSELECT 2;").unwrap();

    let mut sink = TestSink::new();
    let r = restore(
        conn.clone(),
        &path.to_string_lossy(),
        &RestoreOptions::default(),
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await;
    assert!(r.is_err(), "遇到非法语句应报错");
    assert!(!sink.errors.is_empty());

    // 继续模式：应跑完剩余语句
    let mut sink2 = TestSink::new();
    let r2 = restore(
        conn.clone(),
        &path.to_string_lossy(),
        &RestoreOptions {
            continue_on_error: true,
            ..Default::default()
        },
        Arc::new(AtomicBool::new(false)),
        &mut sink2,
    )
    .await;
    assert!(r2.is_ok(), "继续模式不应中断");
    assert!(r2.unwrap() >= 2, "应执行成功的语句");

    let _ = std::fs::remove_file(&path);
    conn.close().await;
}
