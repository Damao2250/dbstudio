//! 结构同步端到端测试（真实 MySQL）。
//!
//! 建两个临时库，比较 → 生成脚本 → 执行 → 再比较应为"完全一致"。
//! 本机没有 MySQL 时自动跳过。

use std::sync::Arc;

use dbstudio_lib::driver::dialect::{ColumnSpec, TableSpec};
use dbstudio_lib::driver::{Connection, DbKind, driver_for};
use dbstudio_lib::schema_sync::{CompareOptions, TableAction, compare, load_schema};

const SRC: &str = "_dbstudio_sync_src";
const DST: &str = "_dbstudio_sync_dst";

fn conn_cfg(db: &str) -> dbstudio_lib::driver::ConnConfig {
    dbstudio_lib::driver::ConnConfig {
        kind: DbKind::Mysql,
        host: "127.0.0.1".into(),
        port: 3306,
        username: "root".into(),
        password: "root".into(),
        database: Some(db.into()),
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

fn col(name: &str, ty: &str, nullable: bool, pk: bool) -> ColumnSpec {
    ColumnSpec {
        name: name.into(),
        type_name: ty.into(),
        nullable,
        default: None,
        auto_increment: false,
        primary: pk,
        comment: None,
        original_name: None,
        dropped: false,
    }
}

fn spec(name: &str, columns: Vec<ColumnSpec>) -> TableSpec {
    TableSpec {
        name: name.into(),
        columns,
        indexes: vec![],
        foreign_keys: vec![],
        comment: None,
        engine: None,
        charset: None,
    }
}

async fn exec_all(conn: &Arc<dyn Connection>, stmts: Vec<String>) {
    for s in stmts {
        conn.exec(&s).await.expect("exec");
    }
}

#[tokio::test]
async fn schema_sync_end_to_end() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&conn_cfg("mysql")).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }

    let admin = driver
        .connect(&conn_cfg("mysql"))
        .await
        .expect("connect admin");
    let d = admin.dialect();

    // 准备两个空库
    for db in [SRC, DST] {
        let _ = admin.exec(&format!("DROP DATABASE IF EXISTS `{db}`")).await;
        admin
            .exec(&format!("CREATE DATABASE `{db}`"))
            .await
            .expect("create db");
    }

    let src = driver.connect(&conn_cfg(SRC)).await.expect("connect src");
    let dst = driver.connect(&conn_cfg(DST)).await.expect("connect dst");

    // 源库：parent + child（带外键）
    exec_all(
        &src,
        d.create_table(
            SRC,
            &spec(
                "parent",
                vec![
                    col("id", "INT", false, true),
                    col("name", "VARCHAR(64)", true, false),
                ],
            ),
        ),
    )
    .await;
    exec_all(
        &src,
        d.create_table(
            SRC,
            &spec(
                "child",
                vec![
                    col("id", "INT", false, true),
                    col("parent_id", "INT", false, false),
                    col("amount", "DECIMAL(12,2)", true, false),
                ],
            ),
        ),
    )
    .await;
    src.exec(&format!(
        "ALTER TABLE `{SRC}`.`child` ADD CONSTRAINT `fk_child_parent` \
         FOREIGN KEY (`parent_id`) REFERENCES `{SRC}`.`parent` (`id`)"
    ))
    .await
    .expect("add fk");

    // 目标库：parent 只有 id 列；child 不存在；多一个 legacy 表
    exec_all(
        &dst,
        d.create_table(DST, &spec("parent", vec![col("id", "INT", false, true)])),
    )
    .await;
    exec_all(
        &dst,
        d.create_table(DST, &spec("legacy", vec![col("id", "INT", false, true)])),
    )
    .await;

    // ---- 第一次比较 ----
    let src_model = load_schema(&src, SRC).await.expect("load src");
    let dst_model = load_schema(&dst, DST).await.expect("load dst");
    assert_eq!(src_model.tables.len(), 2, "源库应有 2 张表");
    assert_eq!(dst_model.tables.len(), 2, "目标库应有 2 张表");

    let opts = CompareOptions::default();
    let r = compare(
        &src_model,
        &dst_model,
        DbKind::Mysql,
        DbKind::Mysql,
        DST,
        &opts,
    );

    assert_eq!(r.summary.create, 1, "应新建 child 表");
    assert_eq!(r.summary.alter, 1, "应修改 parent 表");
    assert_eq!(r.summary.drop, 0, "默认不删多余表");
    assert!(r.warnings.is_empty());

    let child = r.tables.iter().find(|t| t.name == "child").unwrap();
    assert_eq!(child.action, TableAction::Create);
    assert!(child.fk_added.contains(&"fk_child_parent".to_string()));

    let parent = r.tables.iter().find(|t| t.name == "parent").unwrap();
    assert_eq!(parent.action, TableAction::Alter);
    assert_eq!(parent.column_diffs.len(), 1);
    assert_eq!(parent.column_diffs[0].name, "name");

    // 脚本顺序：CREATE 在 ALTER 之前，外键在最后
    let create_pos = r
        .statements
        .iter()
        .position(|s| s.contains("CREATE TABLE"))
        .unwrap();
    let alter_pos = r
        .statements
        .iter()
        .position(|s| s.contains("ALTER TABLE"))
        .unwrap();
    let fk_pos = r
        .statements
        .iter()
        .position(|s| s.contains("ADD CONSTRAINT"))
        .unwrap();
    assert!(create_pos < alter_pos, "先建表再改表");
    assert!(alter_pos < fk_pos, "外键最后加");

    // ---- 执行脚本 ----
    let applied = r.statements.len();
    for s in &r.statements {
        dst.exec(s)
            .await
            .unwrap_or_else(|e| panic!("执行失败: {s}\n{e}"));
    }
    assert!(applied >= 3, "至少 3 条语句，实际 {applied}");

    // ---- 第二次比较：应完全一致 ----
    let dst_model2 = load_schema(&dst, DST).await.expect("reload dst");
    let r2 = compare(
        &src_model,
        &dst_model2,
        DbKind::Mysql,
        DbKind::Mysql,
        DST,
        &opts,
    );
    assert_eq!(r2.summary.create, 0, "不应再有新建");
    assert_eq!(r2.summary.alter, 0, "不应再有修改: {:?}", r2.tables);
    assert!(r2.statements.is_empty(), "脚本应为空: {:?}", r2.statements);

    // ---- 允许删表时，legacy 应被识别 ----
    let drop_opts = CompareOptions {
        drop_extra_tables: true,
        ..Default::default()
    };
    let r3 = compare(
        &src_model,
        &dst_model2,
        DbKind::Mysql,
        DbKind::Mysql,
        DST,
        &drop_opts,
    );
    assert_eq!(r3.summary.drop, 1);
    assert!(
        r3.tables
            .iter()
            .any(|t| t.name == "legacy" && t.action == TableAction::Drop)
    );
    assert!(r3.statements.iter().any(|s| s.contains("DROP TABLE")));

    // ---- 清理 ----
    src.close().await;
    dst.close().await;
    for db in [SRC, DST] {
        let _ = admin.exec(&format!("DROP DATABASE `{db}`")).await;
    }
    admin.close().await;
}
