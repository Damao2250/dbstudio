//! 驱动抽象层：所有数据源实现 `Driver` / `Connection`，业务层不感知具体数据库。
//!
//! 设计要点：
//! - `Connection` 内部持有连接池，是"池化句柄"而非单条物理连接，
//!   因此可以在 `&self` 上并发发起查询，避免 Mutex 跨 await 的麻烦。
//! - 所有 SQL 生成走 `Dialect`，业务层只描述意图。

pub mod atomic;
pub mod dialect;
pub mod dm;
pub mod mongo;
pub mod mysql;
pub mod oracle;
pub mod postgres;
pub mod redis;
pub mod snowflake;
pub mod sql_split;
pub mod sqlite;
pub mod sqlserver;

use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::error::Result;
use dialect::Dialect;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DbKind {
    Mysql,
    Mariadb,
    Postgres,
    Sqlite,
    SqlServer,
    Redis,
    // 前端 / 配置文件里一直用 "mongodb"；兼容旧的 "mongo"。
    #[serde(rename = "mongodb", alias = "mongo")]
    Mongo,
    Gauss,
    Oracle,
    Snowflake,
    Dm,
}

impl DbKind {
    pub fn default_port(self) -> u16 {
        match self {
            DbKind::Mysql | DbKind::Mariadb => 3306,
            DbKind::Postgres => 5432,
            DbKind::Sqlite => 0,
            DbKind::SqlServer => 1433,
            DbKind::Redis => 6379,
            DbKind::Mongo => 27017,
            DbKind::Gauss => 5432,
            DbKind::Oracle => 1521,
            DbKind::Snowflake => 443,
            DbKind::Dm => 5236,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DebugLevel {
    None,
    Simulated,
    ServerBreakpoint,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CancelLevel {
    None,
    Cooperative,
    ServerKill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriverCapabilities {
    pub debug: DebugLevel,
    pub cancel: CancelLevel,
    pub streaming: bool,
    pub transactions: bool,
}

/// 每个数据源的真实能力。UI 必须按这个显示按钮，不能“看起来都能点”。
pub fn capabilities_for(kind: DbKind) -> DriverCapabilities {
    match kind {
        DbKind::Mysql | DbKind::Mariadb => DriverCapabilities {
            debug: DebugLevel::Simulated,
            cancel: CancelLevel::ServerKill,
            streaming: true,
            transactions: true,
        },
        DbKind::Postgres | DbKind::Gauss => DriverCapabilities {
            debug: DebugLevel::ServerBreakpoint,
            cancel: CancelLevel::Cooperative,
            streaming: true,
            transactions: true,
        },
        DbKind::Sqlite => DriverCapabilities {
            debug: DebugLevel::None,
            cancel: CancelLevel::Cooperative,
            streaming: false,
            transactions: true,
        },
        DbKind::SqlServer => DriverCapabilities {
            debug: DebugLevel::Simulated,
            cancel: CancelLevel::ServerKill,
            streaming: true,
            transactions: true,
        },
        DbKind::Redis => DriverCapabilities {
            debug: DebugLevel::None,
            cancel: CancelLevel::Cooperative,
            streaming: false,
            transactions: true,
        },
        DbKind::Mongo => DriverCapabilities {
            debug: DebugLevel::None,
            cancel: CancelLevel::ServerKill,
            streaming: false,
            transactions: false,
        },
        DbKind::Snowflake => DriverCapabilities {
            debug: DebugLevel::None,
            cancel: CancelLevel::ServerKill,
            streaming: false,
            transactions: true,
        },
        DbKind::Oracle => DriverCapabilities {
            debug: DebugLevel::None,
            cancel: CancelLevel::ServerKill,
            streaming: false,
            transactions: true,
        },
        DbKind::Dm => DriverCapabilities {
            debug: DebugLevel::None,
            cancel: CancelLevel::None,
            streaming: false,
            transactions: true,
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnConfig {
    pub kind: DbKind,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub ssl: bool,
    /// SSL 模式：disable / prefer / require / verify-ca / verify-full
    #[serde(default)]
    pub ssl_mode: String,
    /// CA 证书路径（verify-ca / verify-full 用）
    #[serde(default)]
    pub ssl_ca: Option<String>,
    /// 客户端证书路径（双向 TLS）
    #[serde(default)]
    pub ssl_cert: Option<String>,
    /// 客户端私钥路径
    #[serde(default)]
    pub ssl_key: Option<String>,
    /// 连接字符集（MySQL 用，空 = 服务器默认）
    #[serde(default)]
    pub charset: Option<String>,
    /// 连接超时（秒）
    #[serde(default)]
    pub connect_timeout_secs: Option<u64>,
    /// SQLite 文件路径
    #[serde(default)]
    pub file: Option<String>,
    /// SSH 隧道配置（None = 直连）
    #[serde(default)]
    pub ssh: Option<crate::ssh::SshConfig>,
    /// SOCKS5 / HTTP CONNECT 代理（None = 不走代理）。与 SSH 隧道互斥。
    #[serde(default)]
    pub proxy: Option<crate::proxy::ProxyConfig>,
    /// 使用旧版 SQL 语法（MySQL 5.7 / PostgreSQL 9.x）
    #[serde(default)]
    pub legacy_syntax: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnMeta {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
}

/// 单元格值：带类型标签，前端按标签决定渲染方式
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t", content = "v")]
pub enum CellValue {
    Null,
    Int(#[serde(with = "wire_integer")] i64),
    UInt(#[serde(with = "wire_integer")] u64),
    Float(f64),
    Text(String),
    Bytes {
        len: usize,
        /// 前 48 字节的 base64，用于前端展示
        preview: String,
        /// 完整二进制（不发给前端，供备份/传输使用）
        #[serde(skip)]
        raw: Vec<u8>,
    },
    Date(String),
    Time(String),
}

// WebView 的 JSON.parse 不能精确表示完整的 64 位整数范围。
mod wire_integer {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    const SAFE: i128 = (1_i128 << 53) - 1;

    pub fn serialize<T: Copy + Into<i128> + Serialize, S: Serializer>(
        v: &T,
        ser: S,
    ) -> Result<S::Ok, S::Error> {
        let n: i128 = (*v).into();
        if (-SAFE..=SAFE).contains(&n) {
            v.serialize(ser)
        } else {
            ser.serialize_str(&n.to_string())
        }
    }

    pub fn deserialize<'de, T, D>(de: D) -> Result<T, D::Error>
    where
        D: Deserializer<'de>,
        T: TryFrom<i128>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Wire {
            Signed(i64),
            Unsigned(u64),
            Decimal(String),
        }
        let value = match Wire::deserialize(de)? {
            Wire::Signed(i) => i128::from(i),
            Wire::Unsigned(i) => i128::from(i),
            Wire::Decimal(s) => s.parse::<i128>().map_err(serde::de::Error::custom)?,
        };
        T::try_from(value).map_err(|_| serde::de::Error::custom("整数超出字段范围"))
    }
}

impl CellValue {
    pub fn as_text(&self) -> Option<String> {
        match self {
            CellValue::Null => None,
            CellValue::Int(i) => Some(i.to_string()),
            CellValue::UInt(u) => Some(u.to_string()),
            CellValue::Float(f) => Some(f.to_string()),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => Some(s.clone()),
            CellValue::Bytes { preview, .. } => Some(preview.clone()),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ExecSummary {
    pub rows: u64,
    pub affected: u64,
    pub last_insert_id: u64,
    pub elapsed_ms: u64,
    pub truncated: bool,
}

/// 服务器进程（会话）列表的一行
#[derive(Debug, Clone, Serialize)]
pub struct ProcessRow {
    pub id: String,
    pub user: String,
    pub host: String,
    pub database: String,
    pub command: String,
    pub time: String,
    pub state: String,
    pub info: String,
}

/// Redis 键的元信息（SCAN 结果）
#[derive(Debug, Clone, Serialize)]
pub struct RedisKeyMeta {
    pub name: String,
    /// string / hash / list / set / zset / stream / none
    pub kind: String,
}

/// 一页 SCAN 结果
#[derive(Debug, Clone, Serialize)]
pub struct RedisScanPage {
    /// 下一页游标，"0" 表示扫完了
    pub cursor: String,
    pub keys: Vec<RedisKeyMeta>,
    /// 当前库的键总数（DBSIZE）。只在第一页（cursor=0）查，避免每页都多一次往返
    pub total: u64,
}

/// 单个 key 的完整内容（前端 Redis 编辑器用）
#[derive(Debug, Clone, Serialize)]
pub struct RedisKeyDetail {
    pub key: String,
    pub kind: String,
    /// 剩余存活秒数：-1 永久，-2 不存在
    pub ttl: i64,
    /// 内部编码（embstr / hashtable / quicklist / skiplist …）
    pub encoding: String,
    /// 元素个数（string 为字节长度）
    pub size: u64,
    /// 统一成 field/value 两列：
    /// string -> ("value", 内容)；hash -> (field, value)；list -> (下标, 值)；
    /// set -> (member, "")；zset -> (member, score)；stream -> (id, "f=v f2=v2")
    pub entries: Vec<(String, String)>,
    /// 元素太多时只取了前 N 个
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableInfo {
    pub name: String,
    pub kind: String,
    pub rows: Option<u64>,
    pub comment: Option<String>,
    /// 存储引擎 / 访问方法（MySQL `ENGINE`、PG `pg_am.amname`、SQLite 固定 `sqlite`）。
    /// 视图、函数等非表对象为 None。
    pub engine: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnInfo {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub key: String,
    pub default: Option<String>,
    pub extra: String,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexInfo {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ForeignKeyInfo {
    pub name: String,
    pub table: String,
    pub column: String,
    pub ref_table: String,
    pub ref_column: String,
}

/// 结果流式回调
pub trait PageSink: Send {
    fn started(&mut self, query_id: &str, stmt_index: usize, sql: &str, columns: &[ColumnMeta]);
    fn page(&mut self, stmt_index: usize, rows: Vec<Vec<CellValue>>);
    fn finished(&mut self, stmt_index: usize, summary: &ExecSummary);
    fn failed(&mut self, message: &str);
}

/// 事务里一条语句的执行结果
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TxStep {
    pub ok: bool,
    pub error: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<CellValue>>,
    pub affected: u64,
    pub elapsed_ms: u64,
}

/// 一批语句在事务里的整体结果
///
/// `in_transaction` 必须如实反映「是否真的开了事务」：如果开事务失败、
/// 退化成逐条执行，调用方就不能告诉用户「已回滚」——那是在撒谎，
/// 用户会以为数据没被改动。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TxOutcome {
    pub steps: Vec<TxStep>,
    /// 是否真的在事务里执行
    pub in_transaction: bool,
    /// 是否已回滚（只有 in_transaction 为真时才可能为真）
    pub rolled_back: bool,
    /// 提交 / 回滚本身失败时的错误（空表示成功）
    ///
    /// 这个必须暴露出来：COMMIT 失败意味着数据**没写进去**，
    /// 用户不能以为成功了。
    #[serde(default)]
    pub commit_error: String,
}

pub struct ScriptStep {
    pub started_ms: i64,
    pub elapsed_ms: u64,
    pub result: Result<u64>,
}

impl ScriptStep {
    pub async fn run(f: impl std::future::Future<Output = Result<u64>>) -> Self {
        let started_ms = chrono::Utc::now().timestamp_millis();
        let start = std::time::Instant::now();
        let result = f.await;
        Self {
            started_ms,
            elapsed_ms: start.elapsed().as_millis() as u64,
            result,
        }
    }
}

#[async_trait]
pub trait Connection: Send + Sync {
    fn kind(&self) -> DbKind;

    fn capabilities(&self) -> DriverCapabilities {
        capabilities_for(self.kind())
    }

    fn dialect(&self) -> &'static dyn Dialect;
    fn server_version(&self) -> String;

    /// 返回连接配置（调试器需要另开一条连接时用）
    fn config(&self) -> Option<ConnConfig> {
        None
    }

    /// 执行脚本，逐条语句流式返回结果集
    /// 执行 SQL 脚本。
    ///
    /// `database` 是"当前库"上下文：用户在某个库下打开查询标签，直接写
    /// `SELECT * FROM t`（不带库名）时，驱动要先切到该库，否则 MySQL 报
    /// `ERROR 1046 No database selected`。注意每条语句都可能拿到池里不同的
    /// 物理连接，所以切换必须逐条做，不能只在开头做一次。
    async fn execute(
        &self,
        query_id: &str,
        sql: &str,
        database: Option<&str>,
        page_size: usize,
        max_rows: u64,
        sink: &mut dyn PageSink,
    ) -> Result<ExecSummary>;

    /// 一次性取回结果（用于数据浏览、元数据查询）
    async fn query_rows(
        &self,
        sql: &str,
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)>;

    /// 执行不关心结果的语句（DDL / DML），返回影响行数
    async fn exec(&self, sql: &str) -> Result<u64>;

    /// 批量写入必须整体提交，不能降级为逐条自动提交。
    async fn write_atomic(&self, _batch: atomic::WriteBatch) -> Result<u64> {
        Err(crate::error::AppError::msg(
            "当前驱动不支持事务批量写入，未修改目标数据",
        ))
    }

    /// 单条网格 DML 必须返回实际影响行数。
    async fn exec_row(&self, sql: &str) -> Result<u64> {
        self.exec(sql).await
    }

    /// 在**同一个物理连接**上顺序执行多条语句，不包事务。
    ///
    /// 为什么需要：`exec` 每次都从连接池取连接，所以脚本里的 `USE db`
    /// 对后续语句无效（还原备份时 `CREATE TABLE` 报 1046 未选择数据库）。
    /// 返回每条语句的结果，顺序与输入一致。
    ///
    /// 默认实现退回逐条 `exec`（无同连接保证），各驱动应覆盖。
    async fn exec_script(&self, stmts: &[String]) -> Vec<Result<u64>> {
        self.run_script(stmts, true, &std::sync::atomic::AtomicBool::new(false))
            .await
            .into_iter()
            .map(|step| step.result)
            .collect()
    }

    /// 只返回已尝试的语句。取消和遇错停止在下一条提交前生效。
    async fn run_script(
        &self,
        stmts: &[String],
        continue_on_error: bool,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Vec<ScriptStep> {
        let mut out = Vec::with_capacity(stmts.len());
        for s in stmts {
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            let step = ScriptStep::run(self.exec(s)).await;
            let stop = !continue_on_error && step.result.is_err();
            out.push(step);
            if stop {
                break;
            }
        }
        out
    }

    /// 在**同一个连接**上顺序执行多条语句，可选整体回滚。
    ///
    /// 为什么需要这个方法：`exec` / `query_rows` 每次都可能从连接池取到
    /// **不同**的物理连接，所以 `exec("BEGIN")` + `query_rows(...)` +
    /// `exec("ROLLBACK")` 根本不在同一个事务里，回滚是假的（会污染真实数据）。
    /// 调试器必须走这个方法。
    ///
    /// 默认实现退回逐条 `query_rows`（无事务保证），各驱动应覆盖。
    async fn run_in_transaction(&self, stmts: &[String], rollback: bool) -> Result<TxOutcome> {
        if rollback {
            return Err(crate::error::AppError::msg(
                "当前驱动无法保证回滚，未执行任何语句",
            ));
        }
        let mut steps = Vec::with_capacity(stmts.len());
        for sql in stmts {
            let started = std::time::Instant::now();
            match self.query_rows(sql, 1000).await {
                Ok((cols, rows)) => steps.push(TxStep {
                    ok: true,
                    error: String::new(),
                    columns: cols.into_iter().map(|c| c.name).collect(),
                    rows,
                    affected: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                }),
                Err(e) => steps.push(TxStep {
                    ok: false,
                    error: e.to_string(),
                    columns: Vec::new(),
                    rows: Vec::new(),
                    affected: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                }),
            }
        }
        // 默认实现没有事务保证，必须如实报告
        Ok(TxOutcome {
            steps,
            in_transaction: false,
            rolled_back: false,
            commit_error: String::new(),
        })
    }

    async fn cancel(&self, query_id: &str) -> Result<()>;

    async fn list_databases(&self) -> Result<Vec<String>>;
    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>>;
    /// 表空间列表（懒加载）。
    ///
    /// 不放在 `list_tables` 里：MySQL 的 `INNODB_TABLESPACES` 是虚拟表，
    /// 每张 InnoDB 表都有一个独立表空间，5000 张表时单次查询要 16~21 秒，
    /// 会把对象树卡死。所以只在用户主动展开「表空间」时才查。
    async fn list_tablespaces(&self, _db: &str) -> Result<Vec<TableInfo>> {
        Ok(Vec::new())
    }
    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>>;
    async fn list_indexes(&self, db: &str, table: &str) -> Result<Vec<IndexInfo>>;
    async fn list_foreign_keys(&self, db: &str) -> Result<Vec<ForeignKeyInfo>>;
    async fn table_ddl(&self, db: &str, table: &str) -> Result<String>;
    /// 非表对象的定义（函数 / 存储过程 / 触发器 / 事件 / 索引）。
    /// 默认退回 `table_ddl`，各驱动按需覆盖。
    async fn object_ddl(&self, db: &str, name: &str, _kind: &str) -> Result<String> {
        self.table_ddl(db, name).await
    }

    /// 服务器进程列表（SQLite 等嵌入式库返回空）
    async fn server_processes(&self) -> Result<Vec<ProcessRow>> {
        Ok(Vec::new())
    }

    /// 终止某个服务器进程
    async fn server_kill(&self, _id: &str) -> Result<()> {
        Err(crate::error::AppError::msg("该数据源不支持终止会话"))
    }

    /// 服务器状态指标（键值对）
    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        Ok(Vec::new())
    }

    /// 服务器配置变量（键值对）
    async fn server_variables(&self) -> Result<Vec<(String, String)>> {
        Ok(Vec::new())
    }

    /// 删除任意对象（表 / 视图 / 函数 / 存储过程 / 触发器 / 事件 / 序列）
    async fn drop_object(&self, db: &str, name: &str, kind: &str) -> Result<()> {
        let kw = match kind {
            "view" => "VIEW",
            "function" => "FUNCTION",
            "procedure" => "PROCEDURE",
            "trigger" => "TRIGGER",
            "event" => "EVENT",
            "sequence" => "SEQUENCE",
            "package" => "PACKAGE",
            "type" => "TYPE",
            "tablespace" => "TABLESPACE",
            "extension" => "EXTENSION",
            "index" => {
                return Err(crate::error::AppError::msg("索引请通过表设计器删除"));
            }
            _ => "TABLE",
        };
        let d = self.dialect();
        let target = if matches!(kind, "tablespace" | "extension") {
            d.quote(name)
        } else {
            d.qualify(db, name)
        };
        let if_exists = if kind == "tablespace" {
            ""
        } else {
            " IF EXISTS"
        };
        self.exec(&format!("DROP {kw}{if_exists} {target}")).await?;
        Ok(())
    }
    async fn primary_key(&self, db: &str, table: &str) -> Result<Vec<String>>;

    async fn close(&self);

    /// Redis 专用：返回底层客户端，供 Pub/Sub 等需要独立连接的场景使用。
    fn redis_client(&self) -> Option<::redis::Client> {
        None
    }

    /// Redis 专用：SCAN 键（带类型）。`kind` 非空时只扫该类型（Redis 6+）。
    async fn redis_scan(
        &self,
        _db: &str,
        _pattern: &str,
        _cursor: &str,
        _count: u64,
        _kind: Option<&str>,
    ) -> Result<RedisScanPage> {
        Err(crate::error::AppError::msg("当前数据源不支持 Redis SCAN"))
    }

    /// Redis 专用：读取单个 key 的完整内容。
    async fn redis_key_detail(&self, _db: &str, _key: &str) -> Result<RedisKeyDetail> {
        Err(crate::error::AppError::msg(
            "当前数据源不支持 Redis key 详情",
        ))
    }

    /// MongoDB 专用：返回底层客户端，供导入 / 导出使用。
    fn mongo_client(&self) -> Option<mongodb::Client> {
        None
    }

    /// MongoDB 专用：当前选中的数据库（用户 / 角色管理用）。
    fn mongo_current_db(&self) -> Option<String> {
        None
    }
}

#[async_trait]
pub trait Driver: Send + Sync {
    #[allow(dead_code)]
    fn kind(&self) -> DbKind;
    async fn test(&self, cfg: &ConnConfig) -> Result<String>;
    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn Connection>>;
}

static MYSQL_DRIVER: mysql::MySqlDriver = mysql::MySqlDriver;
static POSTGRES_DRIVER: postgres::PostgresDriver = postgres::PostgresDriver {
    kind: DbKind::Postgres,
};
static GAUSS_DRIVER: postgres::PostgresDriver = postgres::PostgresDriver {
    kind: DbKind::Gauss,
};
static SQLITE_DRIVER: sqlite::SqliteDriver = sqlite::SqliteDriver;
static SQLSERVER_DRIVER: sqlserver::SqlServerDriver = sqlserver::SqlServerDriver;
static REDIS_DRIVER: redis::RedisDriver = redis::RedisDriver;
static MONGO_DRIVER: mongo::MongoDriver = mongo::MongoDriver;
static ORACLE_DRIVER: oracle::OracleDriver = oracle::OracleDriver;
static SNOWFLAKE_DRIVER: snowflake::SnowflakeDriver = snowflake::SnowflakeDriver;
static DM_DRIVER: dm::DmDriver = dm::DmDriver;

pub fn driver_for(kind: DbKind) -> Result<&'static dyn Driver> {
    // 所有驱动都可能在 TLS 路径用到 rustls；这里兜底安装 ring 后端，
    // 保证 CLI / 集成测试 / 直接调用驱动时也不会因为缺少 CryptoProvider 而 panic。
    crate::init_crypto_provider();
    match kind {
        DbKind::Mysql | DbKind::Mariadb => Ok(&MYSQL_DRIVER),
        DbKind::Postgres => Ok(&POSTGRES_DRIVER),
        DbKind::Sqlite => Ok(&SQLITE_DRIVER),
        DbKind::SqlServer => Ok(&SQLSERVER_DRIVER),
        DbKind::Redis => Ok(&REDIS_DRIVER),
        DbKind::Mongo => Ok(&MONGO_DRIVER),
        DbKind::Gauss => Ok(&GAUSS_DRIVER),
        DbKind::Oracle => Ok(&ORACLE_DRIVER),
        DbKind::Snowflake => Ok(&SNOWFLAKE_DRIVER),
        DbKind::Dm => Ok(&DM_DRIVER),
    }
}

/// 收集型 sink：把流式结果收集成 Vec，供内部复用
#[derive(Default)]
pub struct CollectSink {
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<CellValue>>,
    pub max_rows: u64,
    pub truncated: bool,
}

impl PageSink for CollectSink {
    fn started(&mut self, _q: &str, _i: usize, _sql: &str, columns: &[ColumnMeta]) {
        self.columns = columns.to_vec();
    }
    fn page(&mut self, _i: usize, rows: Vec<Vec<CellValue>>) {
        for r in rows {
            if self.rows.len() as u64 >= self.max_rows {
                self.truncated = true;
                break;
            }
            self.rows.push(r);
        }
    }
    fn finished(&mut self, _i: usize, _s: &ExecSummary) {}
    fn failed(&mut self, _m: &str) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integer_wire_roundtrip() {
        for value in [
            CellValue::Int(i64::MIN),
            CellValue::Int(i64::MAX),
            CellValue::UInt(u64::MAX),
        ] {
            let json = serde_json::to_value(&value).unwrap();
            assert_eq!(json["v"].as_str(), value.as_text().as_deref());
            let restored: CellValue = serde_json::from_value(json).unwrap();
            assert_eq!(restored.as_text(), value.as_text());
        }
        assert_eq!(serde_json::to_value(CellValue::Int(42)).unwrap()["v"], 42);
        assert!(serde_json::from_str::<CellValue>(r#"{"t":"UInt","v":"-1"}"#).is_err());
    }

    #[test]
    fn capabilities_match_reality() {
        assert_eq!(
            capabilities_for(DbKind::Postgres).debug,
            DebugLevel::ServerBreakpoint
        );
        assert_eq!(capabilities_for(DbKind::Mysql).debug, DebugLevel::Simulated);
        assert_eq!(
            capabilities_for(DbKind::Redis).cancel,
            CancelLevel::Cooperative
        );
        assert_eq!(
            capabilities_for(DbKind::Mongo).cancel,
            CancelLevel::ServerKill
        );
        assert_eq!(
            capabilities_for(DbKind::Snowflake).cancel,
            CancelLevel::ServerKill
        );
        assert_eq!(
            capabilities_for(DbKind::Oracle).cancel,
            CancelLevel::ServerKill
        );
        assert!(!capabilities_for(DbKind::Sqlite).streaming);
    }

    #[test]
    fn dbkind_serde_matches_frontend() {
        // 前端 / 配置文件一直用 "mongodb"，不能序列化成 "mongo"
        assert_eq!(
            serde_json::to_string(&DbKind::Mongo).unwrap(),
            "\"mongodb\""
        );
        assert_eq!(
            serde_json::from_str::<DbKind>("\"mongodb\"").unwrap(),
            DbKind::Mongo
        );
        // 兼容旧数据
        assert_eq!(
            serde_json::from_str::<DbKind>("\"mongo\"").unwrap(),
            DbKind::Mongo
        );
        assert_eq!(
            serde_json::to_string(&DbKind::SqlServer).unwrap(),
            "\"sqlserver\""
        );
    }
}
