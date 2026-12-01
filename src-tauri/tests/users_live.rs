//! 用户 / 权限管理：真实 MySQL 端到端。

use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};
use dbstudio_lib::users::{
    GrantSpec, UserSpec, create, drop_user, grant, grants, list, revoke, set_password,
};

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

const U: &str = "_ds_test_user";

#[tokio::test]
async fn mysql_user_lifecycle() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();

    // 清理残留
    let _ = conn.exec(&format!("DROP USER IF EXISTS '{U}'@'%'")).await;

    // 列表里能看到 root
    let users = list(conn.as_ref()).await.expect("list");
    assert!(users.iter().any(|u| u.name == "root"), "应包含 root");

    // 创建
    create(
        conn.as_ref(),
        &UserSpec {
            name: U.into(),
            host: "%".into(),
            password: "Init_pw_1".into(),
            superuser: false,
            can_login: true,
        },
    )
    .await
    .expect("create");

    let users = list(conn.as_ref()).await.unwrap();
    let me = users.iter().find(|u| u.name == U).expect("新用户应出现");
    assert!(!me.is_super);

    // 授权
    grant(
        conn.as_ref(),
        &GrantSpec {
            name: U.into(),
            host: "%".into(),
            privileges: vec!["SELECT".into(), "INSERT".into()],
            scope: "`damao-test`.*".into(),
            with_grant: false,
        },
    )
    .await
    .expect("grant");

    let g = grants(conn.as_ref(), U, "%").await.expect("grants");
    assert!(
        g.iter()
            .any(|s| s.contains("SELECT") && s.contains("damao-test")),
        "应看到 SELECT 授权：{g:?}"
    );

    // 改密码
    set_password(conn.as_ref(), U, "%", "New_pw_2")
        .await
        .expect("set pw");

    // 回收
    revoke(
        conn.as_ref(),
        &GrantSpec {
            name: U.into(),
            host: "%".into(),
            privileges: vec!["INSERT".into()],
            scope: "`damao-test`.*".into(),
            with_grant: false,
        },
    )
    .await
    .expect("revoke");

    // 删除
    drop_user(conn.as_ref(), U, "%").await.expect("drop");
    let users = list(conn.as_ref()).await.unwrap();
    assert!(!users.iter().any(|u| u.name == U), "用户应已删除");

    conn.close().await;
}

#[tokio::test]
async fn mysql_rejects_injection() {
    let driver = driver_for(DbKind::Mysql).unwrap();
    if driver.test(&cfg()).await.is_err() {
        eprintln!("跳过：本机 MySQL 不可用");
        return;
    }
    let conn = driver.connect(&cfg()).await.unwrap();

    // 恶意用户名必须在拼 SQL 之前被拒绝
    let r = create(
        conn.as_ref(),
        &UserSpec {
            name: "x'; DROP DATABASE damao-test; --".into(),
            host: "%".into(),
            password: "p".into(),
            superuser: false,
            can_login: true,
        },
    )
    .await;
    assert!(r.is_err(), "恶意用户名应被拒绝");

    // 恶意作用域
    let r = grant(
        conn.as_ref(),
        &GrantSpec {
            name: "root".into(),
            host: "%".into(),
            privileges: vec!["SELECT".into()],
            scope: "*.*; DROP DATABASE x".into(),
            with_grant: false,
        },
    )
    .await;
    assert!(r.is_err(), "恶意作用域应被拒绝");

    // 非法权限关键字
    let r = grant(
        conn.as_ref(),
        &GrantSpec {
            name: "root".into(),
            host: "%".into(),
            privileges: vec!["SELECT; DROP".into()],
            scope: "*.*".into(),
            with_grant: false,
        },
    )
    .await;
    assert!(r.is_err(), "非法权限应被拒绝");

    conn.close().await;
}

#[tokio::test]
async fn sqlite_has_no_users() {
    let path = std::env::temp_dir().join("dbstudio_users.db");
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
    assert!(list(conn.as_ref()).await.unwrap().is_empty());
    assert!(
        create(
            conn.as_ref(),
            &UserSpec {
                name: "u".into(),
                host: String::new(),
                password: "p".into(),
                superuser: false,
                can_login: true,
            }
        )
        .await
        .is_err()
    );
    conn.close().await;
    let _ = std::fs::remove_file(&path);
}
