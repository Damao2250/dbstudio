//! PostgreSQL pldbgapi 服务端调试测试。
//!
//! 真正的 pldbgapi 调试需要数据库安装 pldebugger 扩展，并且
//! `shared_preload_libraries` 包含 `plugin_debugger`。
//! 本地没有环境时跳过；设置 `DBSTUDIO_REQUIRE_LIVE=1` 后连不上直接失败。

use std::time::Duration;

use dbstudio_lib::debugger::{Routine, RoutineParam, pg_debug_start, pg_debug_step, pg_debug_stop};
use dbstudio_lib::driver::{CollectSink, ConnConfig, DbKind, driver_for};

fn require_live() -> bool {
    std::env::var("DBSTUDIO_REQUIRE_LIVE")
        .map(|v| v == "1")
        .unwrap_or(false)
}

fn pg_cfg() -> ConnConfig {
    ConnConfig {
        kind: DbKind::Postgres,
        host: std::env::var("DBSTUDIO_PG_HOST").unwrap_or_else(|_| "127.0.0.1".into()),
        port: std::env::var("DBSTUDIO_PG_PORT")
            .ok()
            .and_then(|p| p.parse().ok())
            .unwrap_or(55432),
        username: std::env::var("DBSTUDIO_PG_USER").unwrap_or_else(|_| "dbstudio".into()),
        password: std::env::var("DBSTUDIO_PG_PASSWORD").unwrap_or_else(|_| "dbstudio".into()),
        database: Some(std::env::var("DBSTUDIO_PG_DB").unwrap_or_else(|_| "dbstudio".into())),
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

fn sqlite_cfg(path: &str) -> ConnConfig {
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
async fn pg_server_debug_rejects_non_postgres() {
    let path = std::env::temp_dir().join("dbstudio_pgdebug_guard.db");
    let _ = std::fs::remove_file(&path);
    let driver = driver_for(DbKind::Sqlite).unwrap();
    let conn = driver
        .connect(&sqlite_cfg(&path.to_string_lossy()))
        .await
        .expect("connect sqlite");

    let routine = Routine {
        name: "demo".into(),
        schema: "main".into(),
        kind: "function".into(),
        params: Vec::new(),
        returns: String::new(),
        body: String::new(),
        comment: String::new(),
    };
    let (session, res) = pg_debug_start(conn.as_ref(), "main", &routine, &[], "test-debug")
        .await
        .expect("pg_debug_start");
    assert!(session.is_none());
    assert!(!res.available);
    assert!(res.error.contains("PostgreSQL"), "error = {}", res.error);
    assert!(res.frames.is_empty());
    assert!(res.variables.is_empty());
    assert!(res.finished);
    assert_eq!(res.debug_id, "test-debug");
}

#[tokio::test]
async fn pg_pldbgapi_real_breakpoint_and_rollback() {
    let driver = match driver_for(DbKind::Postgres) {
        Ok(d) => d,
        Err(e) => {
            if require_live() {
                panic!("PostgreSQL 驱动不可用：{e}");
            }
            eprintln!("跳过：PostgreSQL 驱动不可用 ({e})");
            return;
        }
    };
    let cfg = pg_cfg();
    let conn = match driver.connect(&cfg).await {
        Ok(c) => c,
        Err(e) => {
            if require_live() {
                panic!("PostgreSQL 不可用：{e}");
            }
            eprintln!("跳过：PostgreSQL 不可用 ({e})");
            return;
        }
    };

    let (_, ext) = conn
        .query_rows(
            "SELECT 1 FROM pg_extension WHERE extname = 'pldbgapi' LIMIT 1",
            1,
        )
        .await
        .unwrap_or_default();
    if ext.is_empty() {
        if require_live() {
            panic!("PostgreSQL 没有安装 pldbgapi 扩展");
        }
        eprintln!("跳过：PostgreSQL 没有安装 pldbgapi 扩展");
        return;
    }

    let _ = conn.exec("DROP TABLE IF EXISTS dbstudio_dbg_t").await;
    let _ = conn
        .exec("DROP FUNCTION IF EXISTS dbstudio_dbg_test(integer)")
        .await;
    conn.exec("CREATE TABLE dbstudio_dbg_t (v integer)")
        .await
        .expect("create table");
    conn.exec(
        "CREATE OR REPLACE FUNCTION dbstudio_dbg_test(n integer) RETURNS integer AS $$ \
         BEGIN \
           INSERT INTO dbstudio_dbg_t VALUES (n); \
           RETURN n; \
         END; \
         $$ LANGUAGE plpgsql",
    )
    .await
    .expect("create function");

    let routine = Routine {
        name: "dbstudio_dbg_test".into(),
        schema: "public".into(),
        kind: "function".into(),
        params: vec![RoutineParam {
            name: "n".into(),
            type_name: "integer".into(),
            mode: "IN".into(),
            ordinal: 1,
        }],
        returns: "integer".into(),
        body: String::new(),
        comment: String::new(),
    };
    let db = cfg.database.clone().unwrap_or_else(|| "dbstudio".into());
    let (session, state) = pg_debug_start(conn.as_ref(), &db, &routine, &["7".into()], "it-pgdbg")
        .await
        .expect("pg_debug_start");
    if !state.available {
        if require_live() {
            panic!("pldbgapi 不可用：{}", state.error);
        }
        eprintln!("跳过：pldbgapi 不可用 ({})", state.error);
        let _ = conn.exec("DROP TABLE IF EXISTS dbstudio_dbg_t").await;
        let _ = conn
            .exec("DROP FUNCTION IF EXISTS dbstudio_dbg_test(integer)")
            .await;
        return;
    }
    assert!(!state.frames.is_empty(), "调用栈为空");
    assert!(!state.variables.is_empty(), "变量为空");
    assert!(state.source.contains("INSERT INTO dbstudio_dbg_t"));

    let session = session.expect("调试会话");
    let after = pg_debug_step(&session, "continue").await.expect("continue");
    assert!(after.finished, "continue 没有结束：{:?}", after.frames);
    pg_debug_stop(&session).await;

    // 目标连接在事务里执行，结束后必须回滚。
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, rows) = conn
        .query_rows("SELECT COUNT(*) FROM dbstudio_dbg_t", 1)
        .await
        .expect("count");
    assert_eq!(
        rows[0][0].as_text().as_deref(),
        Some("0"),
        "调试目标写入没有被回滚"
    );

    let _ = conn.exec("DROP TABLE IF EXISTS dbstudio_dbg_t").await;
    let _ = conn
        .exec("DROP FUNCTION IF EXISTS dbstudio_dbg_test(integer)")
        .await;
}

#[tokio::test]
async fn pg_cancel_long_query() {
    use std::time::Instant;

    let driver = driver_for(DbKind::Postgres).unwrap();
    let conn = match driver.connect(&pg_cfg()).await {
        Ok(c) => c,
        Err(e) => {
            if require_live() {
                panic!("PostgreSQL 不可用：{e}");
            }
            eprintln!("跳过：PostgreSQL 不可用 ({e})");
            return;
        }
    };

    let qid = format!("pg-cancel-{}", std::process::id());
    let c = conn.clone();
    let q = qid.clone();
    let task = tokio::spawn(async move {
        let mut sink = CollectSink {
            max_rows: 10,
            ..Default::default()
        };
        c.execute(&q, "SELECT pg_sleep(30)", None, 10, 10, &mut sink)
            .await
    });

    tokio::time::sleep(Duration::from_millis(500)).await;
    let started = Instant::now();
    conn.cancel(&qid).await.expect("cancel");
    let done = tokio::time::timeout(Duration::from_secs(6), task).await;
    assert!(done.is_ok(), "cancel 后查询仍在运行");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "cancel 耗时过长：{:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn pg_streams_large_result() {
    let driver = driver_for(DbKind::Postgres).unwrap();
    let conn = match driver.connect(&pg_cfg()).await {
        Ok(c) => c,
        Err(e) => {
            if require_live() {
                panic!("PostgreSQL 不可用：{e}");
            }
            eprintln!("跳过：PostgreSQL 不可用 ({e})");
            return;
        }
    };

    let mut sink = CollectSink {
        max_rows: 100_000,
        ..Default::default()
    };
    let summary = conn
        .execute(
            "pg-stream",
            "SELECT generate_series(1, 100000) AS n",
            None,
            1000,
            100_000,
            &mut sink,
        )
        .await
        .expect("stream");
    assert_eq!(summary.rows, 100_000);
    assert_eq!(sink.rows.len(), 100_000);
    assert!(!summary.truncated);
}
