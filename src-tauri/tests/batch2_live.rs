//! 数据生成器 / 数据分析 / 模式分析 / 角色的真实数据库端到端测试。
//!
//! 需要本地 MySQL：127.0.0.1:3306 root/root，库 `damao-test`。
//! 连不上时全部 skip（不 fail），方便 CI 无数据库环境。

use std::sync::Arc;

use dbstudio_lib::datagen::{self, ColumnGen, GenKind, GenSpec};
use dbstudio_lib::driver::{ConnConfig, Connection, DbKind, driver_for};
use dbstudio_lib::profiling::{self, ProfileOptions};
use dbstudio_lib::schema_analysis::{self, AnalysisOptions};

const HOST: &str = "127.0.0.1";
const PORT: u16 = 3306;
const USER: &str = "root";
const PASS: &str = "root";
const DB: &str = "damao-test";

fn cfg() -> ConnConfig {
    ConnConfig {
        kind: DbKind::Mysql,
        host: HOST.into(),
        port: PORT,
        username: USER.into(),
        password: PASS.into(),
        database: Some(DB.into()),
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

async fn connect() -> Option<Arc<dyn Connection>> {
    let drv = driver_for(DbKind::Mysql).unwrap();
    match drv.connect(&cfg()).await {
        Ok(c) => Some(c),
        Err(e) => {
            eprintln!("跳过：MySQL 不可用（{e}）");
            None
        }
    }
}

async fn setup(conn: &dyn Connection, table: &str) {
    let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{table}`")).await;
    conn.exec(&format!(
        "CREATE TABLE `{table}` (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(50) NULL,
            email VARCHAR(100) NULL,
            amount DECIMAL(10,2) NULL,
            note TEXT NULL
        )"
    ))
    .await
    .expect("建表失败");
}

async fn teardown(conn: &dyn Connection, table: &str) {
    let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{table}`")).await;
}

fn col(name: &str, kind: GenKind) -> ColumnGen {
    ColumnGen {
        column: name.into(),
        kind,
        args: vec![],
        min: None,
        max: None,
        null_ratio: 0.0,
        text_len: None,
    }
}

// ================================================================ 数据生成器

#[tokio::test]
async fn datagen_inserts_rows() {
    let Some(conn) = connect().await else { return };
    let t = "zz_datagen_1";
    setup(conn.as_ref(), t).await;

    let spec = GenSpec {
        rows: 25,
        seed: 42,
        columns: vec![
            col("name", GenKind::PersonName),
            col("email", GenKind::Email),
            col("amount", GenKind::Decimal),
            col("note", GenKind::Text),
        ],
    };
    let n = dbstudio_lib::commands::datagen_insert_inner(conn.as_ref(), DB, t, &spec)
        .await
        .expect("插入失败");
    assert_eq!(n, 25);

    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{t}`"), 1)
        .await
        .unwrap();
    let cnt: i64 = rows[0][0].as_text().unwrap().parse().unwrap();
    assert_eq!(cnt, 25);

    // 数据非空
    let (_, r2) = conn
        .query_rows(&format!("SELECT name, email FROM `{t}` LIMIT 1"), 1)
        .await
        .unwrap();
    assert!(!r2[0][0].as_text().unwrap_or_default().is_empty());
    assert!(r2[0][1].as_text().unwrap_or_default().contains('@'));

    teardown(conn.as_ref(), t).await;
}

#[tokio::test]
async fn datagen_null_ratio_writes_nulls() {
    let Some(conn) = connect().await else { return };
    let t = "zz_datagen_2";
    setup(conn.as_ref(), t).await;

    let mut g = col("name", GenKind::PersonName);
    g.null_ratio = 1.0;
    let spec = GenSpec {
        rows: 10,
        seed: 1,
        columns: vec![g],
    };
    dbstudio_lib::commands::datagen_insert_inner(conn.as_ref(), DB, t, &spec)
        .await
        .expect("插入失败");

    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{t}` WHERE name IS NULL"), 1)
        .await
        .unwrap();
    let cnt: i64 = rows[0][0].as_text().unwrap().parse().unwrap();
    assert_eq!(cnt, 10, "null_ratio=1 应全部为 NULL");

    teardown(conn.as_ref(), t).await;
}

#[tokio::test]
async fn datagen_suggest_matches_columns() {
    let Some(conn) = connect().await else { return };
    let t = "zz_datagen_3";
    setup(conn.as_ref(), t).await;

    let cols = conn.list_columns(DB, t).await.unwrap();
    let email = cols.iter().find(|c| c.name == "email").unwrap();
    assert_eq!(
        datagen::suggest_kind(&email.type_name, &email.name),
        GenKind::Email
    );
    let amount = cols.iter().find(|c| c.name == "amount").unwrap();
    assert_eq!(
        datagen::suggest_kind(&amount.type_name, &amount.name),
        GenKind::Decimal
    );

    teardown(conn.as_ref(), t).await;
}

// ================================================================ 数据分析

#[tokio::test]
async fn profile_reports_stats() {
    let Some(conn) = connect().await else { return };
    let t = "zz_profile_1";
    setup(conn.as_ref(), t).await;

    conn.exec(&format!(
        "INSERT INTO `{t}` (name, email, amount, note) VALUES
         ('alice', 'a@x.com', 10.00, 'x'),
         ('bob',   NULL,      20.00, NULL),
         ('alice', 'c@x.com', 30.00, '')"
    ))
    .await
    .unwrap();

    let r = profiling::profile(conn.as_ref(), DB, t, &ProfileOptions::default())
        .await
        .expect("剖析失败");

    assert_eq!(r.rows, 3);
    assert_eq!(r.columns.len(), 5);

    let name = r.columns.iter().find(|c| c.column == "name").unwrap();
    assert_eq!(name.total, 3);
    assert_eq!(name.non_null, 3);
    assert_eq!(name.nulls, 0);
    assert_eq!(name.distinct, 2, "alice 出现两次");
    assert_eq!(name.unique, 1, "bob 只出现一次");
    assert_eq!(name.buckets.len(), 2);
    assert_eq!(name.buckets[0].value, "alice");
    assert_eq!(name.buckets[0].count, 2);

    let email = r.columns.iter().find(|c| c.column == "email").unwrap();
    assert_eq!(email.nulls, 1);
    assert!(email.quality < 100);

    let note = r.columns.iter().find(|c| c.column == "note").unwrap();
    assert_eq!(note.nulls, 1);
    assert_eq!(note.empty_strings, 1);

    let amount = r.columns.iter().find(|c| c.column == "amount").unwrap();
    assert!(amount.avg.is_some());
    let avg = amount.avg.unwrap();
    assert!((avg - 20.0).abs() < 0.01, "avg = {avg}");

    teardown(conn.as_ref(), t).await;
}

#[tokio::test]
async fn profile_empty_table() {
    let Some(conn) = connect().await else { return };
    let t = "zz_profile_2";
    setup(conn.as_ref(), t).await;

    let r = profiling::profile(conn.as_ref(), DB, t, &ProfileOptions::default())
        .await
        .expect("剖析失败");
    assert_eq!(r.rows, 0);
    assert_eq!(r.quality, 100, "空表不扣分");

    teardown(conn.as_ref(), t).await;
}

#[tokio::test]
async fn profile_respects_max_buckets() {
    let Some(conn) = connect().await else { return };
    let t = "zz_profile_3";
    setup(conn.as_ref(), t).await;

    // 插 30 个不同的 name
    let vals: Vec<String> = (0..30)
        .map(|i| format!("('n{i}', NULL, NULL, NULL)"))
        .collect();
    conn.exec(&format!(
        "INSERT INTO `{t}` (name, email, amount, note) VALUES {}",
        vals.join(", ")
    ))
    .await
    .unwrap();

    let opts = ProfileOptions {
        max_buckets: 5,
        skip_distribution_above: 200,
    };
    let r = profiling::profile(conn.as_ref(), DB, t, &opts)
        .await
        .expect("剖析失败");
    let name = r.columns.iter().find(|c| c.column == "name").unwrap();
    assert_eq!(name.buckets.len(), 5);
    assert!(name.buckets_truncated);

    teardown(conn.as_ref(), t).await;
}

// ================================================================ 模式分析

#[tokio::test]
async fn analyze_flags_missing_pk() {
    let Some(conn) = connect().await else { return };
    let t = "zz_analyze_1";
    let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{t}`")).await;
    conn.exec(&format!(
        "CREATE TABLE `{t}` (a INT NULL, b VARCHAR(20) NULL, c TEXT NULL)"
    ))
    .await
    .unwrap();

    let r = schema_analysis::analyze(conn.as_ref(), DB, &AnalysisOptions::default())
        .await
        .expect("分析失败");

    let hit = r
        .issues
        .iter()
        .find(|i| i.rule == "no_primary_key" && i.table == t);
    assert!(hit.is_some(), "应报「没有主键」，实际：{:?}", r.issues);

    teardown(conn.as_ref(), t).await;
}

#[tokio::test]
async fn analyze_flags_camel_case_and_reserved() {
    let Some(conn) = connect().await else { return };
    let t = "zz_analyze_2";
    let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{t}`")).await;
    conn.exec(&format!(
        "CREATE TABLE `{t}` (id INT PRIMARY KEY, `userName` VARCHAR(20), `order` INT)"
    ))
    .await
    .unwrap();

    let r = schema_analysis::analyze(conn.as_ref(), DB, &AnalysisOptions::default())
        .await
        .expect("分析失败");

    assert!(
        r.issues
            .iter()
            .any(|i| i.rule == "camel_case_column" && i.table == t && i.target == "userName"),
        "应报驼峰列名"
    );
    assert!(
        r.issues
            .iter()
            .any(|i| i.rule == "reserved_word_column" && i.table == t && i.target == "order"),
        "应报保留字列名"
    );

    teardown(conn.as_ref(), t).await;
}

#[tokio::test]
async fn analyze_clean_table_scores_high() {
    let Some(conn) = connect().await else { return };
    let t = "zz_analyze_3";
    let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{t}`")).await;
    conn.exec(&format!(
        "CREATE TABLE `{t}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, \
         user_name VARCHAR(20) NOT NULL, KEY idx_name (user_name))"
    ))
    .await
    .unwrap();

    let r = schema_analysis::analyze(conn.as_ref(), DB, &AnalysisOptions::default())
        .await
        .expect("分析失败");

    let mine: Vec<_> = r.issues.iter().filter(|i| i.table == t).collect();
    assert!(mine.is_empty(), "干净表不该有问题：{mine:?}");
    // 注意：score 是整个库的，damao-test 里可能有其它测试残留的脏表，
    // 所以这里只断言「本表干净」，不断言全库分数。

    teardown(conn.as_ref(), t).await;
}

