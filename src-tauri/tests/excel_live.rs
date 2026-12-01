//! Excel 导入：真实 .xlsx 文件 → 表。

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::import::{
    ImportOptions, ImportSink, ImportSpec, excel_sheets, preview, read_excel, run,
};

struct Sink {
    done: Option<u64>,
}
impl ImportSink for Sink {
    fn log(&mut self, _m: &str) {}
    fn progress(&mut self, _r: u64, _t: u64) {}
    fn finished(&mut self, n: u64) {
        self.done = Some(n);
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

/// 测试夹具（由 openpyxl 生成，含中文表名、布尔、日期、多工作表）
fn fixture() -> Option<String> {
    let p =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/import_demo.xlsx");
    p.exists().then(|| p.to_string_lossy().to_string())
}

#[tokio::test]
async fn excel_sheets_and_read() {
    let Some(p) = fixture() else {
        eprintln!("跳过：缺少 tests/fixtures/import_demo.xlsx");
        return;
    };

    let sheets = excel_sheets(&p).expect("sheets");
    assert_eq!(sheets, vec!["订单", "第二页"]);

    // 默认第一个工作表
    let (cols, rows) = read_excel(&p, None, true).expect("read");
    assert_eq!(cols, vec!["id", "name", "amount", "paid", "created_at"]);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0][0], "1", "整数不应带 .0");
    assert_eq!(rows[0][1], "张伟");
    assert_eq!(rows[0][2], "100.5");
    assert_eq!(rows[0][3], "true");
    assert!(rows[0][4].starts_with("2026-01-01"), "实际 {}", rows[0][4]);

    // 指定第二个工作表
    let (cols, rows) = read_excel(&p, Some("第二页"), true).expect("read2");
    assert_eq!(cols, vec!["x", "y"]);
    assert_eq!(rows[0], vec!["9", "8"]);

    // 不存在的工作表
    let e = read_excel(&p, Some("不存在"), true).unwrap_err();
    assert!(e.to_string().contains("不存在"));
}

#[tokio::test]
async fn excel_import_into_mysql() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let Some(p) = fixture() else {
        eprintln!("跳过：缺少 xlsx");
        return;
    };
    let conn = driver.connect(&cfg()).await.unwrap();

    let _ = conn.exec("DROP TABLE IF EXISTS `damao-test`.`_xl_t`").await;
    conn.exec(
        "CREATE TABLE `damao-test`.`_xl_t` (\
         `id` INT PRIMARY KEY, `name` VARCHAR(64), `amount` DECIMAL(12,2), \
         `paid` TINYINT(1), `created_at` DATETIME)",
    )
    .await
    .unwrap();

    let opts = ImportOptions {
        format: "excel".into(),
        ..Default::default()
    };

    let pv = preview(&conn, "damao-test", "_xl_t", &p, &opts, 10)
        .await
        .expect("preview");
    assert_eq!(pv.total_rows, 2);
    assert_eq!(pv.source_columns.len(), 5);

    let spec = ImportSpec {
        session_id: "s".into(),
        database: "damao-test".into(),
        table: "_xl_t".into(),
        path: p,
        mapping: vec![
            Some("id".into()),
            Some("name".into()),
            Some("amount".into()),
            Some("paid".into()),
            Some("created_at".into()),
        ],
        options: opts,
    };
    let mut sink = Sink { done: None };
    let n = run(
        conn.clone(),
        &spec,
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await
    .expect("import");
    assert_eq!(n, 2);
    assert_eq!(sink.done, Some(2));

    let (_, rows) = conn
        .query_rows(
            "SELECT id, name, amount, paid FROM `damao-test`.`_xl_t` ORDER BY id",
            10,
        )
        .await
        .unwrap();
    assert_eq!(rows[0][1].as_text().unwrap(), "张伟");
    assert_eq!(rows[0][2].as_text().unwrap(), "100.50");
    assert_eq!(rows[1][2].as_text().unwrap(), "200.00");

    let _ = conn.exec("DROP TABLE `damao-test`.`_xl_t`").await;
    conn.close().await;
}
