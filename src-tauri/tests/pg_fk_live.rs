//! PostgreSQL 外键端到端测试（docker-compose.test.yml 里的 postgres 服务）。
//! 连不上时自动跳过。

use dbstudio_lib::driver::dialect::{ColumnSpec, ForeignKeySpec, TableSpec};
use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    ConnConfig {
        kind: DbKind::Postgres,
        host: "127.0.0.1".into(),
        port: 55432,
        username: "dbstudio".into(),
        password: "dbstudio".into(),
        database: Some("dbstudio".into()),
        ssl: false,
        ssl_mode: String::new(),
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: Some(5),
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
async fn pg_table_designer_foreign_key_roundtrip() {
    let driver = driver_for(DbKind::Postgres).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：PostgreSQL 不可用 ({e})");
            return;
        }
    };
    let d = conn.dialect();
    let db = "public";

    let _ = conn.exec("DROP TABLE IF EXISTS child CASCADE").await;
    let _ = conn.exec("DROP TABLE IF EXISTS parent CASCADE").await;

    let parent = spec("parent", vec![col("id", "INT", true)], vec![]);
    for sql in d.create_table(db, &parent) {
        conn.exec(&sql).await.expect("create parent");
    }

    // 建子表时带外键
    let child = spec(
        "child",
        vec![col("id", "INT", true), col("pid", "INT", false)],
        vec![ForeignKeySpec {
            name: "fk_child_parent".into(),
            column: "pid".into(),
            ref_table: "parent".into(),
            ref_column: "id".into(),
            on_delete: Some("CASCADE".into()),
            on_update: None,
            dropped: false,
        }],
    );
    for sql in d.create_table(db, &child) {
        conn.exec(&sql).await.expect("create child with fk");
    }

    // 回读
    let fks = conn.list_foreign_keys(db).await.expect("list fks");
    let fk = fks
        .iter()
        .find(|f| f.table == "child" && f.name == "fk_child_parent")
        .expect("外键没建出来");
    assert_eq!(fk.ref_table, "parent");
    assert_eq!(fk.ref_column, "id");

    // 约束生效：孤儿行插入失败
    let bad = conn
        .exec("INSERT INTO child (id, pid) VALUES (1, 999)")
        .await;
    assert!(bad.is_err(), "外键约束没生效");

    // 合法插入 + 级联删除
    conn.exec("INSERT INTO parent (id) VALUES (1)")
        .await
        .expect("insert parent");
    conn.exec("INSERT INTO child (id, pid) VALUES (1, 1)")
        .await
        .expect("insert child");
    conn.exec("DELETE FROM parent WHERE id = 1")
        .await
        .expect("delete parent");
    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM child", 1)
        .await
        .expect("count");
    assert_eq!(
        rows[0][0].as_text().as_deref(),
        Some("0"),
        "ON DELETE CASCADE 没生效"
    );

    // alter_table：删外键
    let mut child_no_fk = child.clone();
    child_no_fk.foreign_keys[0].dropped = true;
    let stmts = d.alter_table(db, "child", &child_no_fk, &child);
    assert!(!stmts.is_empty(), "应该生成 DROP CONSTRAINT");
    for sql in stmts {
        conn.exec(&sql).await.expect("drop fk");
    }
    let fks2 = conn.list_foreign_keys(db).await.expect("list fks 2");
    assert!(
        !fks2
            .iter()
            .any(|f| f.table == "child" && f.name == "fk_child_parent"),
        "外键没删掉"
    );

    // alter_table：重新加回来
    let stmts = d.alter_table(db, "child", &child, &child_no_fk);
    assert!(!stmts.is_empty(), "应该生成 ADD CONSTRAINT");
    for sql in stmts {
        conn.exec(&sql).await.expect("re-add fk");
    }
    let fks3 = conn.list_foreign_keys(db).await.expect("list fks 3");
    assert!(
        fks3.iter()
            .any(|f| f.table == "child" && f.name == "fk_child_parent"),
        "外键没加回来"
    );

    let _ = conn.exec("DROP TABLE IF EXISTS child CASCADE").await;
    let _ = conn.exec("DROP TABLE IF EXISTS parent CASCADE").await;
}
