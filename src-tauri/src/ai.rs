//! AI 助手（对齐 Navicat 17 第 9 章）。
//!
//! 设计要点：
//! - **后端只负责"把消息发出去、把文本拿回来"**。提示词组装放在纯函数里，
//!   可以单测；HTTP 调用只做协议适配。
//! - **API Key 存系统密钥库**，元数据库里只有 `keyring:v1` 标记。
//!   和连接密码同一套机制，SQLite 被拷走也拿不到 key。
//! - **三类后端**：OpenAI 兼容（含 DeepSeek / Moonshot / 智谱 / 通义 / SiliconFlow）、
//!   Anthropic、Ollama（本地）。前两类走 HTTPS，Ollama 走本机 HTTP。
//! - **报错带响应体**。模型服务返回 4xx 时，body 里通常有明确原因
//!   （模型名写错、额度用完），只回状态码等于让用户猜。

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::crypto;
use crate::error::{AppError, Result};
use crate::store::Store;

/// 密钥库里的条目 id
const KEY_ID: &str = "ai.api_key";
/// 配置在 ui_state 里的键
const STATE_KEY: &str = "ai.config";

// ---------------------------------------------------------------- 配置

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiConfig {
    /// openai | anthropic | ollama
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub max_tokens: u32,
    pub temperature: f32,
    /// 只读：密钥库里有没有 key（不返回 key 本身）
    #[serde(default)]
    pub has_key: bool,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            provider: "openai".into(),
            base_url: "https://api.openai.com/v1".into(),
            model: "gpt-4o-mini".into(),
            max_tokens: 2048,
            temperature: 0.2,
            has_key: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct AiConfigInput {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub temperature: Option<f32>,
    /// 明文 key。空 / 缺省 = 保留原 key
    #[serde(default)]
    pub api_key: Option<String>,
    /// 显式清除已保存的 key
    #[serde(default)]
    pub clear_key: bool,
}

/// 常见服务商的默认地址，前端下拉用
pub fn provider_presets() -> Vec<(String, String, String)> {
    vec![
        (
            "openai".into(),
            "OpenAI".into(),
            "https://api.openai.com/v1".into(),
        ),
        (
            "deepseek".into(),
            "DeepSeek".into(),
            "https://api.deepseek.com/v1".into(),
        ),
        (
            "moonshot".into(),
            "Moonshot".into(),
            "https://api.moonshot.cn/v1".into(),
        ),
        (
            "zhipu".into(),
            "智谱 GLM".into(),
            "https://open.bigmodel.cn/api/paas/v4".into(),
        ),
        (
            "qwen".into(),
            "通义千问".into(),
            "https://dashscope.aliyuncs.com/compatible-mode/v1".into(),
        ),
        (
            "siliconflow".into(),
            "SiliconFlow".into(),
            "https://api.siliconflow.cn/v1".into(),
        ),
        (
            "anthropic".into(),
            "Anthropic".into(),
            "https://api.anthropic.com/v1".into(),
        ),
        (
            "ollama".into(),
            "Ollama（本地）".into(),
            "http://127.0.0.1:11434".into(),
        ),
    ]
}

/// 归一化 provider：未知值一律当 openai 兼容协议处理
pub fn normalize_provider(p: &str) -> &'static str {
    match p.trim().to_ascii_lowercase().as_str() {
        "anthropic" | "claude" => "anthropic",
        "ollama" => "ollama",
        _ => "openai",
    }
}

fn clamp_tokens(v: Option<u32>) -> u32 {
    v.unwrap_or(2048).clamp(64, 32_000)
}

fn clamp_temp(v: Option<f32>) -> f32 {
    let t = v.unwrap_or(0.2);
    if t.is_finite() {
        t.clamp(0.0, 2.0)
    } else {
        0.2
    }
}

