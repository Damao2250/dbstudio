//! 计划任务：cron 调度 + 后台执行。
//!
//! 任务定义持久化到 `tasks.json`（应用数据目录）。调度器是一个后台 tokio 任务，
//! 每 20 秒扫一次到期任务，独立建立连接执行，不依赖 UI 是否打开。
//!
//! 支持的动作：
//! - `backup`：按备份选项导出 SQL
//! - `query`：执行一段 SQL，结果写入日志（可选导出 CSV）

use std::path::PathBuf;
use std::sync::Arc;

use chrono::{DateTime, Datelike, Local, NaiveDateTime, TimeZone, Timelike};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, Result};

// ---------------------------------------------------------------- cron

/// 5 段 cron：分 时 日 月 周
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronSpec {
    minutes: Vec<u32>,
    hours: Vec<u32>,
    days: Vec<u32>,
    months: Vec<u32>,
    weekdays: Vec<u32>,
    /// 日 / 周字段是否被限制（不是以 `*` 开头）。
    /// 标准 cron 语义：两者都被限制时取「或」，否则取「与」。
    days_restricted: bool,
    weekdays_restricted: bool,
    /// 原始表达式，用于展示
    pub raw: String,
}

impl CronSpec {
    pub fn parse(expr: &str) -> Result<Self> {
        let parts: Vec<&str> = expr.split_whitespace().collect();
        if parts.len() != 5 {
            return Err(AppError::msg(format!(
                "cron 需要 5 段（分 时 日 月 周），实际 {} 段：{expr}",
                parts.len()
            )));
        }
        Ok(Self {
            minutes: parse_field(parts[0], 0, 59)?,
            hours: parse_field(parts[1], 0, 23)?,
            days: parse_field(parts[2], 1, 31)?,
            months: parse_field(parts[3], 1, 12)?,
            weekdays: parse_field(parts[4], 0, 6)?,
            days_restricted: !parts[2].trim_start().starts_with('*'),
            weekdays_restricted: !parts[4].trim_start().starts_with('*'),
            raw: expr.to_string(),
        })
    }

    fn matches(&self, t: &DateTime<Local>) -> bool {
        let day_ok = self.days.contains(&t.day());
        let weekday_ok = self
            .weekdays
            .contains(&(t.weekday().num_days_from_sunday()));
        // 标准 cron：日、周都受限时是「或」；任一为 `*` 时是「与」。
        let date_ok = if self.days_restricted && self.weekdays_restricted {
            day_ok || weekday_ok
        } else {
            day_ok && weekday_ok
        };
        self.minutes.contains(&t.minute())
            && self.hours.contains(&t.hour())
            && self.months.contains(&t.month())
            && date_ok
    }

    /// 严格晚于 `after` 的下一个触发时刻（最多向后找 366 天）
    pub fn next_after(&self, after: DateTime<Local>) -> Option<DateTime<Local>> {
        let mut t = (after + chrono::Duration::minutes(1))
            .with_second(0)?
            .with_nanosecond(0)?;
        for _ in 0..(366 * 24 * 60) {
            if self.matches(&t) {
                return Some(t);
            }
            t += chrono::Duration::minutes(1);
        }
        None
    }

    pub fn describe(&self) -> String {
        self.raw.clone()
    }
}

fn parse_field(field: &str, min: u32, max: u32) -> Result<Vec<u32>> {
    let mut out = Vec::new();
    for part in field.split(',') {
        let part = part.trim();
        if part.is_empty() {
            return Err(AppError::msg(format!("cron 字段为空：{field}")));
        }
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (
                r,
                s.parse::<u32>()
                    .map_err(|_| AppError::msg(format!("cron 步长非法：{s}")))?,
            ),
            None => (part, 1),
        };
        if step == 0 {
            return Err(AppError::msg("cron 步长不能为 0"));
        }
        let (lo, hi) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            (
                a.parse::<u32>()
                    .map_err(|_| AppError::msg(format!("cron 数值非法：{a}")))?,
                b.parse::<u32>()
                    .map_err(|_| AppError::msg(format!("cron 数值非法：{b}")))?,
            )
        } else {
            let v = range
                .parse::<u32>()
                .map_err(|_| AppError::msg(format!("cron 数值非法：{range}")))?;
            // `5/10` 视为从 5 到 max
            (v, if step > 1 { max } else { v })
        };
        if lo < min || hi > max || lo > hi {
            return Err(AppError::msg(format!(
                "cron 取值越界（{min}-{max}）：{part}"
            )));
        }
        let mut v = lo;
        while v <= hi {
            out.push(v);
            v += step;
        }
    }
    out.sort_unstable();
    out.dedup();
    Ok(out)
}

