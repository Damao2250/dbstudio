//! 列头筛选的端到端验证：去重值列表 + 结构化筛选生成的 SQL 真能跑。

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


/// 这些测试依赖一张固定的演示表；CI 的 MySQL 是全新实例，
/// 不能假设本地开发库里的 demo_orders 已经存在。
async fn ensure_demo_orders(conn: &std::sync::Arc<dyn dbstudio_lib::driver::Connection>) {
    conn.exec(
        "CREATE TABLE IF NOT EXISTS `damao-test`.`demo_orders` (           `id` INT PRIMARY KEY,           `order_no` VARCHAR(32) NOT NULL,           `customer` VARCHAR(64),           `amount` DECIMAL(10,2),           `qty` INT,           `paid` TINYINT,           `memo` VARCHAR(255),           `meta` JSON         )",
    )
    .await
    .expect("创建 demo_orders");
    conn.exec(
        "INSERT IGNORE INTO `damao-test`.`demo_orders`            (`id`,`order_no`,`customer`,`amount`,`qty`,`paid`,`memo`,`meta`) VALUES            (1,'SO20260001','张伟',1200.00,5,1,'vip',NULL),           (2,'SO20260002','李娜',800.00,2,0,'',NULL),           (3,'SO20260003','张伟',300.00,1,1,NULL,NULL),           (4,'SO20260004','王强',1500.00,4,1,'50%',NULL),           (5,'SO20260005','李娜',600.00,4,0,NULL,NULL)",
    )
    .await
    .expect("写入 demo_orders");
}

#[tokio::test]
async fn distinct_values_returns_real_values() {
    let d = driver_for(DbKind::Mysql).unwrap();
    let conn = match d.connect(&cfg()).await {
        Ok(c) => c,
        Err(_) => {
            eprintln!("跳过：本机没有 MySQL");
            return;
        }
    };
    ensure_demo_orders(&conn).await;
    let dia = conn.dialect();
    let sql = dia.distinct_values("damao-test", "demo_orders", "customer", 100);
    assert!(sql.contains("GROUP BY"), "去重值应该用 GROUP BY: {sql}");
    assert!(sql.contains("`customer`"), "列名应被引用: {sql}");

    let (cols, rows) = conn.query_rows(&sql, 100).await.expect("查询去重值");
    assert_eq!(cols.len(), 1);
    assert!(!rows.is_empty(), "demo_orders.customer 应该有值");
    // 去重：不应有重复
    let mut seen = std::collections::HashSet::new();
    for r in &rows {
        let v = r.first().and_then(|c| c.as_text()).unwrap_or_default();
        assert!(seen.insert(v.clone()), "去重值里出现重复: {v}");
    }
}

#[tokio::test]
async fn distinct_values_limit_is_respected() {
    let d = driver_for(DbKind::Mysql).unwrap();
    let conn = match d.connect(&cfg()).await {
        Ok(c) => c,
        Err(_) => return,
    };
    ensure_demo_orders(&conn).await;
    let dia = conn.dialect();
    let sql = dia.distinct_values("damao-test", "demo_orders", "customer", 2);
    let (_, rows) = conn.query_rows(&sql, 2).await.expect("查询");
    assert!(rows.len() <= 2, "limit 2 却返回了 {} 行", rows.len());
}

#[tokio::test]
async fn structured_filter_sql_runs() {
    let d = driver_for(DbKind::Mysql).unwrap();
    let conn = match d.connect(&cfg()).await {
        Ok(c) => c,
        Err(_) => return,
    };
    ensure_demo_orders(&conn).await;
    let dia = conn.dialect();

    // 模拟前端 compileFilters 的产出
    let cases = [
        ("`customer` IN ('张伟', '李娜')", true),
        ("`amount` > 500", true),
        ("(`customer` IN ('张伟') OR `customer` IS NULL)", true),
        ("`customer` LIKE '%张%' ESCAPE '\\\\'", true),
        ("`memo` IS NOT NULL", true),
        ("`amount` BETWEEN 100 AND 500", true),
    ];

    for (cond, should_have_rows) in cases {
        let sql = format!(
            "SELECT * FROM {} WHERE {} LIMIT 5",
            dia.qualify("damao-test", "demo_orders"),
            cond
        );
        let r = conn.query_rows(&sql, 5).await;
        assert!(r.is_ok(), "条件 `{cond}` 执行失败: {:?}", r.err());
        if should_have_rows {
            let (_, rows) = r.unwrap();
            assert!(!rows.is_empty(), "条件 `{cond}` 应该匹配到数据");
        }
    }
}

