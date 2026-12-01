//! 模型器 / BI / 调试器的真实数据库端到端测试。
//!
//! 需要本地 MySQL：127.0.0.1:3306 root/root，库 `damao-test`。
//! 连不上时全部 skip。

use std::sync::Arc;

use dbstudio_lib::debugger::{self, DebugOptions, Routine};
use dbstudio_lib::driver::{ConnConfig, Connection, DbKind, driver_for};
use dbstudio_lib::model::{self, ModelKind};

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

async fn drop_all(conn: &dyn Connection, tables: &[&str]) {
    for t in tables {
        let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{t}`")).await;
    }
}

// ================================================================ 模型器

#[tokio::test]
async fn model_builds_from_db() {
    let Some(conn) = connect().await else { return };
    let t1 = "zz_model_users";
    let t2 = "zz_model_orders";
    drop_all(conn.as_ref(), &[t2, t1]).await;

    conn.exec(&format!(
        "CREATE TABLE `{t1}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50))"
    ))
    .await
    .unwrap();
    conn.exec(&format!(
        "CREATE TABLE `{t2}` (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            {t1}_id INT NULL,
            amount DECIMAL(10,2) NULL,
            CONSTRAINT fk_zz FOREIGN KEY ({t1}_id) REFERENCES `{t1}`(id)
        )"
    ))
    .await
    .unwrap();

    let doc = model::build_from_db(conn.as_ref(), DB, ModelKind::PhysicalRelational, "c1")
        .await
        .expect("生成模型失败");

    // 库里可能还有其它表，只检查我们建的两张
    let users = doc.tables.iter().find(|t| t.name == t1);
    let orders = doc.tables.iter().find(|t| t.name == t2);
    assert!(users.is_some(), "应包含 {t1}");
    assert!(orders.is_some(), "应包含 {t2}");

    let users = users.unwrap();
    assert!(users.columns.iter().any(|c| c.name == "id" && c.primary));
    assert!(users.columns.iter().any(|c| c.name == "name"));

    // 真实外键应被识别
    let rel = doc.relations.iter().find(|r| r.from == t2 && r.to == t1);
    assert!(rel.is_some(), "应识别外键关系，实际：{:?}", doc.relations);
    assert!(!rel.unwrap().inferred, "真实外键不该标成推断");

    // 布局后位置不能全为 0
    assert!(doc.tables.iter().any(|t| t.x > 0.0 || t.y > 0.0));

    drop_all(conn.as_ref(), &[t2, t1]).await;
}

#[tokio::test]
async fn model_infers_relations_without_fk() {
    let Some(conn) = connect().await else { return };
    let t1 = "zz_inf_users";
    let t2 = "zz_inf_orders";
    drop_all(conn.as_ref(), &[t2, t1]).await;

    conn.exec(&format!(
        "CREATE TABLE `{t1}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY)"
    ))
    .await
    .unwrap();
    // 没有真实外键约束，只有命名约定
    conn.exec(&format!(
        "CREATE TABLE `{t2}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, `{t1}_id` INT NULL)"
    ))
    .await
    .unwrap();

    let doc = model::build_from_db(conn.as_ref(), DB, ModelKind::PhysicalRelational, "c1")
        .await
        .expect("生成模型失败");

    let rel = doc.relations.iter().find(|r| r.from == t2 && r.to == t1);
    assert!(
        rel.is_some(),
        "应按命名推断出关系，实际：{:?}",
        doc.relations
    );
    assert!(rel.unwrap().inferred, "应标记为推断");

    drop_all(conn.as_ref(), &[t2, t1]).await;
}

