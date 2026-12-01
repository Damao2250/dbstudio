//! 运行 SQL 文件端到端测试（真实 MySQL）。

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
        connect_timeout_secs: Some(5),
        file: None,
        ssh: None,
        proxy: None,

        legacy_syntax: false,
    }
}

/// 模拟 run_sql_file 的核心逻辑（切分 + 逐条执行 + 错误处理）
async fn run(
    conn: &std::sync::Arc<dyn dbstudio_lib::driver::Connection>,
    script: &str,
    continue_on_error: bool,
) -> (usize, usize) {
    let stmts: Vec<String> = conn
        .dialect()
        .split_statements(script)
        .into_iter()
        .filter(|s| dbstudio_lib::driver::sql_split::has_sql(s))
        .collect();
    let mut ok = 0;
    let mut fail = 0;
    for s in stmts {
        match conn.exec(&s).await {
            Ok(_) => ok += 1,
            Err(_) => {
                fail += 1;
                if !continue_on_error {
                    break;
                }
            }
        }
    }
    (ok, fail)
}

#[tokio::test]
async fn runfile_all_success() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };
    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile").await;
    let script = "
        -- 建表
        CREATE TABLE zz_runfile (id INT PRIMARY KEY, v VARCHAR(20));
        INSERT INTO zz_runfile VALUES (1, 'a');
        INSERT INTO zz_runfile VALUES (2, 'b');
        UPDATE zz_runfile SET v = 'c' WHERE id = 1;
    ";
    let (ok, fail) = run(&conn, script, false).await;
    assert_eq!((ok, fail), (4, 0), "4 条都应成功");

    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM zz_runfile", 10)
        .await
        .unwrap();
    assert_eq!(format!("{:?}", rows[0][0]), "Int(2)");

    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile").await;
    conn.close().await;
}

#[tokio::test]
async fn runfile_stops_on_error() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };
    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile2").await;
    let script = "
        CREATE TABLE zz_runfile2 (id INT PRIMARY KEY);
        THIS IS NOT SQL;
        INSERT INTO zz_runfile2 VALUES (1);
    ";
    let (ok, fail) = run(&conn, script, false).await;
    assert_eq!(ok, 1, "第一条应成功");
    assert_eq!(fail, 1, "第二条应失败");
    // 不继续 -> 第三条没执行
    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM zz_runfile2", 10)
        .await
        .unwrap();
    assert_eq!(format!("{:?}", rows[0][0]), "Int(0)", "第三条不该执行");

    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile2").await;
    conn.close().await;
}

#[tokio::test]
async fn runfile_continues_on_error() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };
    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile3").await;
    let script = "
        CREATE TABLE zz_runfile3 (id INT PRIMARY KEY);
        THIS IS NOT SQL;
        INSERT INTO zz_runfile3 VALUES (1);
    ";
    let (ok, fail) = run(&conn, script, true).await;
    assert_eq!(ok, 2, "第一、三条应成功");
    assert_eq!(fail, 1, "第二条应失败");
    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM zz_runfile3", 10)
        .await
        .unwrap();
    assert_eq!(format!("{:?}", rows[0][0]), "Int(1)", "第三条应执行");

    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile3").await;
    conn.close().await;
}

#[tokio::test]
async fn runfile_handles_semicolon_in_string() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };
    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile4").await;
    // 字符串里的分号不能被当成语句分隔
    let script = "
        CREATE TABLE zz_runfile4 (id INT PRIMARY KEY, v VARCHAR(50));
        INSERT INTO zz_runfile4 VALUES (1, 'a;b;c');
    ";
    let (ok, fail) = run(&conn, script, false).await;
    assert_eq!((ok, fail), (2, 0), "字符串里的分号不该切分语句");

    let (_, rows) = conn
        .query_rows("SELECT v FROM zz_runfile4", 10)
        .await
        .unwrap();
    assert_eq!(format!("{:?}", rows[0][0]), "Text(\"a;b;c\")");

    let _ = conn.exec("DROP TABLE IF EXISTS zz_runfile4").await;
    conn.close().await;
}