#[tokio::test]
async fn analyze_detects_redundant_index() {
    let Some(conn) = connect().await else { return };
    let t = "zz_analyze_4";
    let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{t}`")).await;
    conn.exec(&format!(
        "CREATE TABLE `{t}` (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            a INT NOT NULL,
            b INT NOT NULL,
            KEY idx_a (a),
            KEY idx_ab (a, b)
        )"
    ))
    .await
    .unwrap();

    let r = schema_analysis::analyze(conn.as_ref(), DB, &AnalysisOptions::default())
        .await
        .expect("分析失败");

    assert!(
        r.issues
            .iter()
            .any(|i| i.rule == "redundant_index" && i.table == t),
        "应报冗余索引，实际：{:?}",
        r.issues.iter().filter(|i| i.table == t).collect::<Vec<_>>()
    );

    teardown(conn.as_ref(), t).await;
}

// ================================================================ 角色

#[tokio::test]
async fn role_lifecycle() {
    let Some(conn) = connect().await else { return };

    // 先探测是否支持角色（MySQL 8+ 才有 role_edges）
    let ok = conn
        .query_rows(
            "SELECT COUNT(*) FROM information_schema.tables \
             WHERE table_schema = 'mysql' AND table_name = 'role_edges'",
            1,
        )
        .await
        .ok()
        .and_then(|(_, r)| r.first().map(|x| x[0].as_text().unwrap_or_default()))
        .unwrap_or_default();
    if ok != "1" {
        eprintln!("跳过：该 MySQL 不支持角色");
        return;
    }

    let name = "zz_role_test";
    let _ = conn.exec(&format!("DROP ROLE IF EXISTS '{name}'")).await;

    dbstudio_lib::users::create_role(
        conn.as_ref(),
        &dbstudio_lib::users::RoleSpec {
            name: name.into(),
            can_login: false,
            password: String::new(),
        },
    )
    .await
    .expect("创建角色失败");

    let roles = dbstudio_lib::users::list_roles(conn.as_ref())
        .await
        .unwrap();
    assert!(roles.iter().any(|r| r.name == name), "角色应出现在列表里");

    dbstudio_lib::users::drop_role(conn.as_ref(), name)
        .await
        .expect("删除角色失败");
    let roles2 = dbstudio_lib::users::list_roles(conn.as_ref())
        .await
        .unwrap();
    assert!(!roles2.iter().any(|r| r.name == name));
}

#[tokio::test]
async fn role_rejects_bad_name() {
    let Some(conn) = connect().await else { return };
    let r = dbstudio_lib::users::create_role(
        conn.as_ref(),
        &dbstudio_lib::users::RoleSpec {
            name: "bad; DROP TABLE x".into(),
            can_login: false,
            password: String::new(),
        },
    )
    .await;
    assert!(r.is_err(), "含分号的名称必须被拒绝");
}
