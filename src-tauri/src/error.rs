use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("数据库错误: {0}")]
    Db(#[from] mysql_async::Error),
    #[error("存储错误: {0}")]
    Store(#[from] rusqlite::Error),
    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),
    #[error("加密错误: {0}")]
    Crypto(String),
    #[error("会话不存在: {0}")]
    NoSession(String),
    #[error("不支持的数据库类型: {0}")]
    Unsupported(String),
    #[error("{0}")]
    Msg(String),
    /// 用户输入不合法（空名称、坏 JSON 等），与后端故障区分开
    #[error("{0}")]
    BadInput(String),
}

impl AppError {
    pub fn msg(s: impl Into<String>) -> Self {
        AppError::Msg(s.into())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, AppError>;