/// 去掉末尾斜杠，避免拼出 `//chat/completions`
fn trim_base(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

// ---------------------------------------------------------------- 提示词

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    /// system | user | assistant
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AiContext {
    /// mysql / postgres / sqlite / mariadb
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub database: String,
    /// `表名 -> 列名`，用于让模型知道真实结构
    #[serde(default)]
    pub schema: Vec<(String, Vec<String>)>,
    /// 当前编辑器里的 SQL
    #[serde(default)]
    pub sql: String,
    /// 上一次执行的报错
    #[serde(default)]
    pub error: String,
}

/// 组装系统提示词。
///
/// 原则：
/// - 明确方言，避免模型给出 MySQL 语法却用在 PG 上
/// - 只喂**结构**不喂数据，避免把业务数据发到第三方
/// - 要求只输出 SQL 时不要加解释（前端要直接塞进编辑器）
pub fn build_system_prompt(ctx: &AiContext) -> String {
    let dialect = match ctx.kind.as_str() {
        "postgres" => "PostgreSQL",
        "sqlite" => "SQLite",
        "mariadb" => "MariaDB",
        "mysql" => "MySQL",
        _ => "SQL",
    };
    let mut p = format!(
        "你是 DB Studio 内置的 SQL 助手，服务于 {dialect} 数据库。\n\
         规则：\n\
         1. 只使用 {dialect} 支持的语法和函数，不要混用其他方言。\n\
         2. 用户要求「只给 SQL」时，只输出一条可直接执行的 SQL，不要解释、不要 Markdown 代码块围栏。\n\
         3. 不确定表结构时先说明假设，不要编造列名。\n\
         4. 涉及 DELETE / UPDATE / DROP 时提醒风险，并优先给出带 WHERE 的版本。\n"
    );
    if !ctx.database.is_empty() {
        p.push_str(&format!("当前数据库：{}\n", ctx.database));
    }
    if !ctx.schema.is_empty() {
        p.push_str("已知表结构（只含结构，不含数据）：\n");
        for (t, cols) in ctx.schema.iter().take(60) {
            p.push_str(&format!("- {t}({})\n", cols.join(", ")));
        }
    }
    if !ctx.sql.trim().is_empty() {
        p.push_str(&format!(
            "当前编辑器中的 SQL：\n```sql\n{}\n```\n",
            ctx.sql.trim()
        ));
    }
    if !ctx.error.trim().is_empty() {
        p.push_str(&format!("上一次执行的报错：\n{}\n", ctx.error.trim()));
    }
    p
}

/// 快捷动作的固定用户消息
pub fn quick_prompt(action: &str) -> &'static str {
    match action {
        "explain" => "逐段解释上面这段 SQL 在做什么，指出可能的性能问题。",
        "optimize" => "给出这段 SQL 的优化版本，并说明为什么更快。只输出优化后的 SQL 和要点。",
        "fix" => "根据报错修复这段 SQL，只输出修复后的 SQL。",
        "comment" => "给这段 SQL 加行内注释，保持逻辑不变。",
        "format" => "把这段 SQL 重排成易读的格式，保持语义不变。",
        _ => "请根据当前上下文回答。",
    }
}

// ---------------------------------------------------------------- 持久化

/// 用前端草稿构造一份配置（不落盘、不动密钥库）。
///
/// 「测试连接」必须测**当前表单**而不是已保存的配置 —— 否则用户填了新 key
/// 点测试，测的还是旧 key，得到的结果毫无意义。
pub fn config_from_input(input: &AiConfigInput) -> AiConfig {
    AiConfig {
        provider: normalize_provider(&input.provider).to_string(),
        base_url: trim_base(&input.base_url),
        model: input.model.trim().to_string(),
        max_tokens: clamp_tokens(input.max_tokens),
        temperature: clamp_temp(input.temperature),
        has_key: false,
    }
}

pub fn load_config(store: &Store) -> AiConfig {
    let mut cfg = store
        .get_ui_state(STATE_KEY)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<AiConfig>(&s).ok())
        .unwrap_or_default();
    cfg.has_key = has_key();
    cfg
}

pub fn save_config(store: &Store, input: AiConfigInput) -> Result<AiConfig> {
    let provider = normalize_provider(&input.provider).to_string();
    let base_url = trim_base(&input.base_url);
    if base_url.is_empty() {
        return Err(AppError::BadInput("接口地址不能为空".into()));
    }
    if !base_url.starts_with("http://") && !base_url.starts_with("https://") {
        return Err(AppError::BadInput(
            "接口地址必须以 http:// 或 https:// 开头".into(),
        ));
    }
    let model = input.model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::BadInput("模型名不能为空".into()));
    }

    if input.clear_key {
        crypto::forget(KEY_ID);
    } else if let Some(k) = input.api_key.as_deref() {
        let k = k.trim();
        if !k.is_empty() {
            crypto::seal(KEY_ID, k)?;
        }
    }

    let cfg = AiConfig {
        provider,
        base_url,
        model,
        max_tokens: clamp_tokens(input.max_tokens),
        temperature: clamp_temp(input.temperature),
        has_key: has_key(),
    };
    let json = serde_json::to_string(&cfg).map_err(|e| AppError::msg(e.to_string()))?;
    store.set_ui_state(STATE_KEY, &json)?;
    Ok(cfg)
}

fn has_key() -> bool {
    crypto::open(KEY_ID, "keyring:v1")
        .map(|k| !k.is_empty())
        .unwrap_or(false)
}

fn read_key() -> Result<String> {
    let k = crypto::open(KEY_ID, "keyring:v1")?;
    if k.is_empty() {
        return Err(AppError::BadInput(
            "还没配置 API Key（工具 → AI 助手 → 设置）".into(),
        ));
    }
    Ok(k)
}

// ---------------------------------------------------------------- HTTP

