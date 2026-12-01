//! 库内查找端到端测试（真实 MySQL）。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::search::{SearchOptions, search};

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

fn opts(kw: &str) -> SearchOptions {
    SearchOptions {
        keyword: kw.into(),
        in_names: true,
        in_data: false,
        in_ddl: false,
        limit: 100,
        per_table_limit: 10,
    }
}

#[tokio::test]
async fn search_finds_table_and_column_names() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };
    let d = conn.dialect();

    // 建一张名字独特的表
    let _ = conn.exec("DROP TABLE IF EXISTS zz_search_probe").await;
    conn.exec(
        "CREATE TABLE zz_search_probe (
            id INT PRIMARY KEY,
            zz_marker_col VARCHAR(50)
        )",
    )
    .await
    .expect("create");

    // 搜表名
    let r = search(conn.as_ref(), "damao-test", &opts("zz_search_probe"))
        .await
        .expect("search table");
    assert!(
        r.hits
            .iter()
            .any(|h| h.table == "zz_search_probe" && h.kind == "object"),
        "应命中表名，实际 = {:?}",
        r.hits
    );

    // 搜列名
    let r = search(conn.as_ref(), "damao-test", &opts("zz_marker_col"))
        .await
        .expect("search column");
    assert!(
        r.hits
            .iter()
            .any(|h| h.kind == "column" && h.column.as_deref() == Some("zz_marker_col")),
        "应命中列名，实际 = {:?}",
        r.hits
    );

    let _ = conn.exec("DROP TABLE IF EXISTS zz_search_probe").await;
    let _ = d;
    conn.close().await;
}

#[tokio::test]
async fn search_finds_data_and_escapes_wildcards() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };

    let _ = conn.exec("DROP TABLE IF EXISTS zz_search_data").await;
    conn.exec("CREATE TABLE zz_search_data (id INT PRIMARY KEY, v VARCHAR(100))")
        .await
        .expect("create");
    conn.exec(
        "INSERT INTO zz_search_data VALUES (1,'hello zzneedle world'),(2,'100% done'),(3,'plain')",
    )
    .await
    .expect("insert");

    // 搜数据
    let mut o = opts("zzneedle");
    o.in_names = false;
    o.in_data = true;
    let r = search(conn.as_ref(), "damao-test", &o)
        .await
        .expect("search data");
    assert!(
        r.hits
            .iter()
            .any(|h| h.kind == "data" && h.snippet.contains("zzneedle")),
        "应命中数据，实际 = {:?}",
        r.hits
    );

    // 搜 "100%"：% 必须被转义，否则会匹配所有行
    let mut o2 = opts("100%");
    o2.in_names = false;
    o2.in_data = true;
    let r2 = search(conn.as_ref(), "damao-test", &o2)
        .await
        .expect("search pct");
    let data_hits: Vec<_> = r2.hits.iter().filter(|h| h.kind == "data").collect();
    assert_eq!(
        data_hits.len(),
        1,
        "100% 应只命中 1 行，实际 = {data_hits:?}"
    );
    assert!(data_hits[0].snippet.contains("100%"));

    let _ = conn.exec("DROP TABLE IF EXISTS zz_search_data").await;
    conn.close().await;
}

#[tokio::test]
async fn search_empty_keyword_returns_nothing() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };
    let r = search(conn.as_ref(), "damao-test", &opts("   "))
        .await
        .expect("search");
    assert!(r.hits.is_empty());
    assert!(!r.truncated);
    conn.close().await;
}

#[tokio::test]
async fn search_respects_limit() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：连不上 MySQL（{e}）");
            return;
        }
    };
    // information_schema 里一定有大量含 "a" 的对象名
    let mut o = opts("a");
    o.limit = 5;
    let r = search(conn.as_ref(), "information_schema", &o)
        .await
        .expect("search");
    assert!(r.hits.len() <= 5, "不应超过 limit，实际 {}", r.hits.len());
    if r.hits.len() == 5 {
        assert!(r.truncated, "达到上限时应标记 truncated");
    }
    conn.close().await;
}
