//! 计划任务端到端测试：真实 MySQL + 真实调度器执行路径。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::schedule::{Task, TaskKind, run_task};
use dbstudio_lib::store::{ConnectionInput, Store};

fn store_path() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("dbstudio_sched_{}.db", std::process::id()))
}

fn input() -> ConnectionInput {
    ConnectionInput {
        id: None,
        name: "sched-test".into(),
        kind: DbKind::Mysql,
        host: "127.0.0.1".into(),
        port: Some(3306),
        username: "root".into(),
        password: Some("root".into()),
        database: Some("damao-test".into()),
        ssl: false,
        ssl_mode: None,
        ssl_ca: None,
        ssl_cert: None,
        ssl_key: None,
        charset: None,
        connect_timeout_secs: None,
        color: None,
        group_name: None,
        file: None,
        ssh: None,
        proxy: None,
        legacy_syntax: None,
    }
}

#[tokio::test]
async fn run_backup_task_writes_file() {
    if dbstudio_lib::crypto::seal("probe-schedule", "x").is_err() {
        eprintln!("跳过：系统密钥库不可用");
        return;
    }
    dbstudio_lib::crypto::forget("probe-schedule");
    let cfg = ConnConfig {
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
    };

    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }

    // 准备数据
    let conn = driver.connect(&cfg).await.unwrap();
    let _ = conn
        .exec("DROP TABLE IF EXISTS `damao-test`.`_sched_t`")
        .await;
    conn.exec("CREATE TABLE `damao-test`.`_sched_t` (`id` INT PRIMARY KEY, `v` VARCHAR(16))")
        .await
        .unwrap();
    for i in 1..=5 {
        conn.exec(&format!(
            "INSERT INTO `damao-test`.`_sched_t` VALUES ({i}, 'v{i}')"
        ))
        .await
        .unwrap();
    }
    conn.close().await;

    // 建库 + 连接
    let path = store_path();
    let _ = std::fs::remove_file(&path);
    let store = Store::open(&path).expect("store");
    let row = store.save_connection(input()).expect("save conn");

    let out = std::env::temp_dir().join("dbstudio_sched_out.sql");
    let _ = std::fs::remove_file(&out);

    let task = Task {
        id: "t1".into(),
        name: "sched".into(),
        kind: TaskKind::Backup,
        connection_id: row.id.clone(),
        database: "damao-test".into(),
        cron: "0 3 * * *".into(),
        enabled: true,
        output_path: out.to_string_lossy().to_string(),
        include_structure: true,
        include_data: true,
        compress: false,
        tables: vec!["_sched_t".into()],
        sql: String::new(),
        last_run: None,
        last_status: None,
        last_message: None,
    };

    let outcome = run_task(&store, &task).await.expect("run");
    assert!(outcome.ok, "任务应成功：{}", outcome.message);
    assert!(
        outcome.message.contains("5 行"),
        "应导出 5 行：{}",
        outcome.message
    );

    let script = std::fs::read_to_string(&out).expect("输出文件应存在");
    assert!(script.contains("CREATE TABLE"));
    assert!(script.contains("INSERT INTO"));
    assert!(script.contains("'v5'"));

    // 清理
    let conn = driver.connect(&cfg).await.unwrap();
    let _ = conn.exec("DROP TABLE `damao-test`.`_sched_t`").await;
    conn.close().await;
    let _ = std::fs::remove_file(&out);
    let _ = std::fs::remove_file(&path);
}

#[tokio::test]
async fn run_query_task_reports_rows() {
    if dbstudio_lib::crypto::seal("probe-schedule-2", "x").is_err() {
        eprintln!("跳过：系统密钥库不可用");
        return;
    }
    dbstudio_lib::crypto::forget("probe-schedule-2");
    let cfg = ConnConfig {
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
    };

    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }

    let path = store_path();
    let _ = std::fs::remove_file(&path);
    let store = Store::open(&path).expect("store");
    let row = store.save_connection(input()).expect("save conn");

    let task = Task {
        id: "t2".into(),
        name: "q".into(),
        kind: TaskKind::Query,
        connection_id: row.id.clone(),
        database: "damao-test".into(),
        cron: "*/15 * * * *".into(),
        enabled: true,
        output_path: String::new(),
        include_structure: false,
        include_data: false,
        compress: false,
        tables: vec![],
        sql: "SELECT 1".into(),
        last_run: None,
        last_status: None,
        last_message: None,
    };

    let outcome = run_task(&store, &task).await.expect("run");
    assert!(outcome.ok, "{}", outcome.message);
    assert!(outcome.message.contains("1 行返回"), "{}", outcome.message);

    // 错误 SQL 应返回 ok=false 而不是 panic
    let bad = Task {
        sql: "THIS IS NOT SQL".into(),
        ..task
    };
    let outcome = run_task(&store, &bad).await.expect("run bad");
    assert!(!outcome.ok, "非法 SQL 应报失败");

    let _ = std::fs::remove_file(&path);
}
