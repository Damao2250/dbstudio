//! 凭据加密 + 元数据存储测试。

use std::sync::Mutex;

use dbstudio_lib::crypto;
use dbstudio_lib::driver::DbKind;
use dbstudio_lib::store::{ConnectionInput, Store};

/// Windows 凭据管理器并发写入有竞态，这两个测试必须串行
static KEYRING_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn keyring_roundtrip() {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let secret = "p@ssw0rd-中文-🔐";
    let id = format!("test-{}", uuid::Uuid::new_v4());
    let sealed = match crypto::seal(&id, secret) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("跳过：系统密钥库不可用 ({e})");
            return;
        }
    };
    assert_eq!(sealed, "keyring:v1");
    assert!(!sealed.contains(secret));
    let opened = crypto::open(&id, &sealed).expect("open");
    assert_eq!(opened, secret);
    crypto::forget(&id);
    // 删除后应读不到
    assert!(crypto::open(&id, &sealed).is_err());
}

#[test]
fn store_save_and_reload() {
    let _guard = KEYRING_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join("dbstudio_store_it");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("meta.db");
    let _ = std::fs::remove_file(&path);

    let store = Store::open(&path).expect("open store");
    // CI 的 Linux runner 没有 Secret Service；没有密钥库时跳过，避免把环境问题当成代码失败。
    let probe = format!("probe-{}", uuid::Uuid::new_v4());
    if crypto::seal(&probe, "x").is_err() {
        eprintln!("跳过：系统密钥库不可用");
        return;
    }
    crypto::forget(&probe);
    let row = store
        .save_connection(ConnectionInput {
            id: None,
            name: "测试连接".into(),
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
        })
        .expect("save");

    let list = store.list_connections().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].name, "测试连接");

    // 密码应能解密回原文
    let cfg = store.conn_config(&row.id).unwrap();
    assert_eq!(cfg.password, "root");
    assert_eq!(cfg.port, 3306);
    assert_eq!(cfg.kind, DbKind::Mysql);

    // 更新时不传密码，应保留原密码
    store
        .save_connection(ConnectionInput {
            id: Some(row.id.clone()),
            name: "改名后".into(),
            kind: DbKind::Mysql,
            host: "127.0.0.1".into(),
            port: Some(3307),
            username: "root".into(),
            password: None,
            database: None,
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
        })
        .unwrap();
    let cfg2 = store.conn_config(&row.id).unwrap();
    assert_eq!(cfg2.password, "root", "密码应保留");
    assert_eq!(cfg2.port, 3307);

    store
        .record_history(&row.id, "SELECT 1", 1, 5, 1, true, None)
        .unwrap();
    assert_eq!(store.list_history(10).unwrap().len(), 1);

    store.delete_connection(&row.id).unwrap();
    assert!(store.list_connections().unwrap().is_empty());

    let _ = std::fs::remove_file(&path);
}