/// 一次对话的结果
#[derive(Debug, Clone, Serialize)]
pub struct AiReply {
    pub text: String,
    pub model: String,
    pub elapsed_ms: u64,
    /// 服务端返回的 token 用量（拿不到就是 None）
    pub usage: Option<(u32, u32)>,
}

fn client() -> Result<reqwest::Client> {
    // reqwest 用的是 `rustls-no-provider`（避免把 aws-lc 的 cmake/nasm 拖进来），
    // 所以必须显式装一个 crypto provider，否则 build() 直接 panic。
    // 这里装一次是幂等的：已经装过会返回 Err，忽略即可。
    // 放在这里而不是只放在 main 里，是为了让本模块不依赖调用方的初始化顺序。
    let _ = rustls::crypto::ring::default_provider().install_default();

    reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .user_agent(concat!("DBStudio/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::msg(format!("HTTP 客户端初始化失败：{e}")))
}

/// 一次调用失败的原因。区分「值得重试」和「重试也没用」。
#[derive(Debug)]
enum CallError {
    /// 服务端返回了非 2xx
    Http {
        status: u16,
        /// 从响应体里抠出来的可读消息
        message: String,
        /// 原始响应体（截断），排查用
        raw: String,
    },
    /// 网络层失败：超时、连接断开、DNS 失败
    Transport(String),
    /// 响应不是预期的 JSON 结构
    Protocol(String),
}

impl CallError {
    /// 瞬时错误值得重试：限流、过载、网关抖动、超时
    fn retryable(&self) -> bool {
        match self {
            CallError::Http { status, .. } => {
                matches!(status, 408 | 425 | 429 | 500 | 502 | 503 | 504)
            }
            CallError::Transport(_) => true,
            CallError::Protocol(_) => false,
        }
    }
}

/// 从各家五花八门的错误体里抠出人能看懂的那句话。
///
/// 见过的形状：
/// - OpenAI：`{"error":{"message":"...","type":"..."}}`
/// - Anthropic：`{"error":{"type":"...","message":"..."}}`
/// - DeepSeek：`{"error":{"code":"qos_admission_timeout","message":"..."}}`
/// - 网关：`{"message":"..."}` 或纯文本
fn extract_message(body: &str) -> String {
    let trimmed = body.trim();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        for ptr in [
            "/error/message",
            "/message",
            "/error/code",
            "/code",
            "/error",
        ] {
            if let Some(s) = v.pointer(ptr).and_then(|x| x.as_str())
                && !s.trim().is_empty()
            {
                return s.trim().to_string();
            }
        }
    }
    trimmed.chars().take(400).collect()
}

/// 把状态码翻译成「用户该干什么」
fn status_hint(status: u16) -> &'static str {
    match status {
        400 => "请求格式不对，可能是模型名或参数不被支持",
        401 | 403 => "API Key 无效、已过期，或没有该模型的权限",
        404 => "接口地址或模型名不对，检查「设置」里的地址和模型",
        413 => "请求内容太长，试试缩短 SQL 或减少表结构",
        429 => "请求太频繁或额度已用完",
        500 | 502 | 503 | 504 => "模型服务暂时不可用（过载或排队已满）",
        _ => "",
    }
}

/// 组装最终给用户看的错误文本
fn humanize(e: &CallError) -> String {
    match e {
        CallError::Http {
            status,
            message,
            raw,
        } => {
            let hint = status_hint(*status);
            let mut out = if hint.is_empty() {
                format!("模型服务返回 {status}")
            } else {
                format!("{hint}（{status}）")
            };
            if !message.is_empty() {
                out.push_str(&format!("：{message}"));
            }
            // 消息和原始体差别很大时，把原始体附在后面方便排查
            if !raw.is_empty() && !raw.contains(message.as_str()) {
                out.push_str(&format!(
                    "
原始响应：{raw}"
                ));
            }
            out
        }
        CallError::Transport(m) => format!("网络请求失败：{m}"),
        CallError::Protocol(m) => format!("响应格式不符合预期：{m}"),
    }
}

/// 把 reqwest 的响应转成 CallError（非 2xx 时）
async fn read_error(resp: reqwest::Response) -> CallError {
    let status = resp.status().as_u16();
    let body = resp.text().await.unwrap_or_default();
    let raw: String = body.trim().chars().take(600).collect();
    CallError::Http {
        status,
        message: extract_message(&body),
        raw,
    }
}

/// 网络层错误 -> CallError
fn transport_err(e: reqwest::Error) -> CallError {
    if e.is_timeout() {
        CallError::Transport("请求超时".into())
    } else if e.is_connect() {
        CallError::Transport(format!("连不上接口地址：{e}"))
    } else {
        CallError::Transport(e.to_string())
    }
}

/// 重试间隔：400ms / 800ms / 1600ms
fn backoff(attempt: u32) -> Duration {
    Duration::from_millis(400 * 2u64.pow(attempt.saturating_sub(1)))
}