#[tokio::test]
async fn like_escape_prevents_wildcard_injection() {
    let d = driver_for(DbKind::Mysql).unwrap();
    let conn = match d.connect(&cfg()).await {
        Ok(c) => c,
        Err(_) => return,
    };
    ensure_demo_orders(&conn).await;
    let dia = conn.dialect();
    // 用户输入 50% 时应该按字面量匹配，而不是「以 50 开头」
    // LIKE '%50\%%' ESCAPE '\'  —— 匹配「字面量 50%」
    let pattern = "%50\\%%";
    let sql = format!(
        "SELECT COUNT(*) FROM {} WHERE `order_no` LIKE '{pattern}' ESCAPE '\\\\'",
        dia.qualify("damao-test", "demo_orders")
    );
    let (_, rows) = conn
        .query_rows(&sql, 1)
        .await
        .expect("转义后的 LIKE 应能执行");
    let n = rows
        .first()
        .and_then(|r| r.first())
        .and_then(|c| c.as_text())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    // order_no 形如 SO20260001，不含字面量 "50%"，所以应该是 0
    assert_eq!(n, 0, "转义失效：% 被当成了通配符");
}

/// 高级筛选（AND/OR 嵌套）生成的 SQL 必须真能执行，且语义正确。
#[tokio::test]
async fn advanced_filter_nesting_runs() {
    let d = driver_for(DbKind::Mysql).unwrap();
    let conn = match d.connect(&cfg()).await {
        Ok(c) => c,
        Err(_) => return,
    };
    ensure_demo_orders(&conn).await;
    let dia = conn.dialect();
    let t = dia.qualify("damao-test", "demo_orders");

    // 前端 compileAdv 对下面这棵树的产出：
    //   AND(
    //     OR(customer='张伟', customer='李娜'),
    //     amount > 500,
    //     OR(paid=1, qty BETWEEN 4 AND 5)
    //   )
    let cond = "(((`customer` = '张伟' OR `customer` = '李娜') AND `amount` > 500 AND (`paid` = 1 OR `qty` BETWEEN 4 AND 5)))";

    // 1. 能执行
    let sql = format!("SELECT * FROM {t} WHERE {cond} LIMIT 100");
    let (_, rows) = conn
        .query_rows(&sql, 100)
        .await
        .expect("高级筛选 SQL 应能执行");

    // 2. 语义正确：逐行校验每个条件
    assert!(!rows.is_empty(), "这组条件应该能匹配到数据");
    for r in &rows {
        let get = |i: usize| r.get(i).and_then(|c| c.as_text()).unwrap_or_default();
        // 列顺序：id, order_no, customer, amount, qty, paid, memo, meta
        let customer = get(2);
        let amount: f64 = get(3).parse().unwrap_or(0.0);
        let qty: i64 = get(4).parse().unwrap_or(0);
        let paid: i64 = get(5).parse().unwrap_or(0);

        assert!(
            customer == "张伟" || customer == "李娜",
            "customer 不满足 OR 组: {customer}"
        );
        assert!(amount > 500.0, "amount 不满足: {amount}");
        assert!(
            paid == 1 || (4..=5).contains(&qty),
            "paid/qty 不满足: {paid}/{qty}"
        );
    }

    // 3. 对比：去掉外层括号后语义会变（证明括号是必要的）
    let wrong = "`customer` = '张伟' OR `customer` = '李娜' AND `amount` > 500 AND (`paid` = 1 OR `qty` BETWEEN 4 AND 5)";
    let sql2 = format!("SELECT * FROM {t} WHERE {wrong} LIMIT 200");
    let (_, rows2) = conn
        .query_rows(&sql2, 200)
        .await
        .expect("对照 SQL 应能执行");
    assert!(
        rows2.len() > rows.len(),
        "去掉括号后应该匹配更多行（OR 优先级被 AND 抢走），说明括号确实必要：{} vs {}",
        rows2.len(),
        rows.len()
    );
}

/// 空条件 / 空分组不应该生成非法 SQL。
#[tokio::test]
async fn advanced_filter_empty_is_noop() {
    let d = driver_for(DbKind::Mysql).unwrap();
    let conn = match d.connect(&cfg()).await {
        Ok(c) => c,
        Err(_) => return,
    };
    ensure_demo_orders(&conn).await;
    let dia = conn.dialect();
    let t = dia.qualify("damao-test", "demo_orders");
    // compileAdv 对空树返回空串，前端会直接不加 WHERE
    let sql = format!("SELECT * FROM {t} LIMIT 1");
    assert!(conn.query_rows(&sql, 1).await.is_ok());
}
