//! 针对本机 MySQL 的端到端集成测试（root/root @ 127.0.0.1:3306）。
//! 若连不上则自动跳过，不阻塞 CI。

use dbstudio_lib::debugger::{DebugOptions, Routine, RoutineParam, debug};
use dbstudio_lib::driver::dialect::{ColumnSpec, IndexSpec, TableSpec};
use dbstudio_lib::driver::{CollectSink, ConnConfig, DbKind, driver_for};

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
async fn mysql_end_to_end() {
    let driver = driver_for(DbKind::Mysql).unwrap();

    let version = match driver.test(&cfg()).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：MySQL 不可用 ({e})");
            return;
        }
    };
    assert!(version.contains("8."), "version = {version}");

    let conn = driver.connect(&cfg()).await.expect("connect");

    // 1. 库列表
    let dbs = conn.list_databases().await.unwrap();
    assert!(dbs.iter().any(|d| d == "damao-test"), "dbs = {dbs:?}");

    // 2. 建表（走 Dialect 生成 DDL）
    let d = conn.dialect();
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_dbstudio_it`")
        .await;

    let spec = TableSpec {
        name: "_dbstudio_it".into(),
        columns: vec![
            ColumnSpec {
                name: "id".into(),
                type_name: "INT".into(),
                nullable: false,
                default: None,
                auto_increment: true,
                primary: true,
                comment: Some("主键".into()),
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
                default: Some("0.00".into()),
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
        comment: Some("集成测试表".into()),
        engine: None,
        charset: None,
    };
    for stmt in d.create_table("damao-test", &spec) {
        conn.exec(&stmt).await.expect("create table");
    }

    // 3. 插入
    for i in 1..=5 {
        let sql = d.insert_row(
            "damao-test",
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
            "SELECT id, name, amount FROM `damao-test`.`_dbstudio_it` ORDER BY id",
            100,
        )
        .await
        .unwrap();
    assert_eq!(cols.len(), 3);
    assert_eq!(rows.len(), 5);
    assert_eq!(cols[0].name, "id");

    // 5. 元数据
    let tables = conn.list_tables("damao-test").await.unwrap();
    assert!(tables.iter().any(|t| t.name == "_dbstudio_it"));
    let columns = conn
        .list_columns("damao-test", "_dbstudio_it")
        .await
        .unwrap();
    assert_eq!(columns.len(), 3);
    assert_eq!(columns[0].key, "PRI");
    let idx = conn
        .list_indexes("damao-test", "_dbstudio_it")
        .await
        .unwrap();
    assert!(idx.iter().any(|i| i.name == "idx_name"), "idx = {idx:?}");
    let pk = conn
        .primary_key("damao-test", "_dbstudio_it")
        .await
        .unwrap();
    assert_eq!(pk, vec!["id".to_string()]);

    // 6. DDL
    let ddl = conn.table_ddl("damao-test", "_dbstudio_it").await.unwrap();
    assert!(ddl.contains("CREATE TABLE"), "ddl = {ddl}");

    // 7. 行更新 / 删除（走 Dialect 生成语句）
    let upd = d.update_row(
        "damao-test",
        "_dbstudio_it",
        &[(
            "name".into(),
            dbstudio_lib::driver::CellValue::Text("updated".into()),
        )],
        &[("id".into(), dbstudio_lib::driver::CellValue::Int(1))],
    );
    assert_eq!(conn.exec(&upd).await.unwrap(), 1);

    let del = d.delete_row(
        "damao-test",
        "_dbstudio_it",
        &[("id".into(), dbstudio_lib::driver::CellValue::Int(5))],
    );
    assert_eq!(conn.exec(&del).await.unwrap(), 1);

    // 8. 流式执行（PageSink）
    let mut sink = CollectSink {
        max_rows: 100,
        ..Default::default()
    };
    let summary = conn
        .execute(
            "q1",
            "SELECT * FROM `damao-test`.`_dbstudio_it`",
            None,
            2,
            100,
            &mut sink,
        )
        .await
        .unwrap();
    assert_eq!(summary.rows, 4);
    assert_eq!(sink.rows.len(), 4);

    // 9. 脚本切分 + 多语句
    let mut sink2 = CollectSink {
        max_rows: 100,
        ..Default::default()
    };
    conn.execute("q2", "SELECT 1; SELECT 2;", None, 10, 100, &mut sink2)
        .await
        .unwrap();
    assert_eq!(sink2.rows.len(), 2);

    // 10. 清理
    conn.exec("DROP TABLE `damao-test`.`_dbstudio_it`")
        .await
        .unwrap();
    conn.close().await;
}

#[tokio::test]
async fn mysql_cancel_long_query() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if let Err(e) = driver.test(&cfg()).await {
        eprintln!("跳过：MySQL 不可用 ({e})");
        return;
    }
    let conn = driver.connect(&cfg()).await.expect("connect");
    let runner = conn.clone();
    let task = tokio::spawn(async move {
        let mut sink = CollectSink {
            max_rows: 100,
            ..Default::default()
        };
        runner
            .execute("cancel-test", "SELECT SLEEP(30)", None, 10, 100, &mut sink)
            .await
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    conn.cancel("cancel-test").await.expect("cancel");
    let res = tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .expect("cancel 后查询没有结束")
        .expect("join");
    let summary = res.expect("cancel 后查询应结束");
    assert!(
        summary.elapsed_ms < 5_000,
        "cancel 没有及时生效: {summary:?}"
    );
}

#[tokio::test]
async fn mysql_debug_inout_and_out_params() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            if std::env::var("DBSTUDIO_REQUIRE_LIVE").as_deref() == Ok("1") {
                panic!("MySQL 不可用：{e}");
            }
            eprintln!("跳过：MySQL 不可用 ({e})");
            return;
        }
    };

    let _ = conn
        .exec("DROP PROCEDURE IF EXISTS `damao-test`.`_dbstudio_inout`")
        .await;
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_dbstudio_inout_t`")
        .await;
    conn.exec("CREATE TABLE `damao-test`.`_dbstudio_inout_t` (b INT, c INT)")
        .await
        .expect("create table");
    conn.exec(
        "CREATE PROCEDURE `damao-test`.`_dbstudio_inout`(IN a INT, INOUT b INT, OUT c INT)          BEGIN            SET b = b + a;            SET c = b * 2;            INSERT INTO `damao-test`.`_dbstudio_inout_t` VALUES (b, c);          END",
    )
    .await
    .expect("create procedure");

    let routine = Routine {
        name: "_dbstudio_inout".into(),
        schema: "damao-test".into(),
        kind: "procedure".into(),
        params: vec![
            RoutineParam {
                name: "a".into(),
                type_name: "int".into(),
                mode: "IN".into(),
                ordinal: 1,
            },
            RoutineParam {
                name: "b".into(),
                type_name: "int".into(),
                mode: "INOUT".into(),
                ordinal: 2,
            },
            RoutineParam {
                name: "c".into(),
                type_name: "int".into(),
                mode: "OUT".into(),
                ordinal: 3,
            },
        ],
        returns: String::new(),
        body: String::new(),
        comment: String::new(),
    };
    let opts = DebugOptions {
        args: vec!["5".into(), "10".into(), "0".into()],
        execute: true,
        rollback: false,
        step_body: false,
    };
    let res = debug(conn.as_ref(), "damao-test", &routine, &opts)
        .await
        .expect("debug");
    assert!(res.error.is_empty(), "debug error = {}", res.error);
    assert!(res.in_transaction, "应该开启事务");

    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM `damao-test`.`_dbstudio_inout_t`", 1)
        .await
        .expect("count");
    assert_eq!(
        rows[0][0].as_text().as_deref(),
        Some("1"),
        "INOUT / OUT 过程没有真正执行"
    );

    let _ = conn
        .exec("DROP PROCEDURE IF EXISTS `damao-test`.`_dbstudio_inout`")
        .await;
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_dbstudio_inout_t`")
        .await;
}

/// 表设计器的外键 DDL：生成 → 在真实 MySQL 执行 → 回读验证。
#[tokio::test]
async fn mysql_table_designer_foreign_key_roundtrip() {
    use dbstudio_lib::driver::dialect::ForeignKeySpec;

    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：MySQL 不可用 ({e})");
            return;
        }
    };
    let d = conn.dialect();
    let db = "damao-test";

    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_fk_child`")
        .await;
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_fk_parent`")
        .await;

    let parent = TableSpec {
        name: "_fk_parent".into(),
        columns: vec![ColumnSpec {
            name: "id".into(),
            type_name: "INT".into(),
            nullable: false,
            default: None,
            auto_increment: true,
            primary: true,
            comment: None,
            original_name: None,
            dropped: false,
        }],
        indexes: vec![],
        foreign_keys: vec![],
        comment: None,
        engine: None,
        charset: None,
    };
    for sql in d.create_table(db, &parent) {
        conn.exec(&sql).await.expect("create parent");
    }

    // 建子表时带外键（create_table 路径）
    let child = TableSpec {
        name: "_fk_child".into(),
        columns: vec![
            ColumnSpec {
                name: "id".into(),
                type_name: "INT".into(),
                nullable: false,
                default: None,
                auto_increment: true,
                primary: true,
                comment: None,
                original_name: None,
                dropped: false,
            },
            ColumnSpec {
                name: "pid".into(),
                type_name: "INT".into(),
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
        foreign_keys: vec![ForeignKeySpec {
            name: "fk_child_parent".into(),
            column: "pid".into(),
            ref_table: "_fk_parent".into(),
            ref_column: "id".into(),
            on_delete: Some("CASCADE".into()),
            on_update: None,
            dropped: false,
        }],
        comment: None,
        engine: None,
        charset: None,
    };
    for sql in d.create_table(db, &child) {
        conn.exec(&sql).await.expect("create child with fk");
    }

    // 回读：外键确实存在
    let fks = conn.list_foreign_keys(db).await.expect("list fks");
    let fk = fks
        .iter()
        .find(|f| f.table == "_fk_child" && f.name == "fk_child_parent")
        .expect("外键没建出来");
    assert_eq!(fk.ref_table, "_fk_parent");
    assert_eq!(fk.ref_column, "id");

    // alter_table 路径：删掉外键
    let mut child_no_fk = child.clone();
    child_no_fk.foreign_keys[0].dropped = true;
    let stmts = d.alter_table(db, "_fk_child", &child_no_fk, &child);
    assert!(!stmts.is_empty(), "应该生成 DROP FOREIGN KEY");
    for sql in stmts {
        conn.exec(&sql).await.expect("drop fk");
    }
    let fks2 = conn.list_foreign_keys(db).await.expect("list fks 2");
    assert!(
        !fks2
            .iter()
            .any(|f| f.table == "_fk_child" && f.name == "fk_child_parent"),
        "外键没删掉"
    );

    // alter_table 路径：重新加回来（验证 ADD CONSTRAINT）
    let stmts = d.alter_table(db, "_fk_child", &child, &child_no_fk);
    assert!(!stmts.is_empty(), "应该生成 ADD CONSTRAINT");
    for sql in stmts {
        conn.exec(&sql).await.expect("re-add fk");
    }
    let fks3 = conn.list_foreign_keys(db).await.expect("list fks 3");
    assert!(
        fks3.iter()
            .any(|f| f.table == "_fk_child" && f.name == "fk_child_parent"),
        "外键没加回来"
    );

    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_fk_child`")
        .await;
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_fk_parent`")
        .await;
}