/// 最多尝试几次（含首次）
const MAX_ATTEMPTS: u32 = 3;

/// 发一次对话（key 从系统密钥库读）
pub async fn chat(cfg: &AiConfig, messages: &[ChatMessage]) -> Result<AiReply> {
    chat_with_key(cfg, None, messages).await
}

/// 发一次对话。`explicit_key` 用于「测试连接」时验证还没保存的新 key。
pub async fn chat_with_key(
    cfg: &AiConfig,
    explicit_key: Option<&str>,
    messages: &[ChatMessage],
) -> Result<AiReply> {
    let started = std::time::Instant::now();
    let provider = normalize_provider(&cfg.provider);
    let base = trim_base(&cfg.base_url);

    // Ollama 本地不需要 key
    let key = if provider == "ollama" {
        String::new()
    } else {
        match explicit_key.map(str::trim).filter(|k| !k.is_empty()) {
            Some(k) => k.to_string(),
            None => read_key()?,
        }
    };

    let cli = client()?;

    // 瞬时错误（429 限流 / 503 队列满 / 超时）自动重试，指数退避。
    // 模型服务的 503 大多是一过性的排队超时，直接甩给用户体验很差。
    let mut attempt = 0u32;
    let (text, usage) = loop {
        attempt += 1;
        let r = match provider {
            "anthropic" => call_anthropic(&cli, &base, &key, cfg, messages).await,
            "ollama" => call_ollama(&cli, &base, cfg, messages).await,
            _ => call_openai(&cli, &base, &key, cfg, messages).await,
        };
        match r {
            Ok(v) => break v,
            Err(e) if e.retryable() && attempt < MAX_ATTEMPTS => {
                tracing::warn!("AI 调用失败（第 {attempt} 次），准备重试：{}", humanize(&e));
                tokio::time::sleep(backoff(attempt)).await;
            }
            Err(e) => {
                let mut msg = humanize(&e);
                if attempt > 1 {
                    msg.push_str(&format!(
                        "
已重试 {} 次仍失败",
                        attempt - 1
                    ));
                }
                return Err(AppError::msg(msg));
            }
        }
    };

    Ok(AiReply {
        text,
        model: cfg.model.clone(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        usage,
    })
}

async fn call_openai(
    cli: &reqwest::Client,
    base: &str,
    key: &str,
    cfg: &AiConfig,
    messages: &[ChatMessage],
) -> std::result::Result<(String, Option<(u32, u32)>), CallError> {
    let body = serde_json::json!({
        "model": cfg.model,
        "messages": messages,
        "max_tokens": cfg.max_tokens,
        "temperature": cfg.temperature,
        "stream": false,
    });
    let resp = cli
        .post(format!("{base}/chat/completions"))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .map_err(transport_err)?;
    if !resp.status().is_success() {
        return Err(read_error(resp).await);
    }
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| CallError::Protocol(format!("响应不是合法 JSON：{e}")))?;
    let text = v["choices"][0]["message"]["content"]
        .as_str()
        .ok_or_else(|| CallError::Protocol(format!("响应里没有 choices[0].message.content：{v}")))?
        .to_string();
    let usage = usage_of(&v);
    Ok((text, usage))
}

async fn call_anthropic(
    cli: &reqwest::Client,
    base: &str,
    key: &str,
    cfg: &AiConfig,
    messages: &[ChatMessage],
) -> std::result::Result<(String, Option<(u32, u32)>), CallError> {
    // Anthropic 的 system 是顶层字段，不能放在 messages 里
    let system: String = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.clone())
        .collect::<Vec<_>>()
        .join("\n\n");
    let rest: Vec<&ChatMessage> = messages.iter().filter(|m| m.role != "system").collect();

    let mut body = serde_json::json!({
        "model": cfg.model,
        "max_tokens": cfg.max_tokens,
        "temperature": cfg.temperature,
        "messages": rest,
    });
    if !system.is_empty() {
        body["system"] = serde_json::Value::String(system);
    }

    let resp = cli
        .post(format!("{base}/messages"))
        .header("x-api-key", key)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(transport_err)?;
    if !resp.status().is_success() {
        return Err(read_error(resp).await);
    }
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| CallError::Protocol(format!("响应不是合法 JSON：{e}")))?;
    let text = v["content"][0]["text"]
        .as_str()
        .ok_or_else(|| CallError::Protocol(format!("响应里没有 content[0].text：{v}")))?
        .to_string();
    let usage = usage_of(&v);
    Ok((text, usage))
}