// ---------------------------------------------------------------- 任务模型

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TaskKind {
    Backup,
    Query,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    pub name: String,
    pub kind: TaskKind,
    pub connection_id: String,
    #[serde(default)]
    pub database: String,
    /// cron 表达式
    pub cron: String,
    #[serde(default = "yes")]
    pub enabled: bool,

    // backup
    #[serde(default)]
    pub output_path: String,
    #[serde(default = "yes")]
    pub include_structure: bool,
    #[serde(default = "yes")]
    pub include_data: bool,
    #[serde(default)]
    pub compress: bool,
    /// 空 = 全部表
    #[serde(default)]
    pub tables: Vec<String>,

    // query
    #[serde(default)]
    pub sql: String,

    // 运行状态
    #[serde(default)]
    pub last_run: Option<String>,
    #[serde(default)]
    pub last_status: Option<String>,
    #[serde(default)]
    pub last_message: Option<String>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TaskFile {
    #[serde(default)]
    pub tasks: Vec<Task>,
}

/// 任务文件所在目录。启动时由 `lib.rs` 用 Tauri 的 app_data_dir 设置，
/// 未设置时（测试场景）退回系统数据目录。
static TASKS_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn set_tasks_dir(dir: PathBuf) {
    let _ = TASKS_DIR.set(dir);
}

pub fn tasks_path() -> PathBuf {
    let dir = match TASKS_DIR.get() {
        Some(d) => d.clone(),
        None => dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("dbstudio"),
    };
    let _ = std::fs::create_dir_all(&dir);
    dir.join("tasks.json")
}

pub fn load_tasks() -> Vec<Task> {
    let p = tasks_path();
    match std::fs::read_to_string(&p) {
        Ok(s) => serde_json::from_str::<TaskFile>(&s)
            .map(|f| f.tasks)
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

pub fn save_tasks(tasks: &[Task]) -> Result<()> {
    let p = tasks_path();
    let json = serde_json::to_string_pretty(&TaskFile {
        tasks: tasks.to_vec(),
    })
    .map_err(|e| AppError::msg(format!("序列化任务失败：{e}")))?;
    std::fs::write(&p, json).map_err(|e| AppError::msg(format!("写入任务文件失败：{e}")))?;
    Ok(())
}

// ---------------------------------------------------------------- 执行

/// 任务执行结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskOutcome {
    pub ok: bool,
    pub message: String,
}

/// 执行一个任务（独立连接，执行完即关闭）
pub async fn run_task(store: &crate::store::Store, task: &Task) -> Result<TaskOutcome> {
    let cfg = store.conn_config(&task.connection_id)?;
    let sessions = crate::session::SessionManager::new();
    let session_id = format!("task:{}", task.id);
    let conn = sessions.open(&session_id, cfg).await?;

    let outcome = match task.kind {
        TaskKind::Backup => {
            let path = expand_path(&task.output_path, &task.name);
            let opts = crate::backup::BackupOptions {
                include_structure: task.include_structure,
                include_data: task.include_data,
                batch_size: 500,
                compress: task.compress,
                tables: if task.tables.is_empty() {
                    None
                } else {
                    Some(task.tables.clone())
                },
            };
            let mut sink = NullSink;
            let r = crate::backup::dump(
                conn.clone(),
                &task.database,
                &path,
                &opts,
                Arc::new(std::sync::atomic::AtomicBool::new(false)),
                &mut sink,
            )
            .await;
            match r {
                Ok((rows, bytes)) => TaskOutcome {
                    ok: true,
                    message: format!("导出 {rows} 行 / {} → {path}", human(bytes)),
                },
                Err(e) => TaskOutcome {
                    ok: false,
                    message: e.to_string(),
                },
            }
        }
        TaskKind::Query => {
            let mut sink = NullSink;
            let qid = uuid::Uuid::new_v4().to_string();
            match conn
                .execute(
                    &qid,
                    &task.sql,
                    Some(task.database.as_str()),
                    1000,
                    100_000,
                    &mut sink,
                )
                .await
            {
                Ok(s) => TaskOutcome {
                    ok: true,
                    message: format!("{} 行受影响 / {} 行返回", s.affected, s.rows),
                },
                Err(e) => TaskOutcome {
                    ok: false,
                    message: e.to_string(),
                },
            }
        }
    };

    sessions.close(&session_id).await;
    Ok(outcome)
}

struct NullSink;
impl crate::backup::BackupSink for NullSink {
    fn log(&mut self, _m: &str) {}
    fn progress(&mut self, _t: &str, _r: u64, _b: u64) {}
    fn finished(&mut self, _r: u64, _b: u64, _p: &str) {}
    fn failed(&mut self, _m: &str) {}
}
impl crate::driver::PageSink for NullSink {
    fn started(&mut self, _q: &str, _i: usize, _s: &str, _c: &[crate::driver::ColumnMeta]) {}
    fn page(&mut self, _i: usize, _r: Vec<Vec<crate::driver::CellValue>>) {}
    fn finished(&mut self, _i: usize, _s: &crate::driver::ExecSummary) {}
    fn failed(&mut self, _m: &str) {}
}

fn human(n: u64) -> String {
    if n < 1024 {
        format!("{n} B")
    } else if n < 1024 * 1024 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else {
        format!("{:.1} MB", n as f64 / 1024.0 / 1024.0)
    }
}

/// 支持 `{date}` `{time}` `{name}` 占位符
fn expand_path(tpl: &str, name: &str) -> String {
    let now = Local::now();
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    tpl.replace("{date}", &now.format("%Y%m%d").to_string())
        .replace("{time}", &now.format("%H%M%S").to_string())
        .replace("{name}", &safe)
}

/// 判断任务此刻是否该跑（按分钟粒度，避免同一分钟重复触发）
pub fn is_due(task: &Task, now: DateTime<Local>) -> bool {
    if !task.enabled {
        return false;
    }
    let Ok(spec) = CronSpec::parse(&task.cron) else {
        return false;
    };
    if !spec.matches(&now) {
        return false;
    }
    // 上一分钟已经跑过就跳过
    match &task.last_run {
        Some(s) => match NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
            Ok(prev) => {
                let prev = Local.from_local_datetime(&prev).single();
                match prev {
                    Some(p) => {
                        p.format("%Y-%m-%d %H:%M").to_string()
                            != now.format("%Y-%m-%d %H:%M").to_string()
                    }
                    None => true,
                }
            }
            Err(_) => true,
        },
        None => true,
    }
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_simple() {
        let c = CronSpec::parse("0 3 * * *").unwrap();
        assert_eq!(c.minutes, vec![0]);
        assert_eq!(c.hours, vec![3]);
        assert_eq!(c.days.len(), 31);
        assert_eq!(c.weekdays.len(), 7);
    }

    #[test]
    fn parse_step_and_range() {
        let c = CronSpec::parse("*/15 9-17 * * 1-5").unwrap();
        assert_eq!(c.minutes, vec![0, 15, 30, 45]);
        assert_eq!(c.hours, vec![9, 10, 11, 12, 13, 14, 15, 16, 17]);
        assert_eq!(c.weekdays, vec![1, 2, 3, 4, 5]);
    }

    #[test]
    fn parse_list() {
        let c = CronSpec::parse("0,30 8,20 * * *").unwrap();
        assert_eq!(c.minutes, vec![0, 30]);
        assert_eq!(c.hours, vec![8, 20]);
    }

    #[test]
    fn reject_bad() {
        assert!(CronSpec::parse("* * *").is_err());
        assert!(CronSpec::parse("60 * * * *").is_err());
        assert!(CronSpec::parse("* 24 * * *").is_err());
        assert!(CronSpec::parse("*/0 * * * *").is_err());
        assert!(CronSpec::parse("abc * * * *").is_err());
    }

    #[test]
    fn day_and_weekday_are_or_when_both_restricted() {
        // 每月 1 号或每周一
        let c = CronSpec::parse("0 3 1 * 1").unwrap();
        // 2026-03-01 是周日，但它是 1 号，应匹配
        let first = Local.with_ymd_and_hms(2026, 3, 1, 3, 0, 0).unwrap();
        assert!(c.matches(&first));
        // 2026-03-02 是周一，不是 1 号，也应匹配
        let monday = Local.with_ymd_and_hms(2026, 3, 2, 3, 0, 0).unwrap();
        assert!(c.matches(&monday));
        // 2026-03-03 是周二，不是 1 号，不匹配
        let tuesday = Local.with_ymd_and_hms(2026, 3, 3, 3, 0, 0).unwrap();
        assert!(!c.matches(&tuesday));
    }

    #[test]
    fn day_and_weekday_are_and_when_one_is_wildcard() {
        let c = CronSpec::parse("0 3 * * 1").unwrap();
        let monday = Local.with_ymd_and_hms(2026, 3, 2, 3, 0, 0).unwrap();
        assert!(c.matches(&monday));
        let tuesday = Local.with_ymd_and_hms(2026, 3, 3, 3, 0, 0).unwrap();
        assert!(!c.matches(&tuesday));
    }

    #[test]
    fn next_after_daily() {
        let c = CronSpec::parse("30 2 * * *").unwrap();
        let from = Local.with_ymd_and_hms(2026, 3, 10, 5, 0, 0).unwrap();
        let next = c.next_after(from).unwrap();
        assert_eq!(
            next.format("%Y-%m-%d %H:%M").to_string(),
            "2026-03-11 02:30"
        );
    }

    #[test]
    fn next_after_same_day() {
        let c = CronSpec::parse("0 18 * * *").unwrap();
        let from = Local.with_ymd_and_hms(2026, 3, 10, 5, 0, 0).unwrap();
        let next = c.next_after(from).unwrap();
        assert_eq!(
            next.format("%Y-%m-%d %H:%M").to_string(),
            "2026-03-10 18:00"
        );
    }

    #[test]
    fn next_after_every_15min() {
        let c = CronSpec::parse("*/15 * * * *").unwrap();
        let from = Local.with_ymd_and_hms(2026, 3, 10, 5, 7, 0).unwrap();
        let next = c.next_after(from).unwrap();
        assert_eq!(next.format("%H:%M").to_string(), "05:15");
    }

    #[test]
    fn expand_path_placeholders() {
        let p = expand_path("/tmp/{name}-{date}.sql", "my task/x");
        assert!(p.starts_with("/tmp/my_task_x-"));
        assert!(p.ends_with(".sql"));
        assert!(!p.contains('{'));
    }

    #[test]
    fn due_respects_enabled_and_last_run() {
        let mut t = Task {
            id: "1".into(),
            name: "t".into(),
            kind: TaskKind::Backup,
            connection_id: "c".into(),
            database: "d".into(),
            cron: "0 3 * * *".into(),
            enabled: true,
            output_path: "/tmp/x.sql".into(),
            include_structure: true,
            include_data: true,
            compress: false,
            tables: vec![],
            sql: String::new(),
            last_run: None,
            last_status: None,
            last_message: None,
        };
        let at = Local.with_ymd_and_hms(2026, 3, 10, 3, 0, 0).unwrap();
        assert!(is_due(&t, at));

        // 同一分钟已跑过
        t.last_run = Some("2026-03-10 03:00:00".into());
        assert!(!is_due(&t, at));

        // 停用
        t.enabled = false;
        t.last_run = None;
        assert!(!is_due(&t, at));

        // 非触发时刻
        t.enabled = true;
        assert!(!is_due(
            &t,
            Local.with_ymd_and_hms(2026, 3, 10, 4, 0, 0).unwrap()
        ));
    }
}
