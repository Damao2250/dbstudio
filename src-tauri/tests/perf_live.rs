//! 性能基准（默认 ignore，手动跑：cargo test --test perf_live -- --ignored --nocapture）
//!
//! 需要本地 MySQL 127.0.0.1:3306 root/root，库 `damao-test` 里有 perf_big（100 万行）。

use std::time::Instant;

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

#[tokio::test]
#[ignore]
async fn bench_pagination_1m_rows() {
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
    let table = "perf_big";

    println!("\n=== 100 万行分页（每页 60 行）===");
    for off in [0u64, 1_000, 100_000, 500_000, 999_940] {
        let sql = d.select_page(db, table, 60, off, None, None);
        let t = Instant::now();
        let (_, rows) = conn.query_rows(&sql, 60).await.expect("page");
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        println!("OFFSET {off:>7} -> {ms:>8.1} ms ({} 行)", rows.len());
    }

    println!("\n=== COUNT(*) ===");
    let t = Instant::now();
    let (_, r) = conn
        .query_rows(&d.count_sql(db, table, None), 1)
        .await
        .expect("count");
    println!(
        "全表 COUNT(*) -> {:.1} ms (total={})",
        t.elapsed().as_secs_f64() * 1000.0,
        r[0][0].as_text().unwrap_or_default()
    );

    println!("\n=== 排序（ORDER BY amount DESC）===");
    for off in [0u64, 500_000] {
        let sql = d.select_page(db, table, 60, off, Some("amount DESC"), None);
        let t = Instant::now();
        let (_, rows) = conn.query_rows(&sql, 60).await.expect("sorted");
        println!(
            "OFFSET {off:>7} -> {:>8.1} ms ({} 行)",
            t.elapsed().as_secs_f64() * 1000.0,
            rows.len()
        );
    }

    println!("\n=== 筛选（WHERE qty = 42）===");
    let t = Instant::now();
    let sql = d.select_page(db, table, 60, 0, None, Some("qty = 42"));
    let (_, rows) = conn.query_rows(&sql, 60).await.expect("filtered");
    println!(
        "首页 -> {:>8.1} ms ({} 行)",
        t.elapsed().as_secs_f64() * 1000.0,
        rows.len()
    );
    let t = Instant::now();
    let (_, r) = conn
        .query_rows(&d.count_sql(db, table, Some("qty = 42")), 1)
        .await
        .expect("count filtered");
    println!(
        "COUNT(*) 带筛选 -> {:>8.1} ms (total={})",
        t.elapsed().as_secs_f64() * 1000.0,
        r[0][0].as_text().unwrap_or_default()
    );

    println!("\n=== 首屏完整流程（分页 + COUNT）===");
    let t = Instant::now();
    let _ = conn
        .query_rows(&d.select_page(db, table, 60, 0, None, None), 60)
        .await
        .expect("page");
    let _ = conn
        .query_rows(&d.count_sql(db, table, None), 1)
        .await
        .expect("count");
    println!("首屏 -> {:.1} ms", t.elapsed().as_secs_f64() * 1000.0);

    println!("\n=== 翻页（withTotal=false，复用 total）===");
    let t = Instant::now();
    let _ = conn
        .query_rows(&d.select_page(db, table, 60, 60, None, None), 60)
        .await
        .expect("page2");
    println!(
        "第 2 页（不 COUNT）-> {:.1} ms",
        t.elapsed().as_secs_f64() * 1000.0
    );
}

#[tokio::test]
#[ignore]
async fn bench_object_tree_5000_tables() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：MySQL 不可用 ({e})");
            return;
        }
    };
    let db = "perf_many";

    println!("\n=== 对象树：5000 张表 ===");
    let t = Instant::now();
    let tables = conn.list_tables(db).await.expect("list tables");
    println!(
        "list_tables -> {:.1} ms ({} 张表)",
        t.elapsed().as_secs_f64() * 1000.0,
        tables.len()
    );

    // 第二次（验证是否有缓存）
    let t = Instant::now();
    let _ = conn.list_tables(db).await.expect("list tables 2");
    println!(
        "list_tables 第二次 -> {:.1} ms",
        t.elapsed().as_secs_f64() * 1000.0
    );

    // 单表列信息（展开表时）
    let t = Instant::now();
    let cols = conn.list_columns(db, "t_2500").await.expect("columns");
    println!(
        "list_columns(t_2500) -> {:.1} ms ({} 列)",
        t.elapsed().as_secs_f64() * 1000.0,
        cols.len()
    );
}

#[tokio::test]
#[ignore]
async fn bench_list_tables_breakdown() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    let t0 = Instant::now();
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：MySQL 不可用 ({e})");
            return;
        }
    };
    println!(
        "
=== list_tables 拆解 ==="
    );
    println!("connect -> {:.1} ms", t0.elapsed().as_secs_f64() * 1000.0);

    let queries: [(&str, &str); 5] = [
        (
            "TABLES",
            "SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, TABLE_COMMENT, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'perf_many' ORDER BY TABLE_TYPE, TABLE_NAME",
        ),
        (
            "ROUTINES",
            "SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_COMMENT FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = 'perf_many' ORDER BY ROUTINE_TYPE, ROUTINE_NAME",
        ),
        (
            "TRIGGERS",
            "SELECT TRIGGER_NAME, EVENT_MANIPULATION, EVENT_OBJECT_TABLE FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = 'perf_many' ORDER BY TRIGGER_NAME",
        ),
        (
            "EVENTS",
            "SELECT EVENT_NAME, EVENT_COMMENT FROM information_schema.EVENTS WHERE EVENT_SCHEMA = 'perf_many' ORDER BY EVENT_NAME",
        ),
        (
            "TABLESPACES",
            "SELECT TABLESPACE_NAME FROM information_schema.TABLESPACES ORDER BY TABLESPACE_NAME",
        ),
    ];
    for (name, sql) in queries {
        let t = Instant::now();
        match conn.query_rows(sql, 100_000).await {
            Ok((_, rows)) => println!(
                "{name:<20} -> {:>8.1} ms ({} 行)",
                t.elapsed().as_secs_f64() * 1000.0,
                rows.len()
            ),
            Err(e) => println!("{name:<20} -> 错误 {e}"),
        }
    }

    // 完整 list_tables（含 5 条 SQL + 组装）
    let t = Instant::now();
    let tables = conn.list_tables("perf_many").await.expect("list_tables");
    println!(
        "list_tables 完整 -> {:>8.1} ms ({} 项)",
        t.elapsed().as_secs_f64() * 1000.0,
        tables.len()
    );
    let ts: Vec<_> = tables.iter().filter(|t| t.kind == "tablespace").collect();
    println!("其中表空间 {} 项", ts.len());
}
