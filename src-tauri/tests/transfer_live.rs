//! 数据传输端到端测试（真实 MySQL）。
//!
//! 覆盖：追加 / 清空后追加 / 忽略冲突 三种模式，以及列映射与行数校验。
//! 本机没有 MySQL 时自动跳过。

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use dbstudio_lib::driver::dialect::{ColumnSpec, TableSpec};
use dbstudio_lib::driver::{CellValue, ColumnMeta, ConnConfig, DbKind, driver_for};
use dbstudio_lib::transfer::{ColumnMap, TransferMode, TransferSink, TransferSpec, run};

struct TestSink {
    started: bool,
    last_rows: u64,
    finished: bool,
    errors: Vec<String>,
}

impl TestSink {
    fn new() -> Self {
        Self {
            started: false,
            last_rows: 0,
            finished: false,
            errors: vec![],
        }
    }
}

impl TransferSink for TestSink {
    fn started(&mut self, _s: &[ColumnMeta], _t: &[String]) {
        self.started = true;
    }
    fn progress(&mut self, rows: u64, _ms: u64) {
        self.last_rows = rows;
    }
    fn log(&mut self, _m: &str) {}
    fn finished(&mut self, rows: u64, _ms: u64) {
        self.finished = true;
        self.last_rows = rows;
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

fn table_spec(name: &str) -> TableSpec {
    TableSpec {
        name: name.into(),
        columns: vec![
            ColumnSpec {
                name: "id".into(),
                type_name: "INT".into(),
                nullable: false,
                default: None,
                auto_increment: false,
                primary: true,
                comment: None,
                original_name: None,
                dropped: false,
            },
            ColumnSpec {
                name: "name".into(),
                type_name: "VARCHAR(64)".into(),
                nullable: true,
                default: None,
                auto_increment: false,
                primary: false,
                comment: None,
                original_name: None,
                dropped: false,
            },
            ColumnSpec {
                name: "amount".into(),
                type_name: "DECIMAL(12,2)".into(),
                nullable: true,
                default: None,
                auto_increment: false,
                primary: false,
                comment: None,
                original_name: None,
                dropped: false,
            },
        ],
        indexes: vec![],
        foreign_keys: vec![],
        comment: None,
        engine: None,
        charset: None,
    }
}

fn spec_for(mode: TransferMode, batch: usize, src: &str, dst: &str) -> TransferSpec {
    TransferSpec {
        source_session: "s".into(),
        source_sql: format!("SELECT id, name, amount FROM `damao-test`.`{src}` ORDER BY id"),
        target_session: "t".into(),
        target_db: "damao-test".into(),
        target_table: dst.into(),
        columns: vec![
            ColumnMap {
                source: "id".into(),
                target: "id".into(),
            },
            ColumnMap {
                source: "name".into(),
                target: "name".into(),
            },
            ColumnMap {
                source: "amount".into(),
                target: "amount".into(),
            },
        ],
        mode,
        batch_size: batch,
        page_size: 100,
    }
}

fn spec(mode: TransferMode, batch: usize) -> TransferSpec {
    spec_for(mode, batch, "_xfer_src", "_xfer_dst")
}

async fn count(conn: &Arc<dyn dbstudio_lib::driver::Connection>, table: &str) -> i64 {
    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `damao-test`.`{table}`"), 1)
        .await
        .unwrap();
    rows[0][0]
        .as_text()
        .and_then(|t| t.parse::<i64>().ok())
        .unwrap_or(-1)
}

#[tokio::test]
async fn sqlite_atomic_overwrite_preserves_original_on_late_failure() {
    let tmp = tempfile::tempdir().unwrap();
    let mut config = cfg();
    config.kind = DbKind::Sqlite;
    config.file = Some(
        tmp.path()
            .join("overwrite.sqlite")
            .to_string_lossy()
            .into_owned(),
    );
    let conn = driver_for(DbKind::Sqlite)
        .unwrap()
        .connect(&config)
        .await
        .unwrap();
    conn.exec("CREATE TABLE target(id INTEGER PRIMARY KEY); INSERT INTO target VALUES(99)")
        .await
        .unwrap();
    let mut spec = spec(TransferMode::Truncate, 1);
    spec.target_db = "main".into();
    spec.target_table = "target".into();
    spec.source_sql = "SELECT 1 AS id UNION ALL SELECT 1".into();
    spec.columns = vec![ColumnMap {
        source: "id".into(),
        target: "id".into(),
    }];
    let mut sink = TestSink::new();
    let cancelled = run(
        conn.clone(),
        conn.clone(),
        &spec,
        Arc::new(AtomicBool::new(true)),
        &mut sink,
    )
    .await
    .unwrap_err();
    assert_eq!(cancelled.to_string(), "传输已取消");
    assert!(!sink.finished);
    let err = run(
        conn.clone(),
        conn.clone(),
        &spec,
        Default::default(),
        &mut sink,
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("回滚"), "{err}");
    assert!(!sink.finished);
    let (_, rows) = conn.query_rows("SELECT id FROM target", 3).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0][0].as_text().as_deref(), Some("99"));
    spec.source_sql = "SELECT 1 AS id UNION ALL SELECT 2".into();
    let n = run(
        conn.clone(),
        conn.clone(),
        &spec,
        Default::default(),
        &mut sink,
    )
    .await
    .unwrap();
    assert_eq!(n, 2);
    let (_, rows) = conn
        .query_rows("SELECT id FROM target ORDER BY id", 3)
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1][0].as_text().as_deref(), Some("2"));
}