async fn call_ollama(
    cli: &reqwest::Client,
    base: &str,
    cfg: &AiConfig,
    messages: &[ChatMessage],
) -> std::result::Result<(String, Option<(u32, u32)>), CallError> {
    let body = serde_json::json!({
        "model": cfg.model,
        "messages": messages,
        "stream": false,
        "options": { "temperature": cfg.temperature, "num_predict": cfg.max_tokens },
    });
    let resp = cli
        .post(format!("{base}/api/chat"))
        .json(&body)
        .send()
        .await
        .map_err(transport_err)?;
    if !resp.status().is_success() {
        return Err(read_error(resp).await);
    }
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| CallError::Protocol(format!("响应不是合法 JSON：{e}")))?;
    let text = v["message"]["content"]
        .as_str()
        .ok_or_else(|| CallError::Protocol(format!("响应里没有 message.content：{v}")))?
        .to_string();
    let usage = usage_of(&v);
    Ok((text, usage))
}

/// 兼容三种用量字段：
/// - OpenAI：`usage.prompt_tokens` / `usage.completion_tokens`
/// - Anthropic：`usage.input_tokens` / `usage.output_tokens`
/// - Ollama：`prompt_eval_count` / `eval_count`（顶层）
fn usage_of(v: &serde_json::Value) -> Option<(u32, u32)> {
    let pick = |keys: &[&str]| -> Option<u32> {
        for k in keys {
            if let Some(n) = v["usage"][*k].as_u64().or_else(|| v[*k].as_u64()) {
                return Some(n as u32);
            }
        }
        None
    };
    let input = pick(&["prompt_tokens", "input_tokens", "prompt_eval_count"])?;
    let output = pick(&["completion_tokens", "output_tokens", "eval_count"])?;
    Some((input, output))
}

