//! 追踪日志（对齐 Navicat 17 第 24 章）。
//!
//! 日志同时写 stderr 和按天滚动的文件：
//! - stderr 方便开发时直接看
//! - 文件放在应用数据目录，用户可以通过「帮助 → 追踪日志」查看
//!
//! 设计取舍：
//! - 用 `tracing_appender::rolling::daily` 同步写文件，不引入后台线程和
//!   `WorkerGuard` 生命周期问题；日志量不大，同步写足够。
//! - 日志目录用 `OnceLock` 保存，CLI 模式不初始化日志，不会创建多余文件。

use std::path::PathBuf;
use std::sync::OnceLock;

use tracing_subscriber::EnvFilter;
use tracing_subscriber::prelude::*;

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// 初始化日志。重复调用不会 panic（`try_init` 失败时静默忽略）。
pub fn init(dir: PathBuf) {
    let _ = LOG_DIR.set(dir.clone());
    // 按天滚动，只保留最近 7 天，避免长期运行把磁盘写满。
    let file_appender = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix("dbstudio.log")
        .max_log_files(7)
        .build(&dir)
        .unwrap_or_else(|_| tracing_appender::rolling::daily(&dir, "dbstudio.log"));
    let stderr_layer = tracing_subscriber::fmt::layer().with_writer(std::io::stderr);
    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(file_appender)
        .with_ansi(false);
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| "dbstudio_lib=debug,info".into());
    let _ = tracing_subscriber::registry()
        .with(filter)
        .with(stderr_layer)
        .with(file_layer)
        .try_init();
}

/// 日志目录（未初始化时返回 None）。
pub fn dir() -> Option<PathBuf> {
    LOG_DIR.get().cloned()
}

/// 当前日志文件。按修改时间取最新的 `dbstudio.log*`，避免依赖滚动后缀格式。
pub fn current_file() -> Option<PathBuf> {
    let dir = dir()?;
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !name.starts_with("dbstudio.log") {
                continue;
            }
            let path = entry.path();
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            if best.as_ref().is_none_or(|(t, _)| modified > *t) {
                best = Some((modified, path));
            }
        }
    }
    best.map(|(_, p)| p)
        .or_else(|| Some(dir.join("dbstudio.log")))
}
