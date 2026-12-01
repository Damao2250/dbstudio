//! 命令监控（对齐 Navicat 17 第 21 章「命令监控」）。
//!
//! 记录用户主动执行的 SQL：时间、连接、耗时、行数、影响行数、成功/失败。
//! 只放内存环形缓冲，不落盘——它是「刚刚发生了什么」的实时视图，
//! 长期历史仍然走 `query_history`。
//!
//! 设计取舍：
//! - 不记录内部元数据查询（`data_page` / `meta_*`），否则监控会被刷屏。
//! - 容量固定 500 条，超出丢最旧的，避免长时间运行内存无限增长。

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

const CAPACITY: usize = 500;

#[derive(Debug, Clone, Serialize)]
pub struct CommandEntry {
    pub id: u64,
    pub connection_id: String,
    pub sql: String,
    /// Unix 毫秒
    pub started_at: i64,
    pub duration_ms: u64,
    pub rows: u64,
    pub affected: u64,
    pub success: bool,
    pub error: Option<String>,
    /// query | exec | file
    pub source: String,
}

struct State {
    next_id: u64,
    entries: VecDeque<CommandEntry>,
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(State {
            next_id: 1,
            entries: VecDeque::with_capacity(CAPACITY),
        })
    })
}

/// 记录一条命令。`id` 由这里统一分配，调用方传 0 即可。
pub fn record(mut entry: CommandEntry) {
    let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
    entry.id = st.next_id;
    st.next_id += 1;
    if st.entries.len() >= CAPACITY {
        st.entries.pop_front();
    }
    st.entries.push_back(entry);
}

/// 返回最近的命令（新的在前）。
pub fn list(limit: usize) -> Vec<CommandEntry> {
    let st = state().lock().unwrap_or_else(|e| e.into_inner());
    st.entries.iter().rev().take(limit).cloned().collect()
}

/// 清空监控缓冲。
pub fn clear() {
    let mut st = state().lock().unwrap_or_else(|e| e.into_inner());
    st.entries.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(sql: &str) -> CommandEntry {
        CommandEntry {
            id: 0,
            connection_id: "c1".into(),
            sql: sql.into(),
            started_at: 1_700_000_000_000,
            duration_ms: 12,
            rows: 3,
            affected: 0,
            success: true,
            error: None,
            source: "query".into(),
        }
    }

    #[test]
    fn record_list_clear_and_capacity() {
        clear();
        for i in 0..CAPACITY + 5 {
            record(entry(&format!("SELECT {i}")));
        }
        let all = list(CAPACITY + 10);
        assert_eq!(all.len(), CAPACITY);
        // 新的在前
        assert_eq!(all[0].sql, format!("SELECT {}", CAPACITY + 4));
        assert!(all[0].id > all[1].id);
        clear();
        assert!(list(10).is_empty());
    }
}
