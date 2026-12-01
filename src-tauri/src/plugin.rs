//! 插件体系：用外部命令接入任意数据库 CLI。
//!
//! 设计取舍：不做动态库加载（需要 `unsafe` + 稳定 ABI，跨平台风险高），
//! 而是让用户声明一个**命令模板**，DB Studio 负责执行、解析、展示。
//!
//! 这样 ClickHouse / MongoDB / Redis / DuckDB 等只要有 CLI 就能接进来，
//! 而且完全不需要 `unsafe`，也不会因为插件崩溃拖垮主进程。
//!
//! 命令模板支持 `{sql}` 占位符；没有占位符时 SQL 走 stdin。
//! 输出支持 JSON（对象数组）与 CSV。

use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::driver::{CellValue, ColumnMeta};
use crate::error::{AppError, Result};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OutputFormat {
    Json,
    Csv,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginDef {
    pub id: String,
    pub name: String,
    /// 命令模板，如 `clickhouse-client --query {sql}`
    pub command: String,
    /// 可选：探测连通性 / 版本
    #[serde(default)]
    pub test_command: Option<String>,
    #[serde(default = "json")]
    pub output: OutputFormat,
    #[serde(default = "timeout")]
    pub timeout_secs: u64,
    /// 可选：CSV 是否有表头
    #[serde(default = "yes")]
    pub csv_header: bool,
}

fn json() -> OutputFormat {
    OutputFormat::Json
}
fn timeout() -> u64 {
    30
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginResult {
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<CellValue>>,
    pub elapsed_ms: u64,
    /// 命令的 stderr（有内容时前端提示）
    pub stderr: String,
}

// ---------------------------------------------------------------- 存储

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PluginFile {
    #[serde(default)]
    pub plugins: Vec<PluginDef>,
}

static PLUGIN_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn set_plugin_dir(dir: PathBuf) {
    let _ = PLUGIN_DIR.set(dir);
}

pub fn plugins_path() -> PathBuf {
    let dir = match PLUGIN_DIR.get() {
        Some(d) => d.clone(),
        None => dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("dbstudio"),
    };
    let _ = std::fs::create_dir_all(&dir);
    dir.join("plugins.json")
}

pub fn load() -> Vec<PluginDef> {
    match std::fs::read_to_string(plugins_path()) {
        Ok(s) => serde_json::from_str::<PluginFile>(&s)
            .map(|f| f.plugins)
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

pub fn save(plugins: &[PluginDef]) -> Result<()> {
    let json = serde_json::to_string_pretty(&PluginFile {
        plugins: plugins.to_vec(),
    })
    .map_err(|e| AppError::msg(format!("序列化插件失败：{e}")))?;
    std::fs::write(plugins_path(), json)
        .map_err(|e| AppError::msg(format!("写入插件文件失败：{e}")))?;
    Ok(())
}

// ---------------------------------------------------------------- 命令解析

/// 按 shell 风格拆分命令（支持单双引号），**不经过 shell**，避免注入
pub fn split_command(s: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut has_token = false;

    for c in s.chars() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                } else {
                    cur.push(c);
                }
            }
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    has_token = true;
                }
                c if c.is_whitespace() => {
                    if has_token || !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                        has_token = false;
                    }
                }
                _ => {
                    cur.push(c);
                    has_token = true;
                }
            },
        }
    }
    if quote.is_some() {
        return Err(AppError::msg("命令里的引号没有闭合"));
    }
    if has_token || !cur.is_empty() {
        out.push(cur);
    }
    if out.is_empty() {
        return Err(AppError::msg("命令为空"));
    }
    Ok(out)
}

/// 把 `{sql}` 替换成实际 SQL；没有占位符则返回 None（走 stdin）
fn substitute(args: &[String], sql: &str) -> Option<Vec<String>> {
    let mut found = false;
    let out: Vec<String> = args
        .iter()
        .map(|a| {
            if a.contains("{sql}") {
                found = true;
                a.replace("{sql}", sql)
            } else {
                a.clone()
            }
        })
        .collect();
    found.then_some(out)
}

// ---------------------------------------------------------------- 执行

