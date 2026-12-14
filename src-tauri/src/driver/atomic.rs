//! 内部生成的单表 DML。覆盖传输逐批读取暂存文件，不能将所有 INSERT 放进内存。
use crate::error::{AppError, Result};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

pub struct WriteBatch {
    pub(crate) database: String,
    pub(crate) table: String,
    pub(crate) clear: Option<String>,
    pub(crate) writes: Box<dyn Iterator<Item = Result<(u64, String)>> + Send>,
    pub(crate) expected: u64,
    pub(crate) cancel: Arc<AtomicBool>,
}

impl WriteBatch {
    pub(crate) fn next_write(&mut self) -> Result<Option<(Option<u64>, String)>> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(AppError::msg("写入已取消"));
        }
        if let Some(sql) = self.clear.take() {
            return Ok(Some((None, sql)));
        }
        self.writes
            .next()
            .transpose()
            .map(|item| item.map(|(n, sql)| (Some(n), sql)))
    }

    pub(crate) fn check_count(&self, total: u64) -> Result<()> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(AppError::msg("写入已取消"));
        }
        if total != self.expected {
            return Err(AppError::msg(format!(
                "写入不完整：预期 {} 行，实际 {total} 行",
                self.expected
            )));
        }
        Ok(())
    }
}

pub(super) fn checked(expected: Option<u64>, actual: u64) -> Result<u64> {
    match expected {
        None => Ok(0),
        Some(n) if n == actual => Ok(n),
        Some(n) => Err(AppError::msg(format!(
            "写入冲突：预期影响 {n} 行，实际 {actual} 行，请刷新后核对"
        ))),
    }
}

pub(super) fn commit_error(error: impl std::fmt::Display) -> AppError {
    AppError::msg(format!(
        "提交未获确认，请先核对目标数据，勿直接重试：{error}"
    ))
}

pub(super) fn rolled_back(
    error: AppError,
    rollback: std::result::Result<(), impl std::fmt::Display>,
) -> AppError {
    match rollback {
        Ok(()) => AppError::msg(format!("事务已回滚：{error}")),
        Err(e) => AppError::msg(format!("{error}；回滚未获确认，请核对目标数据：{e}")),
    }
}
