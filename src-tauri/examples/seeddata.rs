//! 造一张有代表性的演示表：多种类型 + 长文本 + JSON + BLOB
use dbstudio_lib::driver::{ConnConfig, DbKind, driver_for};

#[tokio::main]
async fn main() {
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
    let d = driver_for(DbKind::Mysql).unwrap();
    let c = d.connect(&cfg).await.unwrap();
    let _ = c
        .exec("DROP TABLE IF EXISTS `damao-test`.`demo_orders`")
        .await;
    c.exec(
        "CREATE TABLE `damao-test`.`demo_orders` (\
         `id` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,\
         `order_no` VARCHAR(32) NOT NULL,\
         `customer` VARCHAR(64) NOT NULL,\
         `amount` DECIMAL(12,2) NOT NULL,\
         `qty` INT NOT NULL DEFAULT 1,\
         `paid` TINYINT(1) NOT NULL DEFAULT 0,\
         `memo` TEXT NULL,\
         `meta` JSON NULL,\
         `avatar` BLOB NULL,\
         `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,\
         UNIQUE KEY `uk_order_no` (`order_no`),\
         KEY `idx_customer` (`customer`))",
    )
    .await
    .unwrap();

    let names = [
        "张伟",
        "李娜",
        "王强",
        "Alice Chen",
        "Bob Smith",
        "赵敏",
        "陈晨",
        "刘洋",
    ];
    for i in 0..60 {
        let n = names[i % names.len()];
        let memo = if i % 7 == 0 {
            "这是一段很长的备注文本，用来验证单元格查看器能否完整展示内容。".repeat(6)
        } else {
            format!("备注 {i}")
        };
        let meta = format!(r#"{{"channel":"web","tags":["vip","{i}"]}}"#);
        let sql = format!(
            "INSERT INTO `damao-test`.`demo_orders` \
             (order_no, customer, amount, qty, paid, memo, meta, avatar, created_at) VALUES \
             ('SO2026{i:04}', '{n}', {}.{:02}, {}, {}, '{}', '{}', UNHEX('89504E47{i:02X}'), \
              DATE_SUB(NOW(), INTERVAL {i} DAY))",
            i * 37 + 100,
            i % 100,
            (i % 5) + 1,
            i % 2,
            memo.replace('\'', "''"),
            meta.replace('\'', "''"),
        );
        c.exec(&sql).await.unwrap();
    }
    println!("demo_orders 已就绪：60 行");
    c.close().await;
}