#[tokio::test]
async fn transfer_end_to_end() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");
    let d = conn.dialect();

    // 准备源表与目标表
    for t in ["_xfer_src", "_xfer_dst"] {
        let _ = conn
            .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{t}`"))
            .await;
        for stmt in d.create_table("damao-test", &table_spec(t)) {
            conn.exec(&stmt).await.expect("create table");
        }
    }

    // 源表灌 250 行
    for i in 1..=250 {
        let sql = d.insert_row(
            "damao-test",
            "_xfer_src",
            &[
                ("id".into(), CellValue::Int(i)),
                ("name".into(), CellValue::Text(format!("row-{i}"))),
                ("amount".into(), CellValue::Float(i as f64 * 1.25)),
            ],
        );
        conn.exec(&sql).await.expect("insert src");
    }
    assert_eq!(count(&conn, "_xfer_src").await, 250);

    let cancel = Arc::new(AtomicBool::new(false));

    // 1) 追加模式
    let mut sink = TestSink::new();
    let n = run(
        conn.clone(),
        conn.clone(),
        &spec(TransferMode::Append, 50),
        cancel.clone(),
        &mut sink,
    )
    .await
    .expect("transfer append");
    assert_eq!(n, 250, "返回行数");
    assert!(sink.started && sink.finished);
    assert!(sink.errors.is_empty());
    assert_eq!(count(&conn, "_xfer_dst").await, 250);

    // 2) 再追加一次 -> 主键冲突应报错（验证错误路径）
    let mut sink2 = TestSink::new();
    let dup = run(
        conn.clone(),
        conn.clone(),
        &spec(TransferMode::Append, 50),
        cancel.clone(),
        &mut sink2,
    )
    .await;
    assert!(dup.is_err(), "重复主键应当失败");

    // 3) 忽略冲突模式 -> 行数不变
    let mut sink3 = TestSink::new();
    run(
        conn.clone(),
        conn.clone(),
        &spec(TransferMode::Ignore, 50),
        cancel.clone(),
        &mut sink3,
    )
    .await
    .expect("transfer ignore");
    assert_eq!(count(&conn, "_xfer_dst").await, 250, "忽略冲突后行数不变");

    // 校验失败或源查询报错时，不能清空已有记录。
    let mut no_columns = spec(TransferMode::Truncate, 50);
    no_columns.columns.clear();
    let mut bad_source = spec(TransferMode::Truncate, 50);
    bad_source.source_sql = "SELECT * FROM `damao-test`.`_xfer_missing_table`".into();
    for invalid in [no_columns, bad_source] {
        let mut failed = TestSink::new();
        let result = run(
            conn.clone(),
            conn.clone(),
            &invalid,
            cancel.clone(),
            &mut failed,
        )
        .await;
        assert!(result.is_err());
        assert_eq!(count(&conn, "_xfer_dst").await, 250);
    }

    // 4) 清空后追加 -> 仍是 250（不是 500）
    let mut sink4 = TestSink::new();
    run(
        conn.clone(),
        conn.clone(),
        &spec(TransferMode::Truncate, 50),
        cancel.clone(),
        &mut sink4,
    )
    .await
    .expect("transfer truncate");
    assert_eq!(count(&conn, "_xfer_dst").await, 250, "清空后行数");

    // 5) 数据正确性抽查
    let (_, rows) = conn
        .query_rows(
            "SELECT name, amount FROM `damao-test`.`_xfer_dst` WHERE id = 100",
            1,
        )
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    match &rows[0][0] {
        CellValue::Text(s) => assert_eq!(s, "row-100"),
        other => panic!("unexpected {other:?}"),
    }

    // 清理
    for t in ["_xfer_src", "_xfer_dst"] {
        let _ = conn.exec(&format!("DROP TABLE `damao-test`.`{t}`")).await;
    }
    conn.close().await;
}

#[tokio::test]
async fn transfer_cancel_stops_early() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");
    let d = conn.dialect();

    for t in ["_xfer_src2", "_xfer_dst2"] {
        let _ = conn
            .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{t}`"))
            .await;
        for stmt in d.create_table("damao-test", &table_spec(t)) {
            conn.exec(&stmt).await.expect("create table");
        }
    }
    for i in 1..=200 {
        let sql = d.insert_row(
            "damao-test",
            "_xfer_src2",
            &[
                ("id".into(), CellValue::Int(i)),
                ("name".into(), CellValue::Text(format!("r{i}"))),
                ("amount".into(), CellValue::Float(1.0)),
            ],
        );
        conn.exec(&sql).await.unwrap();
    }

    // 一开始就置位取消
    let cancel = Arc::new(AtomicBool::new(true));
    let mut sink = TestSink::new();
    let err = run(
        conn.clone(),
        conn.clone(),
        &spec_for(TransferMode::Truncate, 10, "_xfer_src2", "_xfer_dst2"),
        cancel,
        &mut sink,
    )
    .await
    .unwrap_err();
    assert_eq!(err.to_string(), "传输已取消");
    assert!(!sink.finished);
    assert_eq!(count(&conn, "_xfer_dst2").await, 0);

    for t in ["_xfer_src2", "_xfer_dst2"] {
        let _ = conn.exec(&format!("DROP TABLE `damao-test`.`{t}`")).await;
    }
    conn.close().await;
}