#[tokio::test]
async fn model_dimensional_marks_fact_table() {
    let Some(conn) = connect().await else { return };
    let dim = "zz_dim_user";
    let fact = "zz_fact_sales";
    drop_all(conn.as_ref(), &[fact, dim]).await;

    conn.exec(&format!(
        "CREATE TABLE `{dim}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY)"
    ))
    .await
    .unwrap();
    let dim2 = "zz_dim_product";
    let _ = conn.exec(&format!("DROP TABLE IF EXISTS `{dim2}`")).await;
    conn.exec(&format!(
        "CREATE TABLE `{dim2}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY)"
    ))
    .await
    .unwrap();
    conn.exec(&format!(
        "CREATE TABLE `{fact}` (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            `{dim}_id` INT NULL,
            `{dim2}_id` INT NULL,
            amount DECIMAL(10,2)
        )"
    ))
    .await
    .unwrap();

    let doc = model::build_from_db(conn.as_ref(), DB, ModelKind::PhysicalDimensional, "c1")
        .await
        .expect("生成模型失败");

    let f = doc.tables.iter().find(|t| t.name == fact);
    assert!(f.is_some());
    assert!(f.unwrap().is_fact, "有 2 个外键的表应标记为事实表");

    drop_all(conn.as_ref(), &[fact, dim, "zz_dim_product"]).await;
}

#[tokio::test]
async fn model_warehouse_guesses_layers() {
    let Some(conn) = connect().await else { return };
    let names = ["zz_ods_x", "zz_dwd_x", "zz_dws_x", "zz_ads_x"];
    drop_all(conn.as_ref(), &names).await;
    for n in names {
        conn.exec(&format!("CREATE TABLE `{n}` (id INT PRIMARY KEY)"))
            .await
            .unwrap();
    }

    let doc = model::build_from_db(conn.as_ref(), DB, ModelKind::PhysicalWarehouse, "c1")
        .await
        .expect("生成模型失败");

    // 我们的表名是 zz_ 前缀，guess_layer 认不出，所以 layer 应为空
    for n in names {
        let t = doc.tables.iter().find(|t| t.name == n).unwrap();
        assert_eq!(t.layer, "", "{n} 不该有分层");
    }

    drop_all(conn.as_ref(), &names).await;
}

// ================================================================ 调试器

#[tokio::test]
async fn debugger_lists_routines() {
    let Some(conn) = connect().await else { return };
    let name = "zz_proc_list";
    let _ = conn
        .exec(&format!("DROP PROCEDURE IF EXISTS `{name}`"))
        .await;
    conn.exec(&format!(
        "CREATE PROCEDURE `{name}`(IN p_a INT, IN p_b VARCHAR(20))
         BEGIN
           SELECT p_a AS a, p_b AS b;
         END"
    ))
    .await
    .expect("建过程失败");

    let rs = debugger::list_routines(conn.as_ref(), DB)
        .await
        .expect("列例程失败");
    let mine = rs.iter().find(|r| r.name == name);
    assert!(
        mine.is_some(),
        "应列出 {name}，实际：{:?}",
        rs.iter().map(|r| &r.name).collect::<Vec<_>>()
    );

    let mine = mine.unwrap();
    assert_eq!(mine.kind, "procedure");
    assert_eq!(mine.params.len(), 2, "应解析出 2 个参数");
    assert_eq!(mine.params[0].name, "p_a");
    assert_eq!(mine.params[1].name, "p_b");

    let _ = conn
        .exec(&format!("DROP PROCEDURE IF EXISTS `{name}`"))
        .await;
}

