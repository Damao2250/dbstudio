//! 开发辅助：预置两个示例连接（本地 MySQL + 演示用 SQLite），方便直接体验。

use dbstudio_lib::driver::DbKind;
use dbstudio_lib::store::{ConnectionInput, Store};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 跨平台数据目录：Windows %APPDATA% / macOS ~/Library/Application Support / Linux ~/.local/share
    let dir = dirs::data_dir()
        .ok_or("无法定位用户数据目录")?
        .join(dbstudio_lib::APP_IDENTIFIER);
    std::fs::create_dir_all(&dir)?;
    let store = Store::open(&dir.join("dbstudio.db"))?;

    // 幂等：先清掉同名旧连接，避免重复
    for c in store.list_connections()? {
        if c.name == "本地 MySQL" || c.name == "演示 SQLite" {
            store.delete_connection(&c.id)?;
        }
    }

    // 1. 本地 MySQL
    store.save_connection(ConnectionInput {
        id: None,
        name: "本地 MySQL".into(),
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
    })?;

    // 2. 演示 SQLite 库
    // 用绝对路径：相对路径会跟着进程工作目录漂移，装成 GUI 后必然连不上。
    let demo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("demo.db");
    let demo = demo.as_path();
    let _ = std::fs::remove_file(demo);
    {
        let conn = rusqlite::Connection::open(demo)?;
        conn.execute_batch(
            r#"
            CREATE TABLE customers (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT NOT NULL,
              email TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE orders (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              customer_id INTEGER NOT NULL REFERENCES customers(id),
              amount REAL NOT NULL,
              status TEXT DEFAULT 'pending'
            );
            CREATE INDEX idx_orders_customer ON orders(customer_id);
            INSERT INTO customers (name, email) VALUES
              ('张三','zhang@example.com'), ('李四','li@example.com'), ('王五','wang@example.com');
            INSERT INTO orders (customer_id, amount, status) VALUES
              (1, 99.5, 'paid'), (1, 20.0, 'pending'), (2, 300.0, 'paid'), (3, 45.25, 'refunded');
            "#,
        )?;
    }
    store.save_connection(ConnectionInput {
        id: None,
        name: "演示 SQLite".into(),
        kind: DbKind::Sqlite,
        host: String::new(),
        port: Some(0),
        username: String::new(),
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
        file: Some(demo.to_string_lossy().to_string()),
        ssh: None,
        proxy: None,
        legacy_syntax: None,
    })?;

    println!("已预置连接：本地 MySQL / 演示 SQLite");
    for c in store.list_connections()? {
        println!("  - {} ({:?})", c.name, c.kind);
    }
    Ok(())
}
