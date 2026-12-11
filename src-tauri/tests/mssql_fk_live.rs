//! SQL Server 外键端到端测试（docker-compose.test.yml 里的 sqlserver 服务）。
//! 连不上时自动跳过。

use dbstudio_lib::driver::dialect::{ColumnSpec, ForeignKeySpec, TableSpec};
use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    ConnConfig {
        kind: DbKind::SqlServer,
        host: std::env::var("DBSTUDIO_SQLSERVER_HOST").unwrap_or_else(|_| "127.0.0.1".into()),
        port: std::env::var("DBSTUDIO_SQLSERVER_PORT")
            .ok()
            .and_then(|p| p.parse().ok())
            .unwrap_or(51433),
        username: "sa".into(),
        password: std::env::var("DBSTUDIO_SQLSERVER_PASSWORD")
            .unwrap_or_else(|_| "Dbstudio!2026".into()),
        database: Some("master".into()),
        ssl: false,
        ssl_mode: String::new(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: Some(10),
        file: None,
        ssh: None,
        proxy: None,
        legacy_syntax: false,
    }
}

fn col(name: &str, type_name: &str, pk: bool) -> ColumnSpec {
    ColumnSpec {
        name: name.into(),
        type_name: type_name.into(),
        nullable: !pk,
        default: None,
        auto_increment: pk,
        primary: pk,
        comment: None,
        original_name: None,
        dropped: false,
    }
}

fn spec(name: &str, columns: Vec<ColumnSpec>, fks: Vec<ForeignKeySpec>) -> TableSpec {
    TableSpec {
        name: name.into(),
        columns,
        indexes: vec![],
        foreign_keys: fks,
        comment: None,
        engine: None,
        charset: None,
    }
}

#[tokio::test]
async fn mssql_table_designer_foreign_key_roundtrip() {
    let driver = driver_for(DbKind::SqlServer).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：SQL Server 不可用 ({e})");
            return;
        }
    };
    let d = conn.dialect();
    let db = "master";

    let _ = conn
        .exec("IF OBJECT_ID('dbo.fk_child','U') IS NOT NULL DROP TABLE dbo.fk_child")
        .await;
    let _ = conn
        .exec("IF OBJECT_ID('dbo.fk_parent','U') IS NOT NULL DROP TABLE dbo.fk_parent")
        .await;

    let parent = spec("fk_parent", vec![col("id", "INT", true)], vec![]);
    for sql in d.create_table(db, &parent) {
        conn.exec(&sql).await.expect("create parent");
    }

    let child = spec(
        "fk_child",
        vec![col("id", "INT", true), col("pid", "INT", false)],
        vec![ForeignKeySpec {
            name: "fk_child_parent".into(),
            column: "pid".into(),
            ref_table: "fk_parent".into(),
            ref_column: "id".into(),
            on_delete: Some("CASCADE".into()),
            on_update: None,
            dropped: false,
        }],
    );
    for sql in d.create_table(db, &child) {
        conn.exec(&sql).await.expect("create child with fk");
    }

    let fks = conn.list_foreign_keys(db).await.expect("list fks");
    let fk = fks
        .iter()
        .find(|f| f.table == "fk_child" && f.name == "fk_child_parent")
        .expect("外键没建出来");
    assert_eq!(fk.ref_table, "fk_parent");
    assert_eq!(fk.ref_column, "id");

    // 约束生效
    let bad = conn
        .exec("INSERT INTO dbo.fk_child (id, pid) VALUES (1, 999)")
        .await;
    assert!(bad.is_err(), "外键约束没生效");

    // 级联删除（IDENTITY 列让数据库自动生成，避免 IDENTITY_INSERT 在连接池下失效）
    conn.exec("INSERT INTO dbo.fk_parent DEFAULT VALUES")
        .await
        .expect("ins p");
    conn.exec("INSERT INTO dbo.fk_child (pid) SELECT MAX(id) FROM dbo.fk_parent")
        .await
        .expect("ins c");
    conn.exec("DELETE FROM dbo.fk_parent").await.expect("del p");
    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM dbo.fk_child", 1)
        .await
        .expect("count");
    assert_eq!(rows[0][0].as_text().as_deref(), Some("0"), "CASCADE 没生效");

    // alter_table：删外键
    let mut no_fk = child.clone();
    no_fk.foreign_keys[0].dropped = true;
    let stmts = d.alter_table(db, "fk_child", &no_fk, &child);
    assert!(!stmts.is_empty(), "应该生成 DROP CONSTRAINT");
    for sql in stmts {
        conn.exec(&sql).await.expect("drop fk");
    }
    let fks2 = conn.list_foreign_keys(db).await.expect("list fks 2");
    assert!(
        !fks2
            .iter()
            .any(|f| f.table == "fk_child" && f.name == "fk_child_parent"),
        "外键没删掉"
    );

    // alter_table：重新加回来
    let stmts = d.alter_table(db, "fk_child", &child, &no_fk);
    assert!(!stmts.is_empty(), "应该生成 ADD CONSTRAINT");
    for sql in stmts {
        conn.exec(&sql).await.expect("re-add fk");
    }
    let fks3 = conn.list_foreign_keys(db).await.expect("list fks 3");
    assert!(
        fks3.iter()
            .any(|f| f.table == "fk_child" && f.name == "fk_child_parent"),
        "外键没加回来"
    );

    let _ = conn
        .exec("IF OBJECT_ID('dbo.fk_child','U') IS NOT NULL DROP TABLE dbo.fk_child")
        .await;
    let _ = conn
        .exec("IF OBJECT_ID('dbo.fk_parent','U') IS NOT NULL DROP TABLE dbo.fk_parent")
        .await;
}