#[tokio::test]
async fn debugger_runs_and_rolls_back() {
    let Some(conn) = connect().await else { return };
    let t = "zz_dbg_t";
    let p = "zz_proc_run";
    drop_all(conn.as_ref(), &[t]).await;
    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;

    conn.exec(&format!(
        "CREATE TABLE `{t}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, v INT)"
    ))
    .await
    .unwrap();
    conn.exec(&format!(
        "CREATE PROCEDURE `{p}`(IN p_v INT)
         BEGIN
           INSERT INTO `{t}` (v) VALUES (p_v);
         END"
    ))
    .await
    .expect("建过程失败");

    let rs = debugger::list_routines(conn.as_ref(), DB).await.unwrap();
    let routine = rs.iter().find(|r| r.name == p).expect("找不到过程").clone();

    // 执行 + 回滚
    let res = debugger::debug(
        conn.as_ref(),
        DB,
        &routine,
        &DebugOptions {
            args: vec!["42".into()],
            execute: true,
            rollback: true,
            step_body: false,
        },
    )
    .await
    .expect("调试失败");

    assert!(!res.steps.is_empty(), "应有执行步骤");
    assert!(res.steps[0].ok, "调用应成功：{:?}", res.steps[0].error);
    assert!(res.rolled_back, "应已回滚");

    // 表里不该有数据（因为回滚了）
    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{t}`"), 1)
        .await
        .unwrap();
    let cnt: i64 = rows[0][0].as_text().unwrap().parse().unwrap();
    assert_eq!(cnt, 0, "回滚后不该有数据");

    // 不回滚时应该有数据
    let res2 = debugger::debug(
        conn.as_ref(),
        DB,
        &routine,
        &DebugOptions {
            args: vec!["7".into()],
            execute: true,
            rollback: false,
            step_body: false,
        },
    )
    .await
    .expect("调试失败");
    assert!(!res2.rolled_back);

    let (_, rows2) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{t}`"), 1)
        .await
        .unwrap();
    let cnt2: i64 = rows2[0][0].as_text().unwrap().parse().unwrap();
    assert_eq!(cnt2, 1, "不回滚应留下 1 行");

    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;
    drop_all(conn.as_ref(), &[t]).await;
}

#[tokio::test]
async fn debugger_dry_run_does_not_execute() {
    let Some(conn) = connect().await else { return };
    let routine = Routine {
        name: "whatever".into(),
        schema: String::new(),
        kind: "procedure".into(),
        params: vec![],
        returns: String::new(),
        body: String::new(),
        comment: String::new(),
    };
    let res = debugger::debug(
        conn.as_ref(),
        DB,
        &routine,
        &DebugOptions {
            args: vec![],
            execute: false,
            rollback: true,
            step_body: false,
        },
    )
    .await
    .expect("dry run 失败");
    assert!(res.steps.is_empty(), "不执行时不该有步骤");
    assert!(res.call_sql.contains("whatever"));
}

#[tokio::test]
async fn debugger_bad_args_reports_error() {
    let Some(conn) = connect().await else { return };
    let routine = Routine {
        name: "zz_no_such_proc".into(),
        schema: String::new(),
        kind: "procedure".into(),
        params: vec![],
        returns: String::new(),
        body: String::new(),
        comment: String::new(),
    };
    let res = debugger::debug(
        conn.as_ref(),
        DB,
        &routine,
        &DebugOptions {
            args: vec![],
            execute: true,
            rollback: true,
            step_body: false,
        },
    )
    .await
    .expect("调试调用本身不该失败");
    assert!(!res.steps[0].ok, "不存在的过应该报错");
    assert!(!res.error.is_empty());
}