async fn run_command(
    parts: &[String],
    stdin_data: Option<&str>,
    timeout_secs: u64,
) -> Result<(String, String)> {
    if parts.is_empty() {
        return Err(AppError::msg("命令为空"));
    }
    let mut cmd = Command::new(&parts[0]);
    cmd.kill_on_drop(true);
    cmd.args(&parts[1..])
        .stdin(if stdin_data.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        // 不弹出黑窗口
        #[allow(unused_imports)]
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::msg(format!("启动命令失败（{}）：{e}", parts[0])))?;

    if let Some(data) = stdin_data
        && let Some(mut si) = child.stdin.take()
    {
        let d = data.to_string();
        tokio::spawn(async move {
            let _ = si.write_all(d.as_bytes()).await;
            let _ = si.shutdown().await;
        });
    }

    let fut = child.wait_with_output();
    let out = tokio::time::timeout(Duration::from_secs(timeout_secs.max(1)), fut)
        .await
        .map_err(|_| AppError::msg(format!("命令超时（{timeout_secs}s）")))?
        .map_err(|e| AppError::msg(format!("命令执行失败：{e}")))?;

    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();

    if !out.status.success() && stdout.trim().is_empty() {
        return Err(AppError::msg(format!(
            "命令退出码 {:?}：{}",
            out.status.code(),
            stderr.trim()
        )));
    }
    Ok((stdout, stderr))
}

/// 探测插件是否可用，返回版本/输出摘要
pub async fn test(plugin: &PluginDef) -> Result<String> {
    let cmd = plugin.test_command.as_deref().unwrap_or(&plugin.command);
    let parts = split_command(cmd)?;
    let (stdout, stderr) = run_command(&parts, None, plugin.timeout_secs).await?;
    let text = if stdout.trim().is_empty() {
        stderr
    } else {
        stdout
    };
    Ok(text.trim().chars().take(200).collect())
}

/// 执行一条 SQL 并解析结果
pub async fn query(plugin: &PluginDef, sql: &str) -> Result<PluginResult> {
    let started = std::time::Instant::now();
    let parts = split_command(&plugin.command)?;

    let (stdout, stderr) = match substitute(&parts, sql) {
        Some(args) => run_command(&args, None, plugin.timeout_secs).await?,
        None => run_command(&parts, Some(sql), plugin.timeout_secs).await?,
    };

    let (columns, rows) = match plugin.output {
        OutputFormat::Json => parse_json_output(&stdout)?,
        OutputFormat::Csv => parse_csv_output(&stdout, plugin.csv_header)?,
    };

    Ok(PluginResult {
        columns,
        rows,
        elapsed_ms: started.elapsed().as_millis() as u64,
        stderr: stderr.trim().to_string(),
    })
}

// ---------------------------------------------------------------- 输出解析

fn infer_type(v: &serde_json::Value) -> &'static str {
    match v {
        serde_json::Value::Bool(_) => "bool",
        serde_json::Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                "int"
            } else {
                "double"
            }
        }
        serde_json::Value::Null => "text",
        _ => "text",
    }
}

fn json_to_cell(v: &serde_json::Value) -> CellValue {
    match v {
        serde_json::Value::Null => CellValue::Null,
        serde_json::Value::Bool(b) => CellValue::Text(b.to_string()),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                CellValue::Int(i)
            } else if let Some(u) = n.as_u64() {
                CellValue::UInt(u)
            } else {
                CellValue::Float(n.as_f64().unwrap_or(0.0))
            }
        }
        serde_json::Value::String(s) => CellValue::Text(s.clone()),
        other => CellValue::Text(other.to_string()),
    }
}

/// 解析 JSON：`[{...}]`、`{...}`、或每行一个 JSON 对象（NDJSON）
pub fn parse_json_output(text: &str) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }

    let items: Vec<serde_json::Value> =
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
            match v {
                serde_json::Value::Array(a) => a,
                obj @ serde_json::Value::Object(_) => vec![obj],
                _ => return Err(AppError::msg("JSON 顶层必须是对象或对象数组")),
            }
        } else {
            // NDJSON：逐行解析
            let mut out = Vec::new();
            for line in trimmed.lines() {
                let l = line.trim();
                if l.is_empty() {
                    continue;
                }
                let v: serde_json::Value = serde_json::from_str(l)
                    .map_err(|e| AppError::msg(format!("JSON 解析失败：{e}")))?;
                out.push(v);
            }
            out
        };

    // 列：所有对象键的并集，保持首次出现顺序
    let mut names: Vec<String> = Vec::new();
    for it in &items {
        if let serde_json::Value::Object(m) = it {
            for k in m.keys() {
                if !names.contains(k) {
                    names.push(k.clone());
                }
            }
        }
    }

    // 类型：取第一个非 null 值的类型
    let columns: Vec<ColumnMeta> = names
        .iter()
        .map(|n| {
            let ty = items
                .iter()
                .filter_map(|it| it.get(n))
                .find(|v| !v.is_null())
                .map(infer_type)
                .unwrap_or("text");
            ColumnMeta {
                name: n.clone(),
                type_name: ty.to_string(),
                nullable: true,
            }
        })
        .collect();

    let rows: Vec<Vec<CellValue>> = items
        .iter()
        .map(|it| {
            names
                .iter()
                .map(|n| it.get(n).map(json_to_cell).unwrap_or(CellValue::Null))
                .collect()
        })
        .collect();

    Ok((columns, rows))
}

