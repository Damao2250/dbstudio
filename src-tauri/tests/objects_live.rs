//! 非表对象（函数 / 存储过程 / 触发器）的定义读取与删除。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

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
async fn mysql_object_ddl_and_drop() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();

    let _ = conn
        .exec("DROP FUNCTION IF EXISTS `damao-test`.`_obj_fn`")
        .await;
    let _ = conn
        .exec("DROP PROCEDURE IF EXISTS `damao-test`.`_obj_sp`")
        .await;
    let _ = conn
        .exec("DROP TRIGGER IF EXISTS `damao-test`.`_obj_trg`")
        .await;
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_obj_t`")
        .await;

    conn.exec("CREATE TABLE `damao-test`.`_obj_t` (`id` INT PRIMARY KEY, `v` INT)")
        .await
        .unwrap();
    conn.exec(
        "CREATE FUNCTION `damao-test`.`_obj_fn`(x INT) RETURNS INT DETERMINISTIC RETURN x + 1",
    )
    .await
    .unwrap();
    conn.exec("CREATE PROCEDURE `damao-test`.`_obj_sp`() BEGIN SELECT 1; END")
        .await
        .unwrap();
    conn.exec(
        "CREATE TRIGGER `damao-test`.`_obj_trg` BEFORE INSERT ON `damao-test`.`_obj_t` \
         FOR EACH ROW SET NEW.v = COALESCE(NEW.v, 0)",
    )
    .await
    .unwrap();

    // 对象树应能列出这些类型
    let objs = conn.list_tables("damao-test").await.unwrap();
    let kinds: Vec<(&str, &str)> = objs
        .iter()
        .filter(|o| o.name.starts_with("_obj_"))
        .map(|o| (o.kind.as_str(), o.name.as_str()))
        .collect();
    assert!(kinds.contains(&("table", "_obj_t")), "{kinds:?}");
    assert!(kinds.contains(&("function", "_obj_fn")), "{kinds:?}");
    assert!(kinds.contains(&("procedure", "_obj_sp")), "{kinds:?}");
    assert!(kinds.contains(&("trigger", "_obj_trg")), "{kinds:?}");

    // 定义读取：必须拿到真正的 DDL，而不是 sql_mode 之类的旁列
    let ddl = conn
        .object_ddl("damao-test", "_obj_fn", "function")
        .await
        .expect("function ddl");
    assert!(ddl.contains("FUNCTION"), "{ddl}");
    assert!(ddl.contains("_obj_fn"), "{ddl}");
    assert!(
        !ddl.contains("ONLY_FULL_GROUP_BY"),
        "不应取到 sql_mode 列：{ddl}"
    );

    let ddl = conn
        .object_ddl("damao-test", "_obj_sp", "procedure")
        .await
        .expect("procedure ddl");
    assert!(ddl.contains("PROCEDURE"), "{ddl}");

    let ddl = conn
        .object_ddl("damao-test", "_obj_trg", "trigger")
        .await
        .expect("trigger ddl");
    assert!(ddl.contains("TRIGGER"), "{ddl}");
    assert!(ddl.contains("_obj_trg"), "{ddl}");

    // 删除
    conn.drop_object("damao-test", "_obj_trg", "trigger")
        .await
        .expect("drop trigger");
    conn.drop_object("damao-test", "_obj_fn", "function")
        .await
        .expect("drop function");
    conn.drop_object("damao-test", "_obj_sp", "procedure")
        .await
        .expect("drop procedure");
    conn.drop_object("damao-test", "_obj_t", "table")
        .await
        .expect("drop table");

    let objs = conn.list_tables("damao-test").await.unwrap();
    assert!(
        !objs.iter().any(|o| o.name.starts_with("_obj_")),
        "对象应已全部删除"
    );

    conn.close().await;
}

#[tokio::test]
async fn sqlite_trigger_and_index_listed() {
    let path = std::env::temp_dir().join("dbstudio_obj.db");
    let _ = std::fs::remove_file(&path);
    let cfg = ConnConfig {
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
        file: Some(path.to_string_lossy().to_string()),
        ssh: None,
        proxy: None,
        legacy_syntax: false,
    };

    let driver = driver_for(DbKind::Sqlite).unwrap();
    let conn = driver.connect(&cfg).await.unwrap();

    conn.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)")
        .await
        .unwrap();
    conn.exec("CREATE INDEX idx_v ON t(v)").await.unwrap();
    conn.exec(
        "CREATE TRIGGER trg_t AFTER INSERT ON t BEGIN UPDATE t SET v = 'x' WHERE id = NEW.id; END",
    )
    .await
    .unwrap();

    let objs = conn.list_tables("main").await.unwrap();
    let kinds: Vec<(&str, &str)> = objs
        .iter()
        .map(|o| (o.kind.as_str(), o.name.as_str()))
        .collect();
    assert!(kinds.contains(&("table", "t")), "{kinds:?}");
    assert!(kinds.contains(&("index", "idx_v")), "{kinds:?}");
    assert!(kinds.contains(&("trigger", "trg_t")), "{kinds:?}");

    let ddl = conn
        .object_ddl("main", "trg_t", "trigger")
        .await
        .expect("trigger ddl");
    assert!(ddl.contains("CREATE TRIGGER"), "{ddl}");

    conn.close().await;
    let _ = std::fs::remove_file(&path);
}
