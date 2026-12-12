//! MongoDB 端到端集成测试。
//!
//! 默认连接 `127.0.0.1:27017`，可用 `DBSTUDIO_MONGO_HOST` / `PORT` / `USER` / `PASSWORD` / `DB` 覆盖。
//! 连不上就跳过，不阻塞 CI。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

fn cfg() -> ConnConfig {
    let host = std::env::var("DBSTUDIO_MONGO_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("DBSTUDIO_MONGO_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(27017);
    let username = std::env::var("DBSTUDIO_MONGO_USER").unwrap_or_default();
    let password = std::env::var("DBSTUDIO_MONGO_PASSWORD").unwrap_or_default();
    let database = std::env::var("DBSTUDIO_MONGO_DB").unwrap_or_else(|_| "admin".into());
    ConnConfig {
        kind: DbKind::Mongo,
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
        connect_timeout_secs: Some(2),
        file: None,
        ssh: None,
        proxy: None,

        legacy_syntax: false,
    }
}

#[tokio::test]
async fn mongodb_end_to_end() {
    let driver = match driver_for(DbKind::Mongo) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：MongoDB 驱动不可用 ({e})");
            return;
        }
    };
    let version = match driver.test(&cfg()).await {
        Ok(v) => v,
        Err(e) => {
            eprintln!("跳过：MongoDB 不可用 ({e})");
            return;
        }
    };
    assert!(version.starts_with("MongoDB"), "version = {version}");

    let conn = driver.connect(&cfg()).await.expect("connect");
    let coll = "_dbstudio_it";

    // 1. 清理 + 写入
    let _ = conn.exec(&format!("db.{coll}.deleteOne({{}})")).await;
    conn.exec(&format!(
        "db.{coll}.insertOne({{ \"name\": \"damao\", \"score\": 42, \"tags\": [\"a\", \"b\"] }})"
    ))
    .await
    .unwrap();
    conn.exec(&format!(
        "db.{coll}.insertOne({{ \"name\": \"dbstudio\", \"score\": 7 }})"
    ))
    .await
    .unwrap();

    // 2. 查询
    let (cols, rows) = conn
        .query_rows(&format!("db.{coll}.find({{}})"), 100)
        .await
        .unwrap();
    assert!(cols.iter().any(|c| c.name == "name"));
    assert_eq!(rows.len(), 2);

    let (_, rows) = conn
        .query_rows(&format!("SELECT * FROM `{coll}`"), 100)
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);

    let (_, count) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{coll}`"), 1)
        .await
        .unwrap();
    assert_eq!(count[0][0].as_text().as_deref(), Some("2"));

    // 3. 聚合
    let (_, rows) = conn
        .query_rows(
            &format!("db.{coll}.aggregate([{{ \"$match\": {{ \"score\": {{ \"$gt\": 10 }} }} }}])"),
            100,
        )
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);

    // 3.1 查询构建器生成的原生命令
    let (_, rows) = conn
        .query_rows(
            &format!(
                "{{ \"find\": \"{coll}\", \"filter\": {{ \"score\": {{ \"$gt\": 10 }} }}, \"limit\": 10 }}"
            ),
            100,
        )
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);

    let (_, rows) = conn
        .query_rows(
            &format!(
                "{{ \"aggregate\": \"{coll}\", \"pipeline\": [{{ \"$match\": {{ \"score\": {{ \"$gt\": 10 }} }} }}], \"cursor\": {{ \"batchSize\": 1000 }} }}"
            ),
            100,
        )
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);

    let (_, count) = conn
        .query_rows(
            &format!("{{ \"count\": \"{coll}\", \"query\": {{ \"score\": {{ \"$gt\": 10 }} }} }}"),
            1,
        )
        .await
        .unwrap();
    assert_eq!(count[0][0].as_text().as_deref(), Some("1"));

    // 4. 元数据
    let dbs = conn.list_databases().await.unwrap();
    assert!(!dbs.is_empty());
    let tables = conn.list_tables("").await.unwrap();
    assert!(tables.iter().any(|t| t.name == coll));
    let columns = conn.list_columns("", coll).await.unwrap();
    assert!(columns.iter().any(|c| c.name == "name"));
    let indexes = conn.list_indexes("", coll).await.unwrap();
    assert!(indexes.iter().any(|i| i.name == "_id_"));
    let ddl = conn.table_ddl("", coll).await.unwrap();
    assert!(ddl.contains("createCollection"));

    // 5. 更新 / 删除
    let affected = conn
        .exec(&format!(
            "db.{coll}.updateOne({{ \"name\": \"damao\" }}, {{ \"$set\": {{ \"score\": 43 }} }})"
        ))
        .await
        .unwrap();
    assert_eq!(affected, 1);
    let affected = conn
        .exec(&format!(
            "db.{coll}.deleteOne({{ \"name\": \"dbstudio\" }})"
        ))
        .await
        .unwrap();
    assert_eq!(affected, 1);

    // 6. 清理
    conn.drop_object("", coll, "table").await.unwrap();
    conn.close().await;
}

#[tokio::test]
async fn mongodb_cancel_long_query() {
    use std::time::{Duration, Instant};

    use dbstudio_lib::driver::CollectSink;

    let driver = match driver_for(DbKind::Mongo) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("跳过：MongoDB 驱动不可用 ({e})");
            return;
        }
    };
    let conn = match driver.connect(&cfg()).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("跳过：MongoDB 不可用 ({e})");
            return;
        }
    };

    let coll = "_dbstudio_it_cancel";
    let _ = conn.exec(&format!("db.{coll}.deleteOne({{}})")).await;
    conn.exec(&format!("db.{coll}.insertOne({{ \"x\": 1 }})"))
        .await
        .expect("seed");

    let qid = format!("dbstudio-cancel-{}", std::process::id());
    let sql = format!(
        r#"db.{coll}.find({{ "$where": "function() {{ var t = Date.now(); while (Date.now() - t < 10000) {{}} return true; }}" }})"#
    );
    let c = conn.clone();
    let q = qid.clone();
    let task = tokio::spawn(async move {
        let mut sink = CollectSink {
            max_rows: 100,
            ..Default::default()
        };
        c.execute(&q, &sql, None, 100, 100, &mut sink).await
    });

    tokio::time::sleep(Duration::from_millis(800)).await;
    let started = Instant::now();
    if let Err(e) = conn.cancel(&qid).await {
        eprintln!("跳过：MongoDB currentOp / killOp 不可用 ({e})");
        task.abort();
        return;
    }
    let done = tokio::time::timeout(Duration::from_secs(6), task).await;
    assert!(done.is_ok(), "cancel 后查询仍在运行");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "cancel 耗时过长：{:?}",
        started.elapsed()
    );
}
