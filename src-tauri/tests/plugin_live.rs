//! 插件（外部命令数据源）：真实进程执行 + 输出解析。

use dbstudio_lib::plugin::{OutputFormat, PluginDef, query, test};

fn plugin(cmd: &str, output: OutputFormat) -> PluginDef {
    PluginDef {
        id: "t".into(),
        name: "test".into(),
        command: cmd.into(),
        test_command: None,
        output,
        timeout_secs: 10,
        csv_header: true,
    }
}

/// 用 node 输出固定 JSON，验证「命令 → 解析」整条链路
#[tokio::test]
async fn json_plugin_end_to_end() {
    if std::process::Command::new("node")
        .arg("-v")
        .output()
        .is_err()
    {
        eprintln!("跳过：没有 node");
        return;
    }
    let p = plugin(
        r#"node -e "process.stdout.write(JSON.stringify([{id:1,name:'a'},{id:2,name:'b'}]))""#,
        OutputFormat::Json,
    );
    let r = query(&p, "SELECT 1").await.expect("query");
    assert_eq!(r.columns.len(), 2);
    assert_eq!(r.columns[0].name, "id");
    assert_eq!(r.columns[0].type_name, "int");
    assert_eq!(r.rows.len(), 2);
    assert!(matches!(
        r.rows[1][0],
        dbstudio_lib::driver::CellValue::Int(2)
    ));
}

/// SQL 通过 {sql} 占位符传给命令
#[tokio::test]
async fn sql_passed_via_placeholder() {
    if std::process::Command::new("node")
        .arg("-v")
        .output()
        .is_err()
    {
        eprintln!("跳过：没有 node");
        return;
    }
    // 把收到的 SQL 原样回显成一行结果
    let p = plugin(
        r#"node -e "process.stdout.write(JSON.stringify([{echo:process.argv[1]}]))" {sql}"#,
        OutputFormat::Json,
    );
    let r = query(&p, "SELECT 42").await.expect("query");
    assert_eq!(r.rows.len(), 1);
    match &r.rows[0][0] {
        dbstudio_lib::driver::CellValue::Text(s) => assert_eq!(s, "SELECT 42"),
        other => panic!("期望 Text，实际 {other:?}"),
    }
}

/// 没有占位符时 SQL 走 stdin
#[tokio::test]
async fn sql_passed_via_stdin() {
    if std::process::Command::new("node")
        .arg("-v")
        .output()
        .is_err()
    {
        eprintln!("跳过：没有 node");
        return;
    }
    let p = plugin(
        r#"node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>process.stdout.write(JSON.stringify([{len:d.length}])))""#,
        OutputFormat::Json,
    );
    let r = query(&p, "SELECT 1").await.expect("query");
    assert!(matches!(
        r.rows[0][0],
        dbstudio_lib::driver::CellValue::Int(8)
    ));
}

/// CSV 输出
#[tokio::test]
async fn csv_plugin() {
    if std::process::Command::new("node")
        .arg("-v")
        .output()
        .is_err()
    {
        eprintln!("跳过：没有 node");
        return;
    }
    let p = plugin(
        r#"node -e "process.stdout.write('id,name\n1,alpha\n2,beta\n')""#,
        OutputFormat::Csv,
    );
    let r = query(&p, "SELECT 1").await.expect("query");
    assert_eq!(r.columns.len(), 2);
    assert_eq!(r.rows.len(), 2);
    assert!(matches!(
        r.rows[0][1],
        dbstudio_lib::driver::CellValue::Text(_)
    ));
}

/// 命令失败时给出可读错误
#[tokio::test]
async fn failing_command_reports_error() {
    if std::process::Command::new("node")
        .arg("-v")
        .output()
        .is_err()
    {
        eprintln!("跳过：没有 node");
        return;
    }
    let p = plugin(
        r#"node -e "console.error('boom');process.exit(3)""#,
        OutputFormat::Json,
    );
    let e = query(&p, "SELECT 1").await.unwrap_err();
    assert!(e.to_string().contains("boom"), "错误应包含 stderr：{e}");
}

/// 超时
#[tokio::test]
async fn timeout_is_enforced() {
    if std::process::Command::new("node")
        .arg("-v")
        .output()
        .is_err()
    {
        eprintln!("跳过：没有 node");
        return;
    }
    let mut p = plugin(r#"node -e "setTimeout(()=>{},5000)""#, OutputFormat::Json);
    p.timeout_secs = 1;
    let e = query(&p, "SELECT 1").await.unwrap_err();
    assert!(e.to_string().contains("超时"), "{e}");
}

/// test_command
#[tokio::test]
async fn test_command_returns_output() {
    if std::process::Command::new("node")
        .arg("-v")
        .output()
        .is_err()
    {
        eprintln!("跳过：没有 node");
        return;
    }
    let mut p = plugin("node -v", OutputFormat::Json);
    p.test_command = Some("node -v".into());
    let s = test(&p).await.expect("test");
    assert!(s.starts_with('v'), "应返回版本号：{s}");
}
