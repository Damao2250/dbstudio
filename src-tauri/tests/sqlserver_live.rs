//! SQL Server 端到端集成测试。
//!
//! 默认连接 `127.0.0.1:1433`，可用环境变量覆盖：
//! `DBSTUDIO_SQLSERVER_HOST` / `PORT` / `USER` / `PASSWORD` / `DB`。
//! 连不上就跳过，不阻塞 CI。

use dbstudio_lib::driver::dialect::{ColumnSpec, IndexSpec, TableSpec};
use dbstudio_lib::driver::{CollectSink, ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    let host = std::env::var("DBSTUDIO_SQLSERVER_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("DBSTUDIO_SQLSERVER_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(1433);
    let username = std::env::var("DBSTUDIO_SQLSERVER_USER").unwrap_or_else(|_| "sa".into());
    let password = std::env::var("DBSTUDIO_SQLSERVER_PASSWORD").unwrap_or_default();
    let database = std::env::var("DBSTUDIO_SQLSERVER_DB").unwrap_or_else(|_| "master".into());
    ConnConfig {
        kind: DbKind::SqlServer,
        host,
        port,
        username,
        password,
        database: Some(database),
        ssl: false,
        ssl_mode: String::new(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: Some(3),
        file: None,
        ssh: None,
        proxy: None,

        legacy_syntax: false,
    }
}

#[tokio::test]
async fn sqlserver_end_to_end() {
    let driver = match driver_for(DbKind::SqlServer) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：SQL Server 驱动不可用 ({e})");
            return;
        }
    };

    let version = match driver.test(&cfg()).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：SQL Server 不可用 ({e})");
            return;
        }
    };
    assert!(!version.is_empty(), "version = {version}");

    let conn = driver.connect(&cfg()).await.expect("connect");

    // 1. 库列表
    let dbs = conn.list_databases().await.unwrap();
    assert!(dbs.iter().any(|d| d == "master"), "dbs = {dbs:?}");

    // 2. 建表（走 Dialect 生成 DDL）
    let d = conn.dialect();
    let _ = conn.exec("DROP TABLE IF EXISTS [dbo].[_dbstudio_it]").await;

    let spec = TableSpec {
        name: "_dbstudio_it".into(),
        columns: vec![
            ColumnSpec {
                name: "id".into(),
                type_name: "int".into(),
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
                type_name: "nvarchar(64)".into(),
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
                type_name: "decimal(12,2)".into(),
                nullable: true,
                default: Some("0".into()),
                auto_increment: false,
                primary: false,
                comment: None,
                original_name: None,
                dropped: false,
            },
        ],
        indexes: vec![IndexSpec {
            name: "idx_name".into(),
            columns: vec!["name".into()],
            unique: false,
            primary: false,
            dropped: false,
        }],
        foreign_keys: vec![],
        comment: None,
        engine: None,
        charset: None,
    };
    for stmt in d.create_table("", &spec) {
        conn.exec(&stmt).await.expect("create table");
    }

    // 3. 插入
    for i in 1..=3 {
        let sql = d.insert_row(
            "",
            "_dbstudio_it",
            &[
                (
                    "name".into(),
                    dbstudio_lib::driver::CellValue::Text(format!("row-{i}")),
                ),
                (
                    "amount".into(),
                    dbstudio_lib::driver::CellValue::Float(i as f64 * 1.5),
                ),
            ],
        );
        conn.exec(&sql).await.expect("insert");
    }

    // 4. 查询
    let (cols, rows) = conn
        .query_rows(
            "SELECT id, name, amount FROM [dbo].[_dbstudio_it] ORDER BY id",
            100,
        )
        .await
        .unwrap();
    assert_eq!(cols.len(), 3);
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0][1].as_text().as_deref(), Some("row-1"));

    // 5. 元数据
    let columns = conn.list_columns("", "_dbstudio_it").await.unwrap();
    assert!(columns.iter().any(|c| c.name == "id" && c.key == "PRI"));
    assert!(columns.iter().any(|c| c.name == "name"));
    let indexes = conn.list_indexes("", "_dbstudio_it").await.unwrap();
    assert!(indexes.iter().any(|i| i.name == "idx_name"));
    assert_eq!(
        conn.primary_key("", "_dbstudio_it").await.unwrap(),
        vec!["id"]
    );

    // 6. DDL
    let ddl = conn.table_ddl("", "_dbstudio_it").await.unwrap();
    assert!(ddl.contains("CREATE TABLE"));
    assert!(ddl.contains("_dbstudio_it"));

    // 7. GO 批处理分隔符
    let mut sink = CollectSink {
        columns: Vec::new(),
        rows: Vec::new(),
        max_rows: 100,
        truncated: false,
    };
    conn.execute(
        "q-go",
        "SELECT 1 AS a\nGO\nSELECT 2 AS b",
        None,
        100,
        100,
        &mut sink,
    )
    .await
    .expect("GO batch");
    assert_eq!(sink.rows.len(), 2);

    // 8. 清理
    conn.exec("DROP TABLE IF EXISTS [dbo].[_dbstudio_it]")
        .await
        .expect("drop");
    conn.close().await;
}

#[tokio::test]
async fn sqlserver_cancel_long_query() {
    let driver = match driver_for(DbKind::SqlServer) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：SQL Server 驱动不可用 ({e})");
            return;
        }
    };
    if let Err(e) = driver.test(&cfg()).await {
        eprintln!("跳过：SQL Server 不可用 ({e})");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");
    let runner = conn.clone();
    let task = tokio::spawn(async move {
        runner
            .query_rows("WAITFOR DELAY '00:00:30'; SELECT 1 AS ok", 10)
            .await
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    if let Err(e) = conn.cancel("cancel-test").await {
        eprintln!("跳过：当前账号无法执行 KILL ({e})");
        task.abort();
        return;
    }
    let res = tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .expect("cancel 后查询没有结束")
        .expect("join");
    assert!(res.is_err(), "查询应该被 KILL 中断");
}
