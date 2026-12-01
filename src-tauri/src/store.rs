//! 本地元数据存储（SQLite）：连接配置、查询历史、UI 状态。
//!
//! 密码只存 DPAPI 加密后的密文（`password_enc`），永不明文落盘。

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection as SqliteConn, params};
use serde::{Deserialize, Serialize};

use crate::crypto;
use crate::driver::{ConnConfig, DbKind};
use crate::error::{AppError, Result};

/// 前端提交的 SSH 配置（含明文密钥，仅保存时出现）
#[derive(Debug, Clone, Deserialize)]
pub struct SshInput {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub username: String,
    /// "password" | "key"
    #[serde(default)]
    pub auth_type: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub passphrase: Option<String>,
}

fn default_ssh_port() -> u16 {
    22
}

/// 返回给前端的 SSH 元信息（不含密钥）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SshMeta {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub key_path: Option<String>,
    /// 密钥库里是否已有密钥
    #[serde(default)]
    pub has_secret: bool,
}

/// 前端提交的代理配置（含明文密码，仅保存时出现）
#[derive(Debug, Clone, Deserialize)]
pub struct ProxyInput {
    #[serde(default = "default_proxy_kind")]
    pub kind: String,
    pub host: String,
    #[serde(default = "default_proxy_port")]
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

fn default_proxy_kind() -> String {
    "socks5".into()
}

fn default_proxy_port() -> u16 {
    1080
}

/// 返回给前端的代理元信息（不含密码）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProxyMeta {
    pub kind: String,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    #[serde(default)]
    pub has_secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionRow {
    pub id: String,
    pub name: String,
    pub kind: DbKind,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub database: Option<String>,
    pub ssl: bool,
    pub ssl_mode: String,
    pub ssl_ca: Option<String>,
    pub ssl_cert: Option<String>,
    pub ssl_key: Option<String>,
    pub charset: Option<String>,
    pub connect_timeout_secs: Option<u64>,
    pub color: Option<String>,
    pub group_name: Option<String>,
    pub file: Option<String>,
    pub ssh: Option<SshMeta>,
    pub proxy: Option<ProxyMeta>,
    /// 使用旧版 SQL 语法（MySQL 5.7 / PostgreSQL 9.x）
    #[serde(default)]
    pub legacy_syntax: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConnectionInput {
    pub id: Option<String>,
    pub name: String,
    pub kind: DbKind,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub username: String,
    /// 明文密码，仅在保存时出现，落盘前加密
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub ssl: bool,
    #[serde(default)]
    pub ssl_mode: Option<String>,
    #[serde(default)]
    pub ssl_ca: Option<String>,
    #[serde(default)]
    pub ssl_cert: Option<String>,
    #[serde(default)]
    pub ssl_key: Option<String>,
    #[serde(default)]
    pub charset: Option<String>,
    #[serde(default)]
    pub connect_timeout_secs: Option<u64>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub group_name: Option<String>,
    /// SQLite 文件路径
    #[serde(default)]
    pub file: Option<String>,
    /// SSH 隧道配置
    #[serde(default)]
    pub ssh: Option<SshInput>,
    #[serde(default)]
    pub proxy: Option<ProxyInput>,
    /// 使用旧版 SQL 语法（MySQL 5.7 / PostgreSQL 9.x）
    #[serde(default)]
    pub legacy_syntax: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryRow {
    pub id: i64,
    pub connection_id: String,
    pub sql: String,
    pub started_at: i64,
    pub duration_ms: i64,
    pub row_count: i64,
    pub success: bool,
    pub error: Option<String>,
}

pub struct Store {
    conn: Mutex<SqliteConn>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = SqliteConn::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let store = Store {
            conn: Mutex::new(conn),
        };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);

            CREATE TABLE IF NOT EXISTS connections (
              id            TEXT PRIMARY KEY,
              name          TEXT NOT NULL,
              kind          TEXT NOT NULL,
              host          TEXT NOT NULL DEFAULT '',
              port          INTEGER NOT NULL DEFAULT 0,
              username      TEXT NOT NULL DEFAULT '',
              password_enc  TEXT NOT NULL DEFAULT '',
              db_name       TEXT,
              file_path     TEXT,
              ssh_json      TEXT,
              ssl           INTEGER NOT NULL DEFAULT 0,
              ssl_mode      TEXT NOT NULL DEFAULT '',
              ssl_ca        TEXT,
              ssl_cert      TEXT,
              ssl_key       TEXT,
              charset       TEXT,
              connect_timeout INTEGER,
              color         TEXT,
              group_name    TEXT,
              legacy_syntax INTEGER NOT NULL DEFAULT 0,
              created_at    INTEGER NOT NULL,
              updated_at    INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS query_history (
              id            INTEGER PRIMARY KEY AUTOINCREMENT,
              connection_id TEXT NOT NULL,
              sql           TEXT NOT NULL,
              started_at    INTEGER NOT NULL,
              duration_ms   INTEGER NOT NULL DEFAULT 0,
              row_count     INTEGER NOT NULL DEFAULT 0,
              success       INTEGER NOT NULL DEFAULT 1,
              error         TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_history_time ON query_history(started_at DESC);

            CREATE TABLE IF NOT EXISTS ui_state (
              key   TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );
            "#,
        )?;
        // 兼容旧库：逐列补齐（已存在时忽略错误）
        for ddl in [
            "ALTER TABLE connections ADD COLUMN file_path TEXT",
            "ALTER TABLE connections ADD COLUMN ssh_json TEXT",
            "ALTER TABLE connections ADD COLUMN ssl_mode TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE connections ADD COLUMN ssl_ca TEXT",
            "ALTER TABLE connections ADD COLUMN ssl_cert TEXT",
            "ALTER TABLE connections ADD COLUMN ssl_key TEXT",
            "ALTER TABLE connections ADD COLUMN charset TEXT",
            "ALTER TABLE connections ADD COLUMN connect_timeout INTEGER",
            "ALTER TABLE connections ADD COLUMN proxy_json TEXT",
            "ALTER TABLE connections ADD COLUMN legacy_syntax INTEGER NOT NULL DEFAULT 0",
        ] {
            let _ = conn.execute(ddl, []);
        }
        Ok(())
    }

    pub fn list_connections(&self) -> Result<Vec<ConnectionRow>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, kind, host, port, username, db_name, ssl, color, group_name,
                    file_path, ssh_json, created_at,
                    ssl_mode, ssl_ca, ssl_cert, ssl_key, charset, connect_timeout,
                    proxy_json, legacy_syntax
             FROM connections ORDER BY name COLLATE NOCASE",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ConnectionRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: parse_kind(&r.get::<_, String>(2)?),
                    host: r.get(3)?,
                    port: r.get::<_, i64>(4)? as u16,
                    username: r.get(5)?,
                    database: r.get(6)?,
                    ssl: r.get::<_, i64>(7)? != 0,
                    ssl_mode: r.get::<_, Option<String>>(13)?.unwrap_or_default(),
                    ssl_ca: r.get(14)?,
                    ssl_cert: r.get(15)?,
                    ssl_key: r.get(16)?,
                    charset: r.get(17)?,
                    connect_timeout_secs: r.get::<_, Option<i64>>(18)?.map(|v| v as u64),
                    color: r.get(8)?,
                    group_name: r.get(9)?,
                    file: r.get(10)?,
                    ssh: r
                        .get::<_, Option<String>>(11)?
                        .and_then(|j| serde_json::from_str::<SshMeta>(&j).ok()),
                    proxy: r
                        .get::<_, Option<String>>(19)?
                        .and_then(|j| serde_json::from_str::<ProxyMeta>(&j).ok()),
                    legacy_syntax: r.get::<_, i64>(20)? != 0,
                    created_at: r.get(12)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn save_connection(&self, input: ConnectionInput) -> Result<ConnectionRow> {
        let now = chrono::Utc::now().timestamp();
        let id = input
            .id
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let port = input.port.unwrap_or_else(|| input.kind.default_port());
        let kind_str = kind_str(input.kind);

        let conn = self.conn.lock().unwrap();
        let existing_pwd: Option<String> = conn
            .query_row(
                "SELECT password_enc FROM connections WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .ok();
        // 更新时保留原始创建时间，别让「编辑连接」把它改成今天
        let existing_created: Option<i64> = conn
            .query_row(
                "SELECT created_at FROM connections WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .ok();

        // 只有显式传了密码才更新，否则沿用旧密文
        let password_enc = match &input.password {
            Some(p) if !p.is_empty() => crypto::seal(&id, p)?,
            _ => existing_pwd.unwrap_or_default(),
        };

        // SSH：密钥单独存系统密钥库，元信息存 JSON
        let (ssh_json, ssh_meta) = match &input.ssh {
            Some(si) if !si.host.trim().is_empty() => {
                let secret = match si.auth_type.as_str() {
                    "key" => si.passphrase.clone().unwrap_or_default(),
                    _ => si.password.clone().unwrap_or_default(),
                };
                let has_secret = if secret.is_empty() {
                    // 留空 = 保留旧密钥
                    conn.query_row(
                        "SELECT ssh_json FROM connections WHERE id = ?1",
                        params![id],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .ok()
                    .flatten()
                    .and_then(|j| serde_json::from_str::<SshMeta>(&j).ok())
                    .map(|m| m.has_secret)
                    .unwrap_or(false)
                } else {
                    crypto::seal(&format!("{id}:ssh"), &secret)?;
                    true
                };
                let meta = SshMeta {
                    host: si.host.clone(),
                    port: si.port,
                    username: si.username.clone(),
                    auth_type: if si.auth_type.is_empty() {
                        "password".into()
                    } else {
                        si.auth_type.clone()
                    },
                    key_path: si.key_path.clone(),
                    has_secret,
                };
                (
                    Some(serde_json::to_string(&meta).unwrap_or_default()),
                    Some(meta),
                )
            }
            _ => {
                crypto::forget(&format!("{id}:ssh"));
                (None, None)
            }
        };

        // 代理：密码同样进系统密钥库，元信息存 JSON
        let (proxy_json, proxy_meta) = match &input.proxy {
            Some(pi) if !pi.host.trim().is_empty() => {
                let secret = pi.password.clone().unwrap_or_default();
                let has_secret = if secret.is_empty() {
                    // 留空 = 保留旧密码
                    conn.query_row(
                        "SELECT proxy_json FROM connections WHERE id = ?1",
                        params![id],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .ok()
                    .flatten()
                    .and_then(|j| serde_json::from_str::<ProxyMeta>(&j).ok())
                    .map(|m| m.has_secret)
                    .unwrap_or(false)
                } else {
                    crypto::seal(&format!("{id}:proxy"), &secret)?;
                    true
                };
                let meta = ProxyMeta {
                    kind: if pi.kind.trim().is_empty() {
                        "socks5".into()
                    } else {
                        pi.kind.trim().to_ascii_lowercase()
                    },
                    host: pi.host.trim().to_string(),
                    port: pi.port,
                    username: pi.username.clone().filter(|u| !u.trim().is_empty()),
                    has_secret,
                };
                (
                    Some(serde_json::to_string(&meta).unwrap_or_default()),
                    Some(meta),
                )
            }
            _ => {
                crypto::forget(&format!("{id}:proxy"));
                (None, None)
            }
        };

        conn.execute(
            "INSERT INTO connections
               (id, name, kind, host, port, username, password_enc, db_name, file_path, ssh_json,
                proxy_json, legacy_syntax,
                ssl, ssl_mode, ssl_ca, ssl_cert, ssl_key, charset, connect_timeout,
                color, group_name, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                     ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?22)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name, kind = excluded.kind, host = excluded.host,
               port = excluded.port, username = excluded.username,
               password_enc = excluded.password_enc, db_name = excluded.db_name,
               file_path = excluded.file_path,
               ssh_json = excluded.ssh_json,
               proxy_json = excluded.proxy_json,
               legacy_syntax = excluded.legacy_syntax,
               ssl = excluded.ssl, ssl_mode = excluded.ssl_mode,
               ssl_ca = excluded.ssl_ca, ssl_cert = excluded.ssl_cert,
               ssl_key = excluded.ssl_key, charset = excluded.charset,
               connect_timeout = excluded.connect_timeout,
               color = excluded.color,
               group_name = excluded.group_name, updated_at = excluded.updated_at",
            params![
                id,
                input.name,
                kind_str,
                input.host,
                port as i64,
                input.username,
                password_enc,
                input.database,
                input.file,
                ssh_json,
                proxy_json,
                input.legacy_syntax.unwrap_or(false) as i64,
                input.ssl as i64,
                input.ssl_mode.clone().unwrap_or_default(),
                input.ssl_ca,
                input.ssl_cert,
                input.ssl_key,
                input.charset,
                input.connect_timeout_secs.map(|v| v as i64),
                input.color,
                input.group_name,
                now
            ],
        )?;

        Ok(ConnectionRow {
            id,
            name: input.name,
            kind: input.kind,
            host: input.host,
            port,
            username: input.username,
            database: input.database,
            ssl: input.ssl,
            ssl_mode: input.ssl_mode.unwrap_or_default(),
            ssl_ca: input.ssl_ca,
            ssl_cert: input.ssl_cert,
            ssl_key: input.ssl_key,
            charset: input.charset,
            connect_timeout_secs: input.connect_timeout_secs,
            color: input.color,
            group_name: input.group_name,
            file: input.file,
            ssh: ssh_meta,
            proxy: proxy_meta,
            legacy_syntax: input.legacy_syntax.unwrap_or(false),
            created_at: existing_created.unwrap_or(now),
        })
    }

    pub fn delete_connection(&self, id: &str) -> Result<()> {
        {
            let conn = self.conn.lock().unwrap();
            conn.execute("DELETE FROM connections WHERE id = ?1", params![id])?;
        }
        // 同步清理系统密钥库里的密码 / SSH 密钥 / 代理密码
        crypto::forget(id);
        crypto::forget(&format!("{id}:ssh"));
        crypto::forget(&format!("{id}:proxy"));
        Ok(())
    }

    /// 取出可直接用于建立连接的配置（密码已解密）
    pub fn conn_config(&self, id: &str) -> Result<ConnConfig> {
        let conn = self.conn.lock().unwrap();
        let (
            kind,
            host,
            port,
            username,
            pwd_enc,
            db_name,
            ssl,
            file_path,
            ssh_json,
            ssl_mode,
            ssl_ca,
            ssl_cert,
            ssl_key,
            charset,
            connect_timeout,
            proxy_json,
            legacy_syntax,
        ) = conn.query_row(
            "SELECT kind, host, port, username, password_enc, db_name, ssl, file_path, ssh_json,
                    ssl_mode, ssl_ca, ssl_cert, ssl_key, charset, connect_timeout, proxy_json,
                    legacy_syntax
             FROM connections WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)? as u16,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, i64>(6)? != 0,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, Option<String>>(9)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, Option<String>>(12)?,
                    r.get::<_, Option<String>>(13)?,
                    r.get::<_, Option<i64>>(14)?.map(|v| v as u64),
                    r.get::<_, Option<String>>(15)?,
                    r.get::<_, i64>(16)? != 0,
                ))
            },
        )?;
        // SSH 配置：密钥从系统密钥库取
        let ssh = match ssh_json.and_then(|j| serde_json::from_str::<SshMeta>(&j).ok()) {
            Some(meta) => {
                let secret = if meta.has_secret {
                    crypto::open(&format!("{id}:ssh"), "keyring:v1").unwrap_or_default()
                } else {
                    String::new()
                };
                let auth = if meta.auth_type == "key" {
                    crate::ssh::SshAuth::Key {
                        path: meta.key_path.clone().unwrap_or_default(),
                        passphrase: if secret.is_empty() {
                            None
                        } else {
                            Some(secret)
                        },
                    }
                } else {
                    crate::ssh::SshAuth::Password { password: secret }
                };
                Some(crate::ssh::SshConfig {
                    host: meta.host,
                    port: meta.port,
                    username: meta.username,
                    auth,
                    strict_host_key: false,
                })
            }
            None => None,
        };

        // 代理：密码从系统密钥库取
        let proxy = match proxy_json.and_then(|j| serde_json::from_str::<ProxyMeta>(&j).ok()) {
            Some(meta) if !meta.host.trim().is_empty() => {
                let secret = if meta.has_secret {
                    crypto::open(&format!("{id}:proxy"), "keyring:v1").unwrap_or_default()
                } else {
                    String::new()
                };
                Some(crate::proxy::ProxyConfig {
                    kind: meta.kind,
                    host: meta.host,
                    port: meta.port,
                    username: meta.username,
                    password: if secret.is_empty() {
                        None
                    } else {
                        Some(secret)
                    },
                })
            }
            _ => None,
        };

        Ok(ConnConfig {
            kind: parse_kind(&kind),
            host,
            port,
            username,
            password: crypto::open(id, &pwd_enc)?,
            database: db_name,
            ssl,
            ssl_mode,
            ssl_ca,
            ssl_cert,
            ssl_key,
            charset,
            connect_timeout_secs: connect_timeout,
            file: file_path,
            ssh,
            proxy,
            legacy_syntax,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_history(
        &self,
        connection_id: &str,
        sql: &str,
        started_at: i64,
        duration_ms: i64,
        row_count: i64,
        success: bool,
        error: Option<&str>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO query_history
               (connection_id, sql, started_at, duration_ms, row_count, success, error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                connection_id,
                sql,
                started_at,
                duration_ms,
                row_count,
                success as i64,
                error
            ],
        )?;
        Ok(())
    }

    pub fn list_history(&self, limit: i64) -> Result<Vec<HistoryRow>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, connection_id, sql, started_at, duration_ms, row_count, success, error
             FROM query_history ORDER BY started_at DESC LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit], |r| {
                Ok(HistoryRow {
                    id: r.get(0)?,
                    connection_id: r.get(1)?,
                    sql: r.get(2)?,
                    started_at: r.get(3)?,
                    duration_ms: r.get(4)?,
                    row_count: r.get(5)?,
                    success: r.get::<_, i64>(6)? != 0,
                    error: r.get(7)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }
}

fn kind_str(k: DbKind) -> String {
    match k {
        DbKind::Mysql => "mysql",
        DbKind::Mariadb => "mariadb",
        DbKind::Postgres => "postgres",
        DbKind::Gauss => "gauss",
        DbKind::Sqlite => "sqlite",
        DbKind::SqlServer => "sqlserver",
        DbKind::Redis => "redis",
        DbKind::Mongo => "mongodb",
        DbKind::Oracle => "oracle",
        DbKind::Snowflake => "snowflake",
        DbKind::Dm => "dm",
    }
    .to_string()
}

fn parse_kind(s: &str) -> DbKind {
    match s {
        "mariadb" => DbKind::Mariadb,
        "postgres" => DbKind::Postgres,
        "gauss" => DbKind::Gauss,
        "sqlite" => DbKind::Sqlite,
        "sqlserver" => DbKind::SqlServer,
        "redis" => DbKind::Redis,
        "mongodb" => DbKind::Mongo,
        "oracle" => DbKind::Oracle,
        "snowflake" => DbKind::Snowflake,
        "dm" => DbKind::Dm,
        _ => DbKind::Mysql,
    }
}

impl Store {
    pub fn get_ui_state(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        let v = conn
            .query_row(
                "SELECT value FROM ui_state WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .ok();
        Ok(v)
    }

    pub fn set_ui_state(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO ui_state (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }
}

impl Store {
    pub fn require_connection(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM connections WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )?;
        if n == 0 {
            return Err(AppError::msg(format!("连接不存在: {id}")));
        }
        Ok(())
    }
}