/// 解析 CSV 输出（复用导入模块的解析器）
pub fn parse_csv_output(
    text: &str,
    has_header: bool,
) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
    let (header, rows) = crate::import::parse_csv(text, ',', has_header);
    if header.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }

    // 类型推断：整列都能解析成数字就当数值
    let columns: Vec<ColumnMeta> = header
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let all_num = !rows.is_empty()
                && rows.iter().all(|r| {
                    let v = r.get(i).map(|s| s.trim()).unwrap_or("");
                    v.is_empty() || v.parse::<f64>().is_ok()
                });
            ColumnMeta {
                name: n.clone(),
                type_name: if all_num { "double" } else { "text" }.into(),
                nullable: true,
            }
        })
        .collect();

    let cells: Vec<Vec<CellValue>> = rows
        .iter()
        .map(|r| {
            (0..header.len())
                .map(|i| {
                    let raw = r.get(i).map(|s| s.as_str()).unwrap_or("");
                    if raw.is_empty() {
                        return CellValue::Null;
                    }
                    if columns[i].type_name == "double"
                        && let Ok(n) = raw.trim().parse::<f64>()
                    {
                        return CellValue::Float(n);
                    }
                    CellValue::Text(raw.to_string())
                })
                .collect()
        })
        .collect();

    Ok((columns, cells))
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_simple() {
        assert_eq!(
            split_command("clickhouse-client --query {sql}").unwrap(),
            vec!["clickhouse-client", "--query", "{sql}"]
        );
    }

    #[test]
    fn split_with_quotes() {
        assert_eq!(
            split_command(r#"psql -c "{sql}" --db 'my db'"#).unwrap(),
            vec!["psql", "-c", "{sql}", "--db", "my db"]
        );
    }

    #[test]
    fn split_rejects_unbalanced_quote() {
        assert!(split_command("psql -c \"{sql}").is_err());
    }

    #[test]
    fn split_rejects_empty() {
        assert!(split_command("   ").is_err());
    }

    #[test]
    fn substitute_finds_placeholder() {
        let args = vec![
            "cli".to_string(),
            "--query".to_string(),
            "{sql}".to_string(),
        ];
        let out = substitute(&args, "SELECT 1").unwrap();
        assert_eq!(out[2], "SELECT 1");
    }

    #[test]
    fn substitute_none_when_no_placeholder() {
        let args = vec!["cli".to_string()];
        assert!(substitute(&args, "SELECT 1").is_none());
    }

    #[test]
    fn parse_json_array() {
        let (cols, rows) = parse_json_output(r#"[{"a":1,"b":"x"},{"a":2,"c":true}]"#).unwrap();
        assert_eq!(
            cols.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            vec!["a", "b", "c"]
        );
        assert_eq!(cols[0].type_name, "int");
        assert_eq!(cols[2].type_name, "bool");
        assert_eq!(rows.len(), 2);
        assert!(matches!(rows[0][2], CellValue::Null));
    }

    #[test]
    fn parse_json_ndjson() {
        let text = "{\"a\":1}\n{\"a\":2}\n";
        let (cols, rows) = parse_json_output(text).unwrap();
        assert_eq!(cols.len(), 1);
        assert_eq!(rows.len(), 2);
        assert!(matches!(rows[1][0], CellValue::Int(2)));
    }

    #[test]
    fn parse_json_empty() {
        let (c, r) = parse_json_output("  ").unwrap();
        assert!(c.is_empty() && r.is_empty());
    }

    #[test]
    fn parse_json_rejects_scalar() {
        assert!(parse_json_output("42").is_err());
    }

    #[test]
    fn parse_csv_with_types() {
        let (cols, rows) = parse_csv_output("id,name\n1,a\n2,b\n", true).unwrap();
        assert_eq!(cols[0].type_name, "double");
        assert_eq!(cols[1].type_name, "text");
        assert!(matches!(rows[0][0], CellValue::Float(1.0)));
        assert!(matches!(rows[0][1], CellValue::Text(_)));
    }

    #[test]
    fn parse_csv_empty_cell_is_null() {
        let (_, rows) = parse_csv_output("a,b\n1,\n", true).unwrap();
        assert!(matches!(rows[0][1], CellValue::Null));
    }

    #[test]
    fn parse_csv_no_header() {
        let (cols, rows) = parse_csv_output("1,2\n3,4\n", false).unwrap();
        assert_eq!(cols[0].name, "col1");
        assert_eq!(rows.len(), 2);
    }
}
