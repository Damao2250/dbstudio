//! 导入向导端到端测试（真实 MySQL）。

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::import::{ImportOptions, ImportSink, ImportSpec, preview, run};

struct Sink {
    logs: Vec<String>,
    done: Option<u64>,
    errors: Vec<String>,
}
impl Sink {
    fn new() -> Self {
        Self {
            logs: vec![],
            done: None,
            errors: vec![],
        }
    }
}
impl ImportSink for Sink {
    fn log(&mut self, m: &str) {
        self.logs.push(m.to_string());
    }
    fn progress(&mut self, _r: u64, _t: u64) {}
    fn finished(&mut self, n: u64) {
        self.done = Some(n);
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

/// 每个测试用独立的表名，避免并行互相踩
async fn setup(conn: &Arc<dyn dbstudio_lib::driver::Connection>, table: &str) {
    let _ = conn
        .exec(&format!("DROP TABLE IF EXISTS `damao-test`.`{table}`"))
        .await;
    conn.exec(&format!(
        "CREATE TABLE `damao-test`.`{table}` (         `id` INT NOT NULL PRIMARY KEY,         `name` VARCHAR(64) NULL,         `amount` DECIMAL(12,2) NULL,         `note` TEXT NULL)"
    ))
    .await
    .unwrap();
}

#[tokio::test]
async fn import_csv_with_quotes_and_nulls() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();
    const TABLE: &str = "_imp_csv";
    setup(&conn, TABLE).await;

    let path = std::env::temp_dir().join("dbstudio_imp.csv");
    // 含逗号、引号、换行、空值
    std::fs::write(
        &path,
        "id,name,amount,note\n\
         1,\"张,伟\",100.50,ok\n\
         2,\"he said \"\"hi\"\"\",200,\"line1\nline2\"\n\
         3,,,\n",
    )
    .unwrap();
    let path_str = path.to_string_lossy().to_string();

    let opts = ImportOptions {
        empty_as_null: true,
        ..Default::default()
    };

    // 预览
    let p = preview(&conn, "damao-test", TABLE, &path_str, &opts, 10)
        .await
        .expect("preview");
    assert_eq!(p.source_columns, vec!["id", "name", "amount", "note"]);
    assert_eq!(p.total_rows, 3);
    assert_eq!(p.target_columns.len(), 4);
    assert_eq!(p.rows[0][1], "张,伟");

    // 导入
    let spec = ImportSpec {
        session_id: "s".into(),
        database: "damao-test".into(),
        table: TABLE.into(),
        path: path_str.clone(),
        mapping: vec![
            Some("id".into()),
            Some("name".into()),
            Some("amount".into()),
            Some("note".into()),
        ],
        options: opts,
    };
    let mut sink = Sink::new();
    let n = run(
        conn.clone(),
        &spec,
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await
    .expect("import");
    assert_eq!(n, 3);
    assert_eq!(sink.done, Some(3));
    assert!(sink.errors.is_empty());

    // 校验
    let (_, rows) = conn
        .query_rows(
            &format!("SELECT id, name, amount, note FROM `damao-test`.`{TABLE}` ORDER BY id"),
            10,
        )
        .await
        .unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0][1].as_text().unwrap(), "张,伟");
    assert_eq!(
        rows[0][2].as_text().unwrap(),
        "100.50",
        "DECIMAL 精度应保留"
    );
    assert_eq!(rows[1][1].as_text().unwrap(), "he said \"hi\"");
    assert_eq!(rows[1][3].as_text().unwrap(), "line1\nline2");
    // 第 3 行空串 → NULL
    assert!(
        matches!(rows[2][1], dbstudio_lib::driver::CellValue::Null),
        "空串应导入为 NULL"
    );

    let _ = conn
        .exec(&format!("DROP TABLE `damao-test`.`{TABLE}`"))
        .await;
    let _ = std::fs::remove_file(&path);
    conn.close().await;
}

#[tokio::test]
async fn import_json_with_partial_mapping() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();
    const TABLE: &str = "_imp_json";
    setup(&conn, TABLE).await;

    let path = std::env::temp_dir().join("dbstudio_imp.json");
    std::fs::write(
        &path,
        r#"[{"id":1,"name":"a","amount":10.5,"extra":"忽略"},{"id":2,"name":"b","amount":20}]"#,
    )
    .unwrap();
    let path_str = path.to_string_lossy().to_string();

    let opts = ImportOptions {
        format: "json".into(),
        ..Default::default()
    };
    let p = preview(&conn, "damao-test", TABLE, &path_str, &opts, 10)
        .await
        .expect("preview");
    assert!(p.source_columns.contains(&"extra".to_string()));

    // 只映射 id / name / amount，extra 丢弃
    let spec = ImportSpec {
        session_id: "s".into(),
        database: "damao-test".into(),
        table: TABLE.into(),
        path: path_str.clone(),
        mapping: vec![
            Some("id".into()),
            Some("name".into()),
            Some("amount".into()),
            None,
        ],
        options: opts,
    };
    let mut sink = Sink::new();
    let n = run(
        conn.clone(),
        &spec,
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await
    .expect("import");
    assert_eq!(n, 2);

    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `damao-test`.`{TABLE}`"), 1)
        .await
        .unwrap();
    assert_eq!(rows[0][0].as_text().unwrap(), "2");

    let _ = conn
        .exec(&format!("DROP TABLE `damao-test`.`{TABLE}`"))
        .await;
    let _ = std::fs::remove_file(&path);
    conn.close().await;
}

#[tokio::test]
async fn import_reports_bad_row() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();
    const TABLE: &str = "_imp_bad";
    setup(&conn, TABLE).await;

    // id 重复 → 主键冲突，应报错并指出行号
    let path = std::env::temp_dir().join("dbstudio_imp_bad.csv");
    std::fs::write(&path, "id,name\n1,a\n1,b\n").unwrap();
    let path_str = path.to_string_lossy().to_string();

    let spec = ImportSpec {
        session_id: "s".into(),
        database: "damao-test".into(),
        table: TABLE.into(),
        path: path_str.clone(),
        mapping: vec![Some("id".into()), Some("name".into())],
        options: ImportOptions::default(),
    };
    let mut sink = Sink::new();
    let r = run(
        conn.clone(),
        &spec,
        Arc::new(AtomicBool::new(false)),
        &mut sink,
    )
    .await;
    assert!(r.is_err(), "主键冲突应报错");
    assert!(r.unwrap_err().to_string().contains("行"), "错误应带行号");

    let _ = conn
        .exec(&format!("DROP TABLE `damao-test`.`{TABLE}`"))
        .await;
    let _ = std::fs::remove_file(&path);
    conn.close().await;
}
