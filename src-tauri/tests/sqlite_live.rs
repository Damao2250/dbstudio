//! SQLite 驱动端到端测试（自包含，无需外部服务）。

use dbstudio_lib::driver::dialect::{ColumnSpec, TableSpec};
use dbstudio_lib::driver::{CellValue, ConnConfig, DbKind, driver_for};

fn cfg(path: &str) -> ConnConfig {
    ConnConfig {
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
        file: Some(path.to_string()),
        ssh: None,
        proxy: None,

        legacy_syntax: false,
    }
}

#[tokio::test]
async fn sqlite_end_to_end() {
    let path = std::env::temp_dir().join("dbstudio_it.db");
    let _ = std::fs::remove_file(&path);
    let p = path.to_string_lossy().to_string();

    let driver = driver_for(DbKind::Sqlite).unwrap();
    let version = driver.test(&cfg(&p)).await.expect("test");
    assert!(version.contains("SQLite"), "version = {version}");

    let conn = driver.connect(&cfg(&p)).await.expect("connect");
    let d = conn.dialect();

    let spec = TableSpec {
        name: "users".into(),
        columns: vec![
            ColumnSpec {
                name: "id".into(),
                type_name: "INTEGER".into(),
                nullable: false,
                default: None,
                auto_increment: true,
                primary: true,
                comment: None,
                original_name: None,
                dropped: false,
            },
            ColumnSpec {
                name: "name".into(),
                type_name: "TEXT".into(),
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
        comment: None,
        engine: None,
        charset: None,
    };
    for s in d.create_table("main", &spec) {
        conn.exec(&s).await.expect("create");
    }

    for i in 1..=3 {
        let sql = d.insert_row(
            "main",
            "users",
            &[("name".into(), CellValue::Text(format!("u{i}")))],
        );
        conn.exec(&sql).await.expect("insert");
    }

    let (cols, rows) = conn
        .query_rows("SELECT id, name FROM users ORDER BY id", 100)
        .await
        .unwrap();
    assert_eq!(cols.len(), 2);
    assert_eq!(rows.len(), 3);
    assert_eq!(cols[0].name, "id");

    let tables = conn.list_tables("main").await.unwrap();
    assert!(tables.iter().any(|t| t.name == "users"));

    let columns = conn.list_columns("main", "users").await.unwrap();
    assert_eq!(columns.len(), 2);
    assert_eq!(columns[0].key, "PRI");

    let ddl = conn.table_ddl("main", "users").await.unwrap();
    assert!(ddl.to_uppercase().contains("CREATE TABLE"), "ddl = {ddl}");

    let pk = conn.primary_key("main", "users").await.unwrap();
    assert_eq!(pk, vec!["id".to_string()]);

    // 分页 + 过滤
    let sql = d.select_page("main", "users", 2, 1, Some("id ASC"), Some("id > 0"));
    let (_, rows) = conn.query_rows(&sql, 10).await.unwrap();
    assert_eq!(rows.len(), 2);

    conn.close().await;
    let _ = std::fs::remove_file(&path);
}

/// SQLite 没有 `TRUNCATE TABLE`，必须走 `DELETE FROM`，
/// 并且要重置 `sqlite_sequence`，否则自增 id 会接着涨。
#[tokio::test]
async fn sqlite_truncate_resets_autoincrement() {
    let path = std::env::temp_dir().join("dbstudio_it_truncate.db");
    let _ = std::fs::remove_file(&path);
    let p = path.to_string_lossy().to_string();

    let driver = driver_for(DbKind::Sqlite).unwrap();
    let conn = driver.connect(&cfg(&p)).await.expect("connect");
    let d = conn.dialect();

    conn.exec("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)")
        .await
        .expect("create");
    conn.exec("INSERT INTO t (v) VALUES ('a'), ('b'), ('c')")
        .await
        .expect("insert");

    // 生成的语句不能是 TRUNCATE TABLE（SQLite 不支持）
    let stmts = d.truncate_statements("main", "t");
    assert_eq!(stmts.len(), 2, "stmts = {stmts:?}");
    assert!(
        !stmts[0].to_uppercase().contains("TRUNCATE"),
        "SQLite 不支持 TRUNCATE：{}",
        stmts[0]
    );
    assert!(stmts[0].to_uppercase().starts_with("DELETE FROM"));
    assert!(stmts[1].contains("sqlite_sequence"));

    for (i, sql) in stmts.iter().enumerate() {
        conn.exec(sql)
            .await
            .unwrap_or_else(|e| panic!("语句 {i} 失败: {e}"));
    }

    // 数据清空
    let (_, rows) = conn.query_rows("SELECT COUNT(*) FROM t", 10).await.unwrap();
    assert_eq!(format!("{:?}", rows[0][0]), "Int(0)");

    // 自增序列重置：新插入的 id 应该回到 1
    conn.exec("INSERT INTO t (v) VALUES ('d')").await.unwrap();
    let (_, rows) = conn.query_rows("SELECT id FROM t", 10).await.unwrap();
    assert_eq!(
        format!("{:?}", rows[0][0]),
        "Int(1)",
        "截断后自增 id 应重置为 1，实际 = {:?}",
        rows[0][0]
    );

    conn.close().await;
    let _ = std::fs::remove_file(&path);
}

/// 没有 AUTOINCREMENT 的表：sqlite_sequence 不存在，
/// 收尾语句会失败，但主操作必须成功（commands 层会忽略后续失败）。
#[tokio::test]
async fn sqlite_truncate_plain_table_ok() {
    let path = std::env::temp_dir().join("dbstudio_it_truncate2.db");
    let _ = std::fs::remove_file(&path);
    let p = path.to_string_lossy().to_string();

    let driver = driver_for(DbKind::Sqlite).unwrap();
    let conn = driver.connect(&cfg(&p)).await.expect("connect");
    let d = conn.dialect();

    conn.exec("CREATE TABLE plain (id INTEGER PRIMARY KEY, v TEXT)")
        .await
        .expect("create");
    conn.exec("INSERT INTO plain (v) VALUES ('a')")
        .await
        .expect("insert");

    let stmts = d.truncate_statements("main", "plain");
    // 第一条必须成功
    conn.exec(&stmts[0]).await.expect("主操作必须成功");
    // 第二条允许失败（sqlite_sequence 不存在）
    let _ = conn.exec(&stmts[1]).await;

    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM plain", 10)
        .await
        .unwrap();
    assert_eq!(format!("{:?}", rows[0][0]), "Int(0)");

    conn.close().await;
    let _ = std::fs::remove_file(&path);
}

#[tokio::test]
async fn sqlite_cancel_interrupts_long_query() {
    let path = std::env::temp_dir().join("dbstudio_it_cancel.db");
    let _ = std::fs::remove_file(&path);
    let p = path.to_string_lossy().to_string();
    let driver = driver_for(DbKind::Sqlite).unwrap();
    let conn = driver.connect(&cfg(&p)).await.expect("connect");

    let runner = conn.clone();
    let task = tokio::spawn(async move {
        runner
            .query_rows(
                "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt) \
                 SELECT count(*) FROM cnt",
                10,
            )
            .await
    });
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    conn.cancel("cancel-test").await.expect("cancel");
    let res = tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .expect("cancel 后查询没有结束")
        .expect("join");
    assert!(res.is_err(), "查询应该被中断");
    conn.close().await;
}