/// 回归：调试器不能把过程体执行两遍。
///
/// `CALL proc()` 本身就会跑完整个过程体，如果再把 split_body 出来的语句
/// 追加执行一遍，数据就会被写两次（rollback=false 时是真实的数据损坏）。
#[tokio::test]
async fn debugger_does_not_execute_body_twice() {
    let Some(conn) = connect().await else { return };
    let t = "zz_dbg_twice";
    let p = "zz_proc_twice";
    drop_all(conn.as_ref(), &[t]).await;
    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;

    conn.exec(&format!(
        "CREATE TABLE `{t}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, v INT)"
    ))
    .await
    .unwrap();
    // 过程体里用字面量，这样脱离过程单独执行也能成功 —— 才能暴露重复执行
    conn.exec(&format!(
        "CREATE PROCEDURE `{p}`()
         BEGIN
           INSERT INTO `{t}` (v) VALUES (99);
         END"
    ))
    .await
    .expect("建过程失败");

    let rs = debugger::list_routines(conn.as_ref(), DB).await.unwrap();
    let routine = rs.iter().find(|r| r.name == p).expect("找不到过程").clone();

    let res = debugger::debug(
        conn.as_ref(),
        DB,
        &routine,
        &DebugOptions {
            args: vec![],
            execute: true,
            rollback: false,
            step_body: false,
        },
    )
    .await
    .expect("调试失败");
    assert!(
        !res.error.is_empty() || res.steps.iter().all(|s| s.ok),
        "不该有意外错误"
    );

    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{t}`"), 1)
        .await
        .unwrap();
    let cnt: i64 = rows[0][0].as_text().unwrap().parse().unwrap();
    assert_eq!(cnt, 1, "过程体被执行了 {cnt} 次，应该只执行 1 次");

    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;
    drop_all(conn.as_ref(), &[t]).await;
}

/// 回归：模拟执行过程体时**不能**再发 CALL（否则也是跑两遍）
#[tokio::test]
async fn debugger_step_body_does_not_call() {
    let Some(conn) = connect().await else { return };
    let t = "zz_dbg_step";
    let p = "zz_proc_step";
    drop_all(conn.as_ref(), &[t]).await;
    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;

    conn.exec(&format!(
        "CREATE TABLE `{t}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, v INT)"
    ))
    .await
    .unwrap();
    conn.exec(&format!(
        "CREATE PROCEDURE `{p}`()
         BEGIN
           INSERT INTO `{t}` (v) VALUES (7);
         END"
    ))
    .await
    .unwrap();

    let rs = debugger::list_routines(conn.as_ref(), DB).await.unwrap();
    let routine = rs.iter().find(|r| r.name == p).expect("找不到过程").clone();

    let res = debugger::debug(
        conn.as_ref(),
        DB,
        &routine,
        &DebugOptions {
            args: vec![],
            execute: true,
            rollback: false,
            step_body: true,
        },
    )
    .await
    .expect("调试失败");

    assert!(res.simulated, "应标记为模拟执行");
    // 模拟执行只跑过程体里的语句，不发 CALL
    assert!(
        res.steps
            .iter()
            .all(|s| !s.sql.to_uppercase().starts_with("CALL")),
        "模拟执行不该发 CALL：{:?}",
        res.steps.iter().map(|s| &s.sql).collect::<Vec<_>>()
    );
    // 过程体里的 INSERT 只跑一次
    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{t}`"), 1)
        .await
        .unwrap();
    let cnt: i64 = rows[0][0].as_text().unwrap().parse().unwrap();
    assert_eq!(cnt, 1, "模拟执行写了 {cnt} 行，应该 1 行");

    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;
    drop_all(conn.as_ref(), &[t]).await;
}

/// 回归：真实执行（默认模式）必须如实报告 in_transaction
#[tokio::test]
async fn debugger_reports_transaction_state() {
    let Some(conn) = connect().await else { return };
    let t = "zz_dbg_tx";
    let p = "zz_proc_tx";
    drop_all(conn.as_ref(), &[t]).await;
    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;

    conn.exec(&format!(
        "CREATE TABLE `{t}` (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, v INT)"
    ))
    .await
    .unwrap();
    conn.exec(&format!(
        "CREATE PROCEDURE `{p}`() BEGIN INSERT INTO `{t}` (v) VALUES (1); END"
    ))
    .await
    .unwrap();

    let rs = debugger::list_routines(conn.as_ref(), DB).await.unwrap();
    let routine = rs.iter().find(|r| r.name == p).unwrap().clone();

    let res = debugger::debug(
        conn.as_ref(),
        DB,
        &routine,
        &DebugOptions {
            args: vec![],
            execute: true,
            rollback: true,
            step_body: false,
        },
    )
    .await
    .expect("调试失败");

    assert!(res.in_transaction, "MySQL 应该能开事务");
    assert!(res.rolled_back, "应该真的回滚了");
    assert!(!res.simulated, "默认模式不是模拟执行");

    let (_, rows) = conn
        .query_rows(&format!("SELECT COUNT(*) FROM `{t}`"), 1)
        .await
        .unwrap();
    let cnt: i64 = rows[0][0].as_text().unwrap().parse().unwrap();
    assert_eq!(cnt, 0, "回滚后不该有数据");

    let _ = conn.exec(&format!("DROP PROCEDURE IF EXISTS `{p}`")).await;
    drop_all(conn.as_ref(), &[t]).await;
}
