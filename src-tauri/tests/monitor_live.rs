//! 服务器监控：进程列表 / 状态 / 变量 / 终止会话。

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
async fn mysql_processes_status_variables() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();

    // 进程列表至少包含自己
    let procs = conn.server_processes().await.expect("processes");
    assert!(!procs.is_empty(), "应至少看到自己的连接");
    assert!(procs.iter().all(|p| !p.id.is_empty()), "每行都应有 ID");
    assert!(
        procs.iter().any(|p| p.user == "root"),
        "应能看到 root 的会话"
    );

    // 状态
    let status = conn.server_status().await.expect("status");
    assert!(status.len() > 10, "状态项应有几十个，实际 {}", status.len());
    assert!(
        status.iter().any(|(k, _)| k.eq_ignore_ascii_case("Uptime")),
        "应包含 Uptime"
    );

    // 变量
    let vars = conn.server_variables().await.expect("variables");
    assert!(vars.len() > 50, "变量应有几百个，实际 {}", vars.len());
    assert!(
        vars.iter().any(|(k, _)| k.eq_ignore_ascii_case("version")),
        "应包含 version"
    );

    conn.close().await;
}

#[tokio::test]
async fn mysql_kill_rejects_bad_id() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();
    // 非数字 ID 必须在拼 SQL 之前被拒绝
    let r = conn.server_kill("1; DROP TABLE x").await;
    assert!(r.is_err(), "非法 ID 应被拒绝");
    assert!(r.unwrap_err().to_string().contains("非法"));
    conn.close().await;
}

#[tokio::test]
async fn mysql_kill_own_session() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let victim = driver.connect(&cfg()).await.unwrap();
    let killer = driver.connect(&cfg()).await.unwrap();

    // 精确拿到 victim 自己的连接 ID。
    // 不能「随便找一个 root 会话杀掉」——并发跑测试时会杀掉别的测试的连接，
    // 导致那些测试随机失败（这个 flaky 就是这么来的）。
    let (_, rows) = victim
        .query_rows("SELECT CONNECTION_ID()", 1)
        .await
        .expect("取 victim 连接 ID");
    let victim_id = rows
        .first()
        .and_then(|r| r.first())
        .and_then(|c| c.as_text())
        .expect("victim 连接 ID 为空");

    // 确认它出现在进程列表里
    let procs = killer.server_processes().await.unwrap();
    assert!(
        procs.iter().any(|p| p.id == victim_id),
        "进程列表里应能看到 victim（id={victim_id}）"
    );

    // 只杀这一个
    killer
        .server_kill(&victim_id)
        .await
        .expect("KILL 应执行成功");

    // 杀完之后 victim 应该已经断开；MySQL 进程列表有短暂延迟，轮询等待。
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        let after = killer.server_processes().await.unwrap();
        if !after.iter().any(|p| p.id == victim_id) {
            break;
        }
        if std::time::Instant::now() >= deadline {
            panic!("victim 应该已经从进程列表消失（id={victim_id}）");
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }

    killer.close().await;
}

#[tokio::test]
async fn sqlite_has_no_processes() {
    let path = std::env::temp_dir().join("dbstudio_mon.db");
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
    // 嵌入式库没有进程概念，应返回空而不是报错
    assert!(conn.server_processes().await.unwrap().is_empty());
    assert!(conn.server_status().await.unwrap().is_empty());
    assert!(conn.server_kill("1").await.is_err());
    conn.close().await;
    let _ = std::fs::remove_file(&path);
}