/// 连通性测试：发一条最短的消息，验证地址 / key / 模型名都对。
/// `explicit_key` 有值时用它，否则读密钥库。
pub async fn test(cfg: &AiConfig, explicit_key: Option<&str>) -> Result<String> {
    let msgs = vec![ChatMessage {
        role: "user".into(),
        content: "回复两个字：可用".into(),
    }];
    let r = chat_with_key(cfg, explicit_key, &msgs).await?;
    Ok(format!(
        "{} · {} ms · {}",
        r.model,
        r.elapsed_ms,
        r.text.trim().chars().take(40).collect::<String>()
    ))
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_normalization() {
        assert_eq!(normalize_provider("openai"), "openai");
        assert_eq!(normalize_provider("DeepSeek"), "openai");
        assert_eq!(normalize_provider("claude"), "anthropic");
        assert_eq!(normalize_provider("Anthropic"), "anthropic");
        assert_eq!(normalize_provider("ollama"), "ollama");
        assert_eq!(normalize_provider(""), "openai");
        assert_eq!(normalize_provider("  未知  "), "openai");
    }

    #[test]
    fn base_url_trimming() {
        assert_eq!(trim_base("https://a.com/v1/"), "https://a.com/v1");
        assert_eq!(trim_base("https://a.com/v1"), "https://a.com/v1");
        assert_eq!(trim_base("  https://a.com/v1///  "), "https://a.com/v1");
    }

    #[test]
    fn token_and_temperature_clamped() {
        assert_eq!(clamp_tokens(None), 2048);
        assert_eq!(clamp_tokens(Some(1)), 64);
        assert_eq!(clamp_tokens(Some(999_999)), 32_000);
        assert_eq!(clamp_temp(None), 0.2);
        assert_eq!(clamp_temp(Some(-1.0)), 0.0);
        assert_eq!(clamp_temp(Some(9.0)), 2.0);
        assert_eq!(clamp_temp(Some(f32::NAN)), 0.2);
    }

    #[test]
    fn system_prompt_mentions_dialect() {
        let p = build_system_prompt(&AiContext {
            kind: "postgres".into(),
            ..Default::default()
        });
        assert!(p.contains("PostgreSQL"));
        assert!(!p.contains("MySQL"));
    }

    #[test]
    fn system_prompt_includes_schema_and_sql() {
        let p = build_system_prompt(&AiContext {
            kind: "mysql".into(),
            database: "shop".into(),
            schema: vec![("orders".into(), vec!["id".into(), "amount".into()])],
            sql: "SELECT 1".into(),
            error: "Unknown column".into(),
        });
        assert!(p.contains("当前数据库：shop"));
        assert!(p.contains("orders(id, amount)"));
        assert!(p.contains("SELECT 1"));
        assert!(p.contains("Unknown column"));
    }

    #[test]
    fn system_prompt_empty_context_is_still_valid() {
        let p = build_system_prompt(&AiContext::default());
        assert!(p.contains("SQL 助手"));
        assert!(!p.contains("当前数据库"));
        assert!(!p.contains("已知表结构"));
    }

    #[test]
    fn system_prompt_caps_schema_size() {
        let schema: Vec<(String, Vec<String>)> = (0..200)
            .map(|i| (format!("t{i}"), vec!["c".into()]))
            .collect();
        let p = build_system_prompt(&AiContext {
            schema,
            ..Default::default()
        });
        // 最多 60 张表，避免提示词无限膨胀
        assert!(p.contains("t59("));
        assert!(!p.contains("t60("));
    }

    #[test]
    fn quick_prompts_are_stable() {
        assert!(quick_prompt("explain").contains("解释"));
        assert!(quick_prompt("fix").contains("修复"));
        assert!(quick_prompt("unknown").contains("上下文"));
    }

    #[test]
    fn usage_parses_openai_shape() {
        let v = serde_json::json!({"usage": {"prompt_tokens": 12, "completion_tokens": 34}});
        assert_eq!(usage_of(&v), Some((12, 34)));
    }

    #[test]
    fn usage_parses_ollama_shape() {
        let v = serde_json::json!({"prompt_eval_count": 7, "eval_count": 9});
        assert_eq!(usage_of(&v), Some((7, 9)));
    }

    #[test]
    fn usage_parses_anthropic_shape() {
        // Anthropic 用的是 input_tokens / output_tokens，不是 prompt/completion
        let v = serde_json::json!({"usage": {"input_tokens": 21, "output_tokens": 43}});
        assert_eq!(usage_of(&v), Some((21, 43)));
    }

    #[test]
    fn usage_missing_is_none() {
        assert_eq!(usage_of(&serde_json::json!({})), None);
        assert_eq!(
            usage_of(&serde_json::json!({"usage": {"prompt_tokens": 1}})),
            None
        );
    }

    #[test]
    fn presets_are_unique_and_https() {
        let presets = provider_presets();
        let mut names: Vec<&str> = presets.iter().map(|p| p.0.as_str()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), presets.len());
        for (id, _, url) in &presets {
            if id == "ollama" {
                assert!(url.starts_with("http://"), "Ollama 是本地 HTTP");
            } else {
                assert!(url.starts_with("https://"), "{id} 应该走 HTTPS");
            }
        }
    }

    #[test]
    fn config_from_input_normalizes() {
        let c = config_from_input(&AiConfigInput {
            provider: "DeepSeek".into(),
            base_url: "  https://api.deepseek.com/v1/  ".into(),
            model: "  deepseek-chat  ".into(),
            max_tokens: Some(1),
            temperature: Some(9.0),
            api_key: None,
            clear_key: false,
        });
        assert_eq!(c.provider, "openai"); // DeepSeek 走 OpenAI 兼容协议
        assert_eq!(c.base_url, "https://api.deepseek.com/v1");
        assert_eq!(c.model, "deepseek-chat");
        assert_eq!(c.max_tokens, 64);
        assert_eq!(c.temperature, 2.0);
        assert!(!c.has_key);
    }

    // ---------------------------------------------------------- 端到端

    /// 起一个最小 HTTP 服务器，模拟 OpenAI 兼容接口。
    ///
    /// 用**阻塞线程 + std::net** 而不是 tokio 任务：`#[tokio::test]` 默认是
    /// current-thread 运行时，异步 accept 和客户端请求在同一线程上互相等待，
    /// 容易出现「连接建立了但读不到数据」的假死。阻塞线程完全独立，稳定得多。
    fn fake_server(
        status: &'static str,
        body: &'static str,
        expect_auth: Option<&'static str>,
    ) -> u16 {
        use std::io::{BufRead, BufReader, Read, Write};

        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (s, _) = l.accept().unwrap();
            let mut reader = BufReader::new(s.try_clone().unwrap());

            // 请求行 + 头，读到空行为止
            let mut head = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    return;
                }
                if line == "\r\n" {
                    break;
                }
                head.push_str(&line);
            }
            let lower = head.to_lowercase();
            assert!(lower.starts_with("post "), "should be POST: {head}");
            if let Some(a) = expect_auth {
                assert!(
                    lower.contains(&a.to_lowercase()),
                    "missing auth {a}: {head}"
                );
            }

            // body 按 Content-Length 读干净，否则关闭时对端会收到 RST
            let len = lower
                .lines()
                .find_map(|l| l.strip_prefix("content-length:"))
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if len > 0 {
                let mut body_buf = vec![0u8; len];
                let _ = reader.read_exact(&mut body_buf);
            }

            let mut w = s;
            let resp = format!(
                "{status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = w.write_all(resp.as_bytes());
            let _ = w.flush();
        });
        port
    }

    /// 按顺序返回一串响应，用来测重试
    fn fake_server_seq(responses: Vec<(&'static str, &'static str)>) -> u16 {
        use std::io::{BufRead, BufReader, Read, Write};

        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for (status, body) in responses {
                let Ok((s, _)) = l.accept() else { return };
                let mut reader = BufReader::new(s.try_clone().unwrap());
                let mut head = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 {
                        break;
                    }
                    if line == "\r\n" {
                        break;
                    }
                    head.push_str(&line);
                }
                let lower = head.to_lowercase();
                let len = lower
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                if len > 0 {
                    let mut b = vec![0u8; len];
                    let _ = reader.read_exact(&mut b);
                }
                let mut w = s;
                let resp = format!(
                    "{status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = w.write_all(resp.as_bytes());
                let _ = w.flush();
            }
        });
        port
    }

    fn cfg_for(port: u16, provider: &str) -> AiConfig {
        AiConfig {
            provider: provider.into(),
            base_url: format!("http://127.0.0.1:{port}"),
            model: "test-model".into(),
            max_tokens: 128,
            temperature: 0.0,
            has_key: true,
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn openai_compatible_chat_end_to_end() {
        crate::init_crypto_provider();
        let port = fake_server(
            "HTTP/1.1 200 OK",
            r#"{"choices":[{"message":{"content":"SELECT 42;"}}],"usage":{"prompt_tokens":5,"completion_tokens":3}}"#,
            Some("authorization: bearer sk-test"),
        );

        let r = chat_with_key(
            &cfg_for(port, "openai"),
            Some("sk-test"),
            &[ChatMessage {
                role: "user".into(),
                content: "hi".into(),
            }],
        )
        .await
        .unwrap();

        assert_eq!(r.text, "SELECT 42;");
        assert_eq!(r.usage, Some((5, 3)));
        assert_eq!(r.model, "test-model");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn anthropic_chat_end_to_end() {
        crate::init_crypto_provider();
        let port = fake_server(
            "HTTP/1.1 200 OK",
            r#"{"content":[{"type":"text","text":"SELECT 7;"}],"usage":{"input_tokens":9,"output_tokens":4}}"#,
            Some("x-api-key: sk-ant"),
        );

        let r = chat_with_key(
            &cfg_for(port, "anthropic"),
            Some("sk-ant"),
            &[
                ChatMessage {
                    role: "system".into(),
                    content: "你是 SQL 助手".into(),
                },
                ChatMessage {
                    role: "user".into(),
                    content: "hi".into(),
                },
            ],
        )
        .await
        .unwrap();

        assert_eq!(r.text, "SELECT 7;");
        // Anthropic 的 input_tokens / output_tokens 也要能解析
        assert_eq!(r.usage, Some((9, 4)));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ollama_chat_end_to_end_without_key() {
        crate::init_crypto_provider();
        let port = fake_server(
            "HTTP/1.1 200 OK",
            r#"{"message":{"content":"ok"},"prompt_eval_count":2,"eval_count":1}"#,
            None,
        );

        // Ollama 不需要 key，explicit_key 传 None 也不该报错
        let r = chat_with_key(
            &cfg_for(port, "ollama"),
            None,
            &[ChatMessage {
                role: "user".into(),
                content: "hi".into(),
            }],
        )
        .await
        .unwrap();

        assert_eq!(r.text, "ok");
        assert_eq!(r.usage, Some((2, 1)));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn http_error_body_is_surfaced() {
        crate::init_crypto_provider();
        let port = fake_server(
            "HTTP/1.1 401 Unauthorized",
            r#"{"error":{"message":"invalid api key"}}"#,
            None,
        );

        let e = chat_with_key(
            &cfg_for(port, "openai"),
            Some("bad"),
            &[ChatMessage {
                role: "user".into(),
                content: "hi".into(),
            }],
        )
        .await
        .unwrap_err();

        let msg = e.to_string();
        // 状态码和响应体都要带出来，否则用户只能猜
        assert!(msg.contains("401"), "{msg}");
        assert!(msg.contains("invalid api key"), "{msg}");
    }

    #[test]
    fn humanize_transport_and_protocol() {
        let t = humanize(&CallError::Transport("请求超时".into()));
        assert!(t.contains("网络请求失败"), "{t}");
        assert!(t.contains("请求超时"), "{t}");

        let p = humanize(&CallError::Protocol("响应不是合法 JSON".into()));
        assert!(p.contains("响应格式"), "{p}");
    }

    // ---------------------------------------------------------- 错误处理与重试

    #[test]
    fn extract_message_handles_known_shapes() {
        // OpenAI
        assert_eq!(
            extract_message(r#"{"error":{"message":"bad key","type":"auth"}}"#),
            "bad key"
        );
        // DeepSeek 的 QoS 错误（真实见过的形状）
        assert_eq!(
            extract_message(
                r#"{"error":{"code":"qos_admission_timeout","message":"qos admission timeout: ctx512k","type":"qos_admission_timeout"}}"#
            ),
            "qos admission timeout: ctx512k"
        );
        // 网关风格
        assert_eq!(
            extract_message(r#"{"message":"upstream down"}"#),
            "upstream down"
        );
        // 只有 code 没有 message
        assert_eq!(
            extract_message(r#"{"error":{"code":"rate_limited"}}"#),
            "rate_limited"
        );
        // 纯文本
        assert_eq!(extract_message("  Bad Gateway  "), "Bad Gateway");
        // 空
        assert_eq!(extract_message(""), "");
    }

    #[test]
    fn status_hint_is_actionable() {
        assert!(status_hint(401).contains("API Key"));
        assert!(status_hint(404).contains("模型"));
        assert!(status_hint(429).contains("额度"));
        assert!(status_hint(503).contains("暂时不可用"));
        assert_eq!(status_hint(418), "");
    }

    #[test]
    fn humanize_includes_hint_status_and_message() {
        let e = CallError::Http {
            status: 503,
            message: "qos admission timeout: ctx512k".into(),
            raw: r#"{"error":{"code":"qos_admission_timeout"}}"#.into(),
        };
        let m = humanize(&e);
        assert!(m.contains("暂时不可用"), "{m}");
        assert!(m.contains("503"), "{m}");
        assert!(m.contains("qos admission timeout"), "{m}");
        // 原始体里没有 message 原文，所以应该附在最后
        assert!(m.contains("原始响应"), "{m}");
    }

    #[test]
    fn humanize_skips_duplicate_raw() {
        let raw = r#"{"error":{"message":"bad key"}}"#;
        let e = CallError::Http {
            status: 401,
            message: "bad key".into(),
            raw: raw.into(),
        };
        // raw 里已经包含 message，不用再贴一遍
        assert!(!humanize(&e).contains("原始响应"));
    }

    #[test]
    fn retryable_classification() {
        let http = |s: u16| CallError::Http {
            status: s,
            message: String::new(),
            raw: String::new(),
        };
        for s in [408, 425, 429, 500, 502, 503, 504] {
            assert!(http(s).retryable(), "{s} 应该可重试");
        }
        for s in [400, 401, 403, 404, 413, 422] {
            assert!(!http(s).retryable(), "{s} 不该重试");
        }
        assert!(CallError::Transport("timeout".into()).retryable());
        assert!(!CallError::Protocol("bad json".into()).retryable());
    }

    #[test]
    fn backoff_grows() {
        assert_eq!(backoff(1).as_millis(), 400);
        assert_eq!(backoff(2).as_millis(), 800);
        assert_eq!(backoff(3).as_millis(), 1600);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn retries_transient_503_then_succeeds() {
        let port = fake_server_seq(vec![
            (
                "HTTP/1.1 503 Service Unavailable",
                r#"{"error":{"code":"qos_admission_timeout","message":"qos admission timeout"}}"#,
            ),
            (
                "HTTP/1.1 503 Service Unavailable",
                r#"{"error":{"code":"qos_admission_timeout","message":"qos admission timeout"}}"#,
            ),
            (
                "HTTP/1.1 200 OK",
                r#"{"choices":[{"message":{"content":"SELECT 1;"}}]}"#,
            ),
        ]);

        let r = chat_with_key(
            &cfg_for(port, "openai"),
            Some("k"),
            &[ChatMessage {
                role: "user".into(),
                content: "hi".into(),
            }],
        )
        .await
        .expect("两次 503 之后应该重试成功");

        assert_eq!(r.text, "SELECT 1;");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn gives_up_after_max_attempts() {
        let port = fake_server_seq(vec![
            ("HTTP/1.1 503 Service Unavailable", r#"{"message":"busy"}"#),
            ("HTTP/1.1 503 Service Unavailable", r#"{"message":"busy"}"#),
            ("HTTP/1.1 503 Service Unavailable", r#"{"message":"busy"}"#),
        ]);

        let e = chat_with_key(
            &cfg_for(port, "openai"),
            Some("k"),
            &[ChatMessage {
                role: "user".into(),
                content: "hi".into(),
            }],
        )
        .await
        .unwrap_err();

        let m = e.to_string();
        assert!(m.contains("暂时不可用"), "{m}");
        assert!(m.contains("已重试 2 次"), "{m}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn does_not_retry_auth_errors() {
        // 401 只该打一次；如果重试了，第二次 accept 会拿到连接但没人发请求，
        // 这里用「只提供一个响应」的服务器来验证不会重试
        let port = fake_server_seq(vec![(
            "HTTP/1.1 401 Unauthorized",
            r#"{"error":{"message":"invalid api key"}}"#,
        )]);

        let e = chat_with_key(
            &cfg_for(port, "openai"),
            Some("bad"),
            &[ChatMessage {
                role: "user".into(),
                content: "hi".into(),
            }],
        )
        .await
        .unwrap_err();

        let m = e.to_string();
        assert!(m.contains("API Key"), "{m}");
        // 没有重试过，所以不该出现这句
        assert!(!m.contains("已重试"), "{m}");
    }

    #[test]
    fn default_config_is_usable() {
        let c = AiConfig::default();
        assert_eq!(c.provider, "openai");
        assert!(!c.base_url.is_empty());
        assert!(!c.model.is_empty());
        assert!(!c.has_key);
    }
}
