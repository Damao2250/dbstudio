//! 用户 / 权限管理。
//!
//! MySQL：`mysql.user` + `SHOW GRANTS`，支持 CREATE USER / DROP USER / GRANT / REVOKE。
//! PostgreSQL：`pg_roles` + `information_schema`，支持 CREATE ROLE / DROP ROLE / GRANT。
//! SQLite：嵌入式库没有用户概念，返回空并给出提示。
//!
//! 所有用户输入都经过校验（标识符转义、禁止分号），不直接拼接原始字符串。

use serde::{Deserialize, Serialize};

use crate::driver::{Connection, DbKind};
use crate::error::{AppError, Result};

use mongodb::bson::doc as mdoc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserRow {
    pub name: String,
    /// MySQL 的 host 部分；PG 为空
    pub host: String,
    pub is_super: bool,
    pub can_login: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct UserSpec {
    pub name: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub superuser: bool,
    #[serde(default)]
    pub can_login: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct GrantSpec {
    pub name: String,
    #[serde(default)]
    pub host: String,
    /// 权限列表，如 ["SELECT", "INSERT"]
    pub privileges: Vec<String>,
    /// 作用域：MySQL `*.*` / `db.*` / `db.tbl`；PG `DATABASE db` / `TABLE a.b`
    pub scope: String,
    #[serde(default)]
    pub with_grant: bool,
}

// ---------------------------------------------------------------- 校验

/// 只允许字母数字下划线中文和少量符号，杜绝注入
fn safe_ident(s: &str) -> Result<&str> {
    if s.is_empty() {
        return Err(AppError::msg("名称不能为空"));
    }
    if s.len() > 128 {
        return Err(AppError::msg("名称过长"));
    }
    if s.chars()
        .any(|c| c == ';' || c == '\'' || c == '"' || c == '`' || c == '\\' || c.is_control())
    {
        return Err(AppError::msg(format!("名称含非法字符：{s}")));
    }
    Ok(s)
}

/// 作用域：`*.*` / `db.*` / `db.tbl` / `DATABASE x` / `TABLE a.b` / `SCHEMA x`
fn safe_scope(s: &str) -> Result<&str> {
    let t = s.trim();
    if t.is_empty() {
        return Err(AppError::msg("作用域不能为空"));
    }
    if t.chars()
        .any(|c| c == ';' || c == '\'' || c == '"' || c == '\\' || c.is_control())
    {
        return Err(AppError::msg(format!("作用域含非法字符：{s}")));
    }
    // 反引号是 MySQL 的标识符引号（`my-db`.*），允许但必须成对
    if !t.matches('`').count().is_multiple_of(2) {
        return Err(AppError::msg(format!("作用域里的反引号不成对：{s}")));
    }
    Ok(t)
}

/// 权限关键字白名单
const PRIVS: &[&str] = &[
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "DROP",
    "ALTER",
    "INDEX",
    "REFERENCES",
    "EXECUTE",
    "CREATE VIEW",
    "SHOW VIEW",
    "TRIGGER",
    "CREATE ROUTINE",
    "ALTER ROUTINE",
    "EVENT",
    "CREATE TEMPORARY TABLES",
    "LOCK TABLES",
    "PROCESS",
    "RELOAD",
    "REPLICATION CLIENT",
    "ALL PRIVILEGES",
    "CONNECT",
    "TEMPORARY",
    "USAGE",
];

fn check_privs(privs: &[String]) -> Result<Vec<String>> {
    if privs.is_empty() {
        return Err(AppError::msg("至少选择一个权限"));
    }
    let mut out = Vec::new();
    for p in privs {
        let up = p.trim().to_ascii_uppercase();
        if !PRIVS.contains(&up.as_str()) {
            return Err(AppError::msg(format!("不支持的权限：{p}")));
        }
        out.push(up);
    }
    Ok(out)
}

fn quote_pg(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn quote_ss(s: &str) -> String {
    format!("[{}]", s.replace(']', "]]"))
}

/// Redis 命令参数：单引号包裹，反斜杠和单引号转义。
fn redis_arg(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// 当前 MongoDB 数据库（用户 / 角色管理用）。
fn mongo_db(conn: &dyn Connection) -> Result<mongodb::Database> {
    let client = conn
        .mongo_client()
        .ok_or_else(|| AppError::msg("当前连接不是 MongoDB"))?;
    let db = conn.mongo_current_db().unwrap_or_else(|| "admin".into());
    Ok(client.database(&db))
}

/// 把 SQL 权限名映射成 MongoDB 内建角色。
fn mongo_roles(privs: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in privs {
        let role = match p.trim().to_ascii_uppercase().as_str() {
            "ALL PRIVILEGES" => "dbOwner",
            "SELECT" | "SHOW VIEW" | "USAGE" => "read",
            "INSERT"
            | "UPDATE"
            | "DELETE"
            | "CREATE"
            | "DROP"
            | "ALTER"
            | "INDEX"
            | "REFERENCES"
            | "TRIGGER"
            | "CREATE VIEW"
            | "CREATE ROUTINE"
            | "ALTER ROUTINE"
            | "EVENT"
            | "CREATE TEMPORARY TABLES"
            | "LOCK TABLES"
            | "EXECUTE" => "readWrite",
            _ => "read",
        };
        if !out.iter().any(|x| x == role) {
            out.push(role.to_string());
        }
    }
    out
}

/// 把 SQL 权限名映射成 Redis ACL 类别。
fn redis_acl_categories(privs: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in privs {
        let cat = match p.trim().to_ascii_uppercase().as_str() {
            "ALL PRIVILEGES" => "@all",
            "SELECT" | "SHOW VIEW" | "USAGE" => "@read",
            "INSERT"
            | "UPDATE"
            | "DELETE"
            | "CREATE"
            | "DROP"
            | "ALTER"
            | "INDEX"
            | "REFERENCES"
            | "TRIGGER"
            | "CREATE VIEW"
            | "CREATE ROUTINE"
            | "ALTER ROUTINE"
            | "EVENT"
            | "CREATE TEMPORARY TABLES"
            | "LOCK TABLES" => "@write",
            "EXECUTE" => "@scripting",
            "PROCESS" | "RELOAD" | "REPLICATION CLIENT" => "@admin",
            "CONNECT" | "TEMPORARY" => "@connection",
            _ => "@read",
        };
        if !out.iter().any(|x| x == cat) {
            out.push(cat.to_string());
        }
    }
    out
}

/// 字符串字面量转义（方言相关）。
///
/// - MySQL / MariaDB：反斜杠在字符串里本身是转义符，必须写成两个
/// - PostgreSQL（standard_conforming_strings=on，9.1+ 默认）/ SQLite：
///   反斜杠就是普通字符，只需处理单引号；多转义一次会把密码改坏
fn escape_str(s: &str, kind: DbKind) -> String {
    match kind {
        DbKind::Mysql | DbKind::Mariadb => s.replace('\\', "\\\\").replace('\'', "''"),
        _ => s.replace('\'', "''"),
    }
}

// ---------------------------------------------------------------- 查询

pub async fn list(conn: &dyn Connection) -> Result<Vec<UserRow>> {
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT User, Host, \
                            IF(Super_priv = 'Y', 1, 0), \
                            IF(account_locked = 'N', 1, 0) \
                     FROM mysql.user ORDER BY User, Host",
                    5000,
                )
                .await?;
            Ok(rows
                .into_iter()
                .map(|r| UserRow {
                    name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
                    host: r.get(1).and_then(|c| c.as_text()).unwrap_or_default(),
                    is_super: r.get(2).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    can_login: r.get(3).and_then(|c| c.as_text()).as_deref() == Some("1"),
                })
                .collect())
        }
        DbKind::Postgres | DbKind::Gauss => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT rolname, '', \
                            CASE WHEN rolsuper THEN '1' ELSE '0' END, \
                            CASE WHEN rolcanlogin THEN '1' ELSE '0' END \
                     FROM pg_roles WHERE rolname NOT LIKE 'pg\\_%' ORDER BY rolname",
                    5000,
                )
                .await?;
            Ok(rows
                .into_iter()
                .map(|r| UserRow {
                    name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
                    host: String::new(),
                    is_super: r.get(2).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    can_login: r.get(3).and_then(|c| c.as_text()).as_deref() == Some("1"),
                })
                .collect())
        }
        DbKind::SqlServer => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT name, '', \
                            CASE WHEN ISNULL(IS_SRVROLEMEMBER('sysadmin', name), 0) = 1 THEN '1' ELSE '0' END, \
                            CASE WHEN is_disabled = 0 THEN '1' ELSE '0' END \
                     FROM sys.server_principals \
                     WHERE type IN ('S','U','G') AND name NOT LIKE '##%' \
                     ORDER BY name",
                    5000,
                )
                .await?;
            Ok(rows
                .into_iter()
                .map(|r| UserRow {
                    name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
                    host: String::new(),
                    is_super: r.get(2).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    can_login: r.get(3).and_then(|c| c.as_text()).as_deref() == Some("1"),
                })
                .collect())
        }
        DbKind::Redis => {
            let (_, rows) = conn.query_rows("ACL LIST", 5000).await?;
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .filter_map(|line| {
                    let mut it = line.split_whitespace();
                    if it.next()? != "user" {
                        return None;
                    }
                    let name = it.next()?.to_string();
                    let rest: Vec<&str> = it.collect();
                    Some(UserRow {
                        name,
                        host: String::new(),
                        is_super: rest.iter().any(|t| *t == "+@all" || *t == "allcommands"),
                        can_login: rest.contains(&"on"),
                    })
                })
                .collect())
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            let info = db
                .run_command(mdoc! { "usersInfo": 1 })
                .await
                .map_err(|e| AppError::msg(format!("MongoDB usersInfo 失败：{e}")))?;
            let users = info.get_array("users").cloned().unwrap_or_default();
            Ok(users
                .iter()
                .filter_map(|b| b.as_document())
                .map(|d| {
                    let roles = d.get_array("roles").cloned().unwrap_or_default();
                    let is_super = roles.iter().any(|r| {
                        r.as_document()
                            .and_then(|x| x.get_str("role").ok())
                            .is_some_and(|r| r == "root" || r == "userAdminAnyDatabase")
                    });
                    UserRow {
                        name: d.get_str("user").unwrap_or("").to_string(),
                        host: String::new(),
                        is_super,
                        can_login: true,
                    }
                })
                .collect())
        }
        DbKind::Oracle => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT username, '', \
                            CASE WHEN username IN ('SYS','SYSTEM') THEN '1' ELSE '0' END, \
                            CASE WHEN account_status = 'OPEN' THEN '1' ELSE '0' END \
                     FROM all_users ORDER BY username",
                    5000,
                )
                .await?;
            Ok(rows
                .into_iter()
                .map(|r| UserRow {
                    name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
                    host: String::new(),
                    is_super: r.get(2).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    can_login: r.get(3).and_then(|c| c.as_text()).as_deref() == Some("1"),
                })
                .collect())
        }
        DbKind::Snowflake => {
            let (cols, rows) = conn.query_rows("SHOW USERS", 5000).await?;
            let idx = |name: &str| cols.iter().position(|c| c.name.eq_ignore_ascii_case(name));
            let i_name = idx("name").unwrap_or(0);
            let i_disabled = idx("disabled");
            Ok(rows
                .into_iter()
                .map(|r| {
                    let disabled = i_disabled
                        .and_then(|i| r.get(i))
                        .and_then(|v| v.as_text())
                        .map(|v| v.eq_ignore_ascii_case("true"))
                        .unwrap_or(false);
                    UserRow {
                        name: r.get(i_name).and_then(|v| v.as_text()).unwrap_or_default(),
                        host: String::new(),
                        is_super: false,
                        can_login: !disabled,
                    }
                })
                .filter(|u| !u.name.is_empty())
                .collect())
        }
        DbKind::Dm => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT username, '', \
                            CASE WHEN username IN ('SYS','SYSDBA') THEN '1' ELSE '0' END, \
                            CASE WHEN account_status = 'OPEN' THEN '1' ELSE '0' END \
                     FROM all_users ORDER BY username",
                    5000,
                )
                .await?;
            Ok(rows
                .into_iter()
                .map(|r| UserRow {
                    name: r.first().and_then(|c| c.as_text()).unwrap_or_default(),
                    host: String::new(),
                    is_super: r.get(2).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    can_login: r.get(3).and_then(|c| c.as_text()).as_deref() == Some("1"),
                })
                .collect())
        }
        DbKind::Sqlite => Ok(Vec::new()),
    }
}

pub async fn grants(conn: &dyn Connection, name: &str, host: &str) -> Result<Vec<String>> {
    let name = safe_ident(name)?;
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let host = if host.is_empty() { "%" } else { host };
            safe_ident(host)?;
            let sql = format!(
                "SHOW GRANTS FOR '{}'@'{}'",
                escape_str(name, DbKind::Mysql),
                escape_str(host, DbKind::Mysql)
            );
            let (_, rows) = conn.query_rows(&sql, 500).await?;
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Postgres | DbKind::Gauss => {
            let sql = format!(
                "SELECT grantee || ' | ' || table_schema || '.' || table_name || ' | ' || privilege_type \
                 FROM information_schema.table_privileges WHERE grantee = '{}' \
                 UNION ALL \
                 SELECT grantee || ' | ' || table_catalog || ' | ' || privilege_type \
                 FROM information_schema.role_table_grants WHERE grantee = '{}' LIMIT 1",
                escape_str(name, DbKind::Postgres),
                escape_str(name, DbKind::Postgres)
            );
            let (_, rows) = conn.query_rows(&sql, 500).await?;
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::SqlServer => {
            let sql = format!(
                "SELECT p.state_desc + ' ' + p.permission_name + ' ON ' + \
                        ISNULL(OBJECT_NAME(p.major_id), 'SERVER') \
                 FROM sys.server_permissions p \
                 JOIN sys.server_principals sp ON sp.principal_id = p.grantee_principal_id \
                 WHERE sp.name = '{}'",
                escape_str(name, DbKind::SqlServer)
            );
            let (_, rows) = conn.query_rows(&sql, 500).await?;
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Redis => {
            let (_, rows) = conn.query_rows("ACL LIST", 5000).await?;
            let prefix = format!("user {name} ");
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .find(|line| line.starts_with(&prefix))
                .map(|line| {
                    line[prefix.len()..]
                        .split_whitespace()
                        .map(|s| s.to_string())
                        .collect()
                })
                .unwrap_or_default())
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            let info = db
                .run_command(mdoc! { "usersInfo": name })
                .await
                .map_err(|e| AppError::msg(format!("MongoDB usersInfo 失败：{e}")))?;
            let user = info
                .get_array("users")
                .ok()
                .and_then(|a| a.first())
                .and_then(|b| b.as_document());
            Ok(user
                .and_then(|d| d.get_array("roles").ok())
                .map(|roles| {
                    roles
                        .iter()
                        .filter_map(|r| {
                            let d = r.as_document()?;
                            Some(format!(
                                "{}@{}",
                                d.get_str("role").ok()?,
                                d.get_str("db").ok()?
                            ))
                        })
                        .collect()
                })
                .unwrap_or_default())
        }
        DbKind::Oracle => {
            let sql = format!(
                "SELECT privilege FROM dba_sys_privs WHERE grantee = '{}' \
                 UNION ALL SELECT privilege FROM dba_tab_privs WHERE grantee = '{}'",
                escape_str(name, DbKind::Oracle),
                escape_str(name, DbKind::Oracle)
            );
            let (_, rows) = conn.query_rows(&sql, 500).await.unwrap_or_default();
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Snowflake => {
            let sql = format!("SHOW GRANTS TO USER {}", quote_pg(name));
            let (_, rows) = conn.query_rows(&sql, 500).await.unwrap_or_default();
            Ok(rows
                .into_iter()
                .map(|r| {
                    r.iter()
                        .filter_map(|v| v.as_text())
                        .collect::<Vec<_>>()
                        .join(" | ")
                })
                .filter(|s| !s.is_empty())
                .collect())
        }
        DbKind::Dm => {
            let sql = format!(
                "SELECT privilege FROM dba_sys_privs WHERE grantee = '{}' \
                 UNION ALL SELECT privilege FROM dba_tab_privs WHERE grantee = '{}'",
                escape_str(name, DbKind::Dm),
                escape_str(name, DbKind::Dm)
            );
            let (_, rows) = conn.query_rows(&sql, 500).await.unwrap_or_default();
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Sqlite => Ok(Vec::new()),
    }
}

// ---------------------------------------------------------------- 变更

pub async fn create(conn: &dyn Connection, spec: &UserSpec) -> Result<()> {
    let name = safe_ident(&spec.name)?;
    if spec.password.is_empty() {
        return Err(AppError::msg("密码不能为空"));
    }
    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let host = if spec.host.is_empty() {
                "%"
            } else {
                spec.host.as_str()
            };
            safe_ident(host)?;
            format!(
                "CREATE USER '{}'@'{}' IDENTIFIED BY '{}'",
                escape_str(name, DbKind::Mysql),
                escape_str(host, DbKind::Mysql),
                escape_str(&spec.password, DbKind::Mysql)
            )
        }
        DbKind::Postgres | DbKind::Gauss => {
            let mut s = format!(
                "CREATE ROLE {} {} PASSWORD '{}'",
                quote_pg(name),
                if spec.can_login { "LOGIN" } else { "NOLOGIN" },
                escape_str(&spec.password, DbKind::Postgres)
            );
            if spec.superuser {
                s.push_str(" SUPERUSER");
            }
            s
        }
        DbKind::SqlServer => {
            conn.exec(&format!(
                "CREATE LOGIN {} WITH PASSWORD = N'{}', CHECK_POLICY = OFF",
                quote_ss(name),
                escape_str(&spec.password, DbKind::SqlServer)
            ))
            .await?;
            if !spec.can_login {
                conn.exec(&format!("ALTER LOGIN {} DISABLE", quote_ss(name)))
                    .await?;
            }
            if spec.superuser {
                conn.exec(&format!(
                    "ALTER SERVER ROLE sysadmin ADD MEMBER {}",
                    quote_ss(name)
                ))
                .await?;
            }
            return Ok(());
        }
        DbKind::Redis => {
            let mut cmd = format!(
                "ACL SETUSER {} reset {} {}",
                redis_arg(name),
                if spec.can_login { "on" } else { "off" },
                redis_arg(&format!(">{}", spec.password))
            );
            if spec.superuser {
                cmd.push_str(" ~* &* +@all");
            }
            conn.exec(&cmd).await?;
            return Ok(());
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            let roles: Vec<mongodb::bson::Document> = if spec.superuser {
                vec![mdoc! { "role": "root", "db": "admin" }]
            } else {
                Vec::new()
            };
            db.run_command(mdoc! {
                "createUser": name,
                "pwd": spec.password.clone(),
                "roles": roles,
            })
            .await
            .map_err(|e| AppError::msg(format!("MongoDB createUser 失败：{e}")))?;
            return Ok(());
        }
        DbKind::Oracle => {
            let q = quote_pg(name);
            conn.exec(&format!(
                "CREATE USER {q} IDENTIFIED BY \"{}\"",
                spec.password.replace('"', "\"\"")
            ))
            .await?;
            if spec.can_login {
                conn.exec(&format!("GRANT CREATE SESSION TO {q}")).await?;
            }
            if spec.superuser {
                conn.exec(&format!("GRANT DBA TO {q}")).await?;
            }
            return Ok(());
        }
        DbKind::Snowflake => {
            let q = quote_pg(name);
            conn.exec(&format!(
                "CREATE USER {q} PASSWORD = '{}'",
                escape_str(&spec.password, DbKind::Snowflake)
            ))
            .await?;
            if spec.superuser {
                conn.exec(&format!("GRANT ROLE ACCOUNTADMIN TO USER {q}"))
                    .await?;
            }
            return Ok(());
        }
        DbKind::Dm => {
            let q = quote_pg(name);
            conn.exec(&format!(
                "CREATE USER {q} IDENTIFIED BY \"{}\"",
                spec.password.replace('"', "\"\"")
            ))
            .await?;
            if spec.can_login {
                conn.exec(&format!("GRANT CREATE SESSION TO {q}")).await?;
            }
            if spec.superuser {
                conn.exec(&format!("GRANT DBA TO {q}")).await?;
            }
            return Ok(());
        }
        DbKind::Sqlite => {
            return Err(AppError::msg("该数据源不支持用户管理"));
        }
    };
    conn.exec(&sql).await?;
    Ok(())
}

pub async fn drop_user(conn: &dyn Connection, name: &str, host: &str) -> Result<()> {
    let name = safe_ident(name)?;
    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let host = if host.is_empty() { "%" } else { host };
            safe_ident(host)?;
            format!(
                "DROP USER '{}'@'{}'",
                escape_str(name, DbKind::Mysql),
                escape_str(host, DbKind::Mysql)
            )
        }
        DbKind::Postgres | DbKind::Gauss => format!("DROP ROLE {}", quote_pg(name)),
        DbKind::SqlServer => {
            let _ = conn
                .exec(&format!("DROP USER IF EXISTS {}", quote_ss(name)))
                .await;
            format!("DROP LOGIN {}", quote_ss(name))
        }
        DbKind::Redis => format!("ACL DELUSER {}", redis_arg(name)),
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            db.run_command(mdoc! { "dropUser": name })
                .await
                .map_err(|e| AppError::msg(format!("MongoDB dropUser 失败：{e}")))?;
            return Ok(());
        }
        DbKind::Oracle => format!("DROP USER {} CASCADE", quote_pg(name)),
        DbKind::Snowflake => format!("DROP USER {}", quote_pg(name)),
        DbKind::Dm => format!("DROP USER {} CASCADE", quote_pg(name)),
        DbKind::Sqlite => {
            return Err(AppError::msg("该数据源不支持用户管理"));
        }
    };
    conn.exec(&sql).await?;
    Ok(())
}

pub async fn set_password(
    conn: &dyn Connection,
    name: &str,
    host: &str,
    password: &str,
) -> Result<()> {
    let name = safe_ident(name)?;
    if password.is_empty() {
        return Err(AppError::msg("密码不能为空"));
    }
    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let host = if host.is_empty() { "%" } else { host };
            safe_ident(host)?;
            format!(
                "ALTER USER '{}'@'{}' IDENTIFIED BY '{}'",
                escape_str(name, DbKind::Mysql),
                escape_str(host, DbKind::Mysql),
                escape_str(password, DbKind::Mysql)
            )
        }
        DbKind::Postgres | DbKind::Gauss => format!(
            "ALTER ROLE {} PASSWORD '{}'",
            quote_pg(name),
            escape_str(password, DbKind::Postgres)
        ),
        DbKind::SqlServer => format!(
            "ALTER LOGIN {} WITH PASSWORD = N'{}'",
            quote_ss(name),
            escape_str(password, DbKind::SqlServer)
        ),
        DbKind::Redis => format!(
            "ACL SETUSER {} resetpass {}",
            redis_arg(name),
            redis_arg(&format!(">{}", password))
        ),
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            db.run_command(mdoc! { "updateUser": name, "pwd": password })
                .await
                .map_err(|e| AppError::msg(format!("MongoDB updateUser 失败：{e}")))?;
            return Ok(());
        }
        DbKind::Oracle => format!(
            "ALTER USER {} IDENTIFIED BY \"{}\"",
            quote_pg(name),
            password.replace('"', "\"\"")
        ),
        DbKind::Snowflake => format!(
            "ALTER USER {} SET PASSWORD = '{}'",
            quote_pg(name),
            escape_str(password, DbKind::Snowflake)
        ),
        DbKind::Dm => format!(
            "ALTER USER {} IDENTIFIED BY \"{}\"",
            quote_pg(name),
            password.replace('"', "\"\"")
        ),
        DbKind::Sqlite => {
            return Err(AppError::msg("该数据源不支持用户管理"));
        }
    };
    conn.exec(&sql).await?;
    Ok(())
}

pub async fn grant(conn: &dyn Connection, spec: &GrantSpec) -> Result<()> {
    let name = safe_ident(&spec.name)?;
    let scope = safe_scope(&spec.scope)?;
    let privs = check_privs(&spec.privileges)?.join(", ");

    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let host = if spec.host.is_empty() {
                "%"
            } else {
                spec.host.as_str()
            };
            safe_ident(host)?;
            format!(
                "GRANT {privs} ON {scope} TO '{}'@'{}'{}",
                escape_str(name, DbKind::Mysql),
                escape_str(host, DbKind::Mysql),
                if spec.with_grant {
                    " WITH GRANT OPTION"
                } else {
                    ""
                }
            )
        }
        DbKind::Postgres | DbKind::Gauss => format!(
            "GRANT {privs} ON {scope} TO {}{}",
            quote_pg(name),
            if spec.with_grant {
                " WITH GRANT OPTION"
            } else {
                ""
            }
        ),
        DbKind::SqlServer => {
            let target = quote_ss(name);
            let on = sqlserver_scope(scope);
            format!(
                "GRANT {privs} ON {on} TO {target}{}",
                if spec.with_grant {
                    " WITH GRANT OPTION"
                } else {
                    ""
                }
            )
        }
        DbKind::Redis => {
            let cats = redis_acl_categories(&spec.privileges);
            let mut cmd = format!("ACL SETUSER {}", redis_arg(name));
            for c in cats {
                cmd.push_str(&format!(" +{c}"));
            }
            conn.exec(&cmd).await?;
            return Ok(());
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            let roles = mongo_roles(&spec.privileges);
            db.run_command(mdoc! {
                "grantRolesToUser": name,
                "roles": roles,
            })
            .await
            .map_err(|e| AppError::msg(format!("MongoDB grantRolesToUser 失败：{e}")))?;
            return Ok(());
        }
        DbKind::Oracle => format!(
            "GRANT {privs} ON {scope} TO {}{}",
            quote_pg(name),
            if spec.with_grant {
                " WITH GRANT OPTION"
            } else {
                ""
            }
        ),
        DbKind::Snowflake => format!(
            "GRANT {privs} ON {scope} TO USER {}{}",
            quote_pg(name),
            if spec.with_grant {
                " WITH GRANT OPTION"
            } else {
                ""
            }
        ),
        DbKind::Dm => format!(
            "GRANT {privs} ON {scope} TO {}{}",
            quote_pg(name),
            if spec.with_grant {
                " WITH GRANT OPTION"
            } else {
                ""
            }
        ),
        DbKind::Sqlite => {
            return Err(AppError::msg("该数据源不支持权限管理"));
        }
    };
    conn.exec(&sql).await?;
    Ok(())
}

pub async fn revoke(conn: &dyn Connection, spec: &GrantSpec) -> Result<()> {
    let name = safe_ident(&spec.name)?;
    let scope = safe_scope(&spec.scope)?;
    let privs = check_privs(&spec.privileges)?.join(", ");

    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let host = if host_or_default(&spec.host).is_empty() {
                "%"
            } else {
                spec.host.as_str()
            };
            safe_ident(host)?;
            format!(
                "REVOKE {privs} ON {scope} FROM '{}'@'{}'",
                escape_str(name, DbKind::Mysql),
                escape_str(host, DbKind::Mysql)
            )
        }
        DbKind::Postgres | DbKind::Gauss => {
            format!("REVOKE {privs} ON {scope} FROM {}", quote_pg(name))
        }
        DbKind::SqlServer => {
            let target = quote_ss(name);
            let on = sqlserver_scope(scope);
            format!("REVOKE {privs} ON {on} FROM {target}")
        }
        DbKind::Redis => {
            let cats = redis_acl_categories(&spec.privileges);
            let mut cmd = format!("ACL SETUSER {}", redis_arg(name));
            for c in cats {
                cmd.push_str(&format!(" -{c}"));
            }
            conn.exec(&cmd).await?;
            return Ok(());
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            let roles = mongo_roles(&spec.privileges);
            db.run_command(mdoc! {
                "revokeRolesFromUser": name,
                "roles": roles,
            })
            .await
            .map_err(|e| AppError::msg(format!("MongoDB revokeRolesFromUser 失败：{e}")))?;
            return Ok(());
        }
        DbKind::Oracle => format!("REVOKE {privs} ON {scope} FROM {}", quote_pg(name)),
        DbKind::Snowflake => format!("REVOKE {privs} ON {scope} FROM USER {}", quote_pg(name)),
        DbKind::Dm => format!("REVOKE {privs} ON {scope} FROM {}", quote_pg(name)),
        DbKind::Sqlite => {
            return Err(AppError::msg("该数据源不支持权限管理"));
        }
    };
    conn.exec(&sql).await?;
    Ok(())
}

fn host_or_default(h: &str) -> &str {
    h
}

/// SQL Server 的 GRANT 作用域：`DATABASE db` / `db.tbl` / `*.*`
fn sqlserver_scope(scope: &str) -> String {
    let t = scope.trim();
    if t == "*.*" || t.eq_ignore_ascii_case("SERVER") {
        return "SERVER".into();
    }
    if let Some(rest) = t
        .strip_prefix("DATABASE ")
        .or_else(|| t.strip_prefix("database "))
    {
        return format!("DATABASE::{}", quote_ss(rest.trim()));
    }
    if let Some(rest) = t
        .strip_prefix("SCHEMA ")
        .or_else(|| t.strip_prefix("schema "))
    {
        return quote_ss(rest.trim());
    }
    t.split('.')
        .map(|p| quote_ss(p.trim().trim_matches(|c| c == '[' || c == ']')))
        .collect::<Vec<_>>()
        .join(".")
}

// ---------------------------------------------------------------- 角色管理

/// 一个角色
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleRow {
    pub name: String,
    /// 是否为系统内置角色（PG 的 pg_* / MySQL 的 mysql.*）
    pub builtin: bool,
    /// 已授予这个角色的成员（用户或其它角色）
    pub members: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct RoleSpec {
    pub name: String,
    /// 角色能否登录（PG 的 LOGIN 属性；MySQL 角色默认不能登录）
    #[serde(default)]
    pub can_login: bool,
    #[serde(default)]
    pub password: String,
}

/// 列出角色
///
/// - MySQL 8+：`mysql.role_edges` 存在才有角色概念，否则返回空
/// - PostgreSQL：`pg_roles` 里 `rolcanlogin = false` 的算角色
/// - SQLite：没有角色概念
pub async fn list_roles(conn: &dyn Connection) -> Result<Vec<RoleRow>> {
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            // 先看有没有 role_edges（MySQL 8.0 才有）
            let has_table = conn
                .query_rows(
                    "SELECT COUNT(*) FROM information_schema.tables \
                     WHERE table_schema = 'mysql' AND table_name = 'role_edges'",
                    1,
                )
                .await
                .ok()
                .and_then(|(_, r)| {
                    r.first()
                        .map(|x| x.first().and_then(|c| c.as_text()).unwrap_or_default())
                })
                .unwrap_or_default();
            if has_table != "1" {
                return Ok(Vec::new());
            }

            // 角色有三个来源，缺一不可：
            // 1. role_edges 的 TO_USER（被授予出去的角色）
            // 2. role_edges 的 FROM_USER（作为成员被授予的角色）
            // 3. mysql.user 里 account_locked='Y' 且 authentication_string='' 的
            //    —— 刚 CREATE ROLE 还没授予任何人的角色只在这里
            let (_, rows) = conn
                .query_rows(
                    "SELECT DISTINCT role_name FROM ( \
                        SELECT TO_USER AS role_name FROM mysql.role_edges \
                        UNION \
                        SELECT FROM_USER FROM mysql.role_edges \
                        UNION \
                        SELECT User FROM mysql.user \
                          WHERE account_locked = 'Y' AND authentication_string = '' \
                     ) t WHERE role_name <> '' ORDER BY role_name",
                    5000,
                )
                .await?;
            let mut out = Vec::new();
            for r in rows {
                let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                let members = role_members(conn, &name).await.unwrap_or_default();
                out.push(RoleRow {
                    name,
                    builtin: false,
                    members,
                });
            }
            Ok(out)
        }
        DbKind::Postgres | DbKind::Gauss => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT rolname FROM pg_roles \
                     WHERE NOT rolcanlogin AND rolname NOT LIKE 'pg\\_%' \
                     ORDER BY rolname",
                    5000,
                )
                .await?;
            let mut out = Vec::new();
            for r in rows {
                let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                let members = role_members(conn, &name).await.unwrap_or_default();
                out.push(RoleRow {
                    name,
                    builtin: false,
                    members,
                });
            }
            Ok(out)
        }
        DbKind::SqlServer => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT name, CASE WHEN is_fixed_role = 1 THEN '1' ELSE '0' END \
                     FROM sys.server_principals WHERE type = 'R' ORDER BY name",
                    5000,
                )
                .await?;
            let mut out = Vec::new();
            for r in rows {
                let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                let members = role_members(conn, &name).await.unwrap_or_default();
                out.push(RoleRow {
                    name,
                    builtin: r.get(1).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    members,
                });
            }
            Ok(out)
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            let info = db
                .run_command(mdoc! { "rolesInfo": 1 })
                .await
                .map_err(|e| AppError::msg(format!("MongoDB rolesInfo 失败：{e}")))?;
            let roles = info.get_array("roles").cloned().unwrap_or_default();
            let mut out = Vec::new();
            for b in roles {
                let Some(d) = b.as_document() else { continue };
                let name = d.get_str("role").unwrap_or("").to_string();
                if name.is_empty() {
                    continue;
                }
                let members = role_members(conn, &name).await.unwrap_or_default();
                out.push(RoleRow {
                    name,
                    builtin: d.get_bool("isBuiltin").unwrap_or(false),
                    members,
                });
            }
            Ok(out)
        }
        DbKind::Oracle => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT role, CASE WHEN role IN ('DBA','CONNECT','RESOURCE') THEN '1' ELSE '0' END \
                     FROM dba_roles ORDER BY role",
                    5000,
                )
                .await
                .unwrap_or_default();
            let mut out = Vec::new();
            for r in rows {
                let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                let members = role_members(conn, &name).await.unwrap_or_default();
                out.push(RoleRow {
                    name,
                    builtin: r.get(1).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    members,
                });
            }
            Ok(out)
        }
        DbKind::Snowflake => {
            let (cols, rows) = conn
                .query_rows("SHOW ROLES", 5000)
                .await
                .unwrap_or_default();
            let idx = |name: &str| cols.iter().position(|c| c.name.eq_ignore_ascii_case(name));
            let i_name = idx("name").unwrap_or(0);
            let i_builtin = idx("is_default");
            let mut out = Vec::new();
            for r in rows {
                let name = r.get(i_name).and_then(|v| v.as_text()).unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                let members = role_members(conn, &name).await.unwrap_or_default();
                out.push(RoleRow {
                    name,
                    builtin: i_builtin
                        .and_then(|i| r.get(i))
                        .and_then(|v| v.as_text())
                        .map(|v| v.eq_ignore_ascii_case("true"))
                        .unwrap_or(false),
                    members,
                });
            }
            Ok(out)
        }
        DbKind::Dm => {
            let (_, rows) = conn
                .query_rows(
                    "SELECT role, CASE WHEN role IN ('DBA','RESOURCE','PUBLIC') THEN '1' ELSE '0' END \
                     FROM dba_roles ORDER BY role",
                    5000,
                )
                .await
                .unwrap_or_default();
            let mut out = Vec::new();
            for r in rows {
                let name = r.first().and_then(|c| c.as_text()).unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                let members = role_members(conn, &name).await.unwrap_or_default();
                out.push(RoleRow {
                    name,
                    builtin: r.get(1).and_then(|c| c.as_text()).as_deref() == Some("1"),
                    members,
                });
            }
            Ok(out)
        }
        DbKind::Sqlite | DbKind::Redis => Ok(Vec::new()),
    }
}

/// 某个角色的成员
pub async fn role_members(conn: &dyn Connection, role: &str) -> Result<Vec<String>> {
    let role = safe_ident(role)?;
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            let sql = format!(
                "SELECT FROM_USER FROM mysql.role_edges WHERE TO_USER = '{}' ORDER BY FROM_USER",
                escape_str(role, DbKind::Mysql)
            );
            let (_, rows) = conn.query_rows(&sql, 5000).await?;
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Postgres | DbKind::Gauss => {
            // pg_auth_members: member 属于 roleid
            let sql = format!(
                "SELECT m.rolname FROM pg_auth_members am \
                 JOIN pg_roles r ON r.oid = am.roleid \
                 JOIN pg_roles m ON m.oid = am.member \
                 WHERE r.rolname = '{}' ORDER BY m.rolname",
                escape_str(role, DbKind::Postgres)
            );
            let (_, rows) = conn.query_rows(&sql, 5000).await?;
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::SqlServer => {
            let sql = format!(
                "SELECT m.name FROM sys.server_role_members rm \
                 JOIN sys.server_principals r ON r.principal_id = rm.role_principal_id \
                 JOIN sys.server_principals m ON m.principal_id = rm.member_principal_id \
                 WHERE r.name = '{}' ORDER BY m.name",
                escape_str(role, DbKind::SqlServer)
            );
            let (_, rows) = conn.query_rows(&sql, 5000).await?;
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            let info = db
                .run_command(mdoc! { "usersInfo": 1 })
                .await
                .map_err(|e| AppError::msg(format!("MongoDB usersInfo 失败：{e}")))?;
            let users = info.get_array("users").cloned().unwrap_or_default();
            let mut out = Vec::new();
            for b in users {
                let Some(d) = b.as_document() else { continue };
                let Some(name) = d.get_str("user").ok() else {
                    continue;
                };
                let has = d
                    .get_array("roles")
                    .map(|roles| {
                        roles.iter().any(|r| {
                            r.as_document()
                                .and_then(|x| x.get_str("role").ok())
                                .is_some_and(|x| x == role)
                        })
                    })
                    .unwrap_or(false);
                if has {
                    out.push(name.to_string());
                }
            }
            Ok(out)
        }
        DbKind::Oracle => {
            let sql = format!(
                "SELECT grantee FROM dba_role_privs WHERE granted_role = '{}' ORDER BY grantee",
                escape_str(role, DbKind::Oracle)
            );
            let (_, rows) = conn.query_rows(&sql, 5000).await.unwrap_or_default();
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Snowflake => {
            let sql = format!("SHOW GRANTS OF ROLE {}", quote_pg(role));
            let (cols, rows) = conn.query_rows(&sql, 5000).await.unwrap_or_default();
            let idx = cols
                .iter()
                .position(|c| c.name.eq_ignore_ascii_case("grantee_name"))
                .unwrap_or(3);
            Ok(rows
                .into_iter()
                .filter_map(|r| r.get(idx).and_then(|v| v.as_text()))
                .collect())
        }
        DbKind::Dm => {
            let sql = format!(
                "SELECT grantee FROM dba_role_privs WHERE granted_role = '{}' ORDER BY grantee",
                escape_str(role, DbKind::Dm)
            );
            let (_, rows) = conn.query_rows(&sql, 5000).await.unwrap_or_default();
            Ok(rows
                .into_iter()
                .filter_map(|r| r.first().and_then(|c| c.as_text()))
                .collect())
        }
        DbKind::Sqlite | DbKind::Redis => Ok(Vec::new()),
    }
}

/// 创建角色
pub async fn create_role(conn: &dyn Connection, spec: &RoleSpec) -> Result<()> {
    let name = safe_ident(&spec.name)?;
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            conn.exec(&format!(
                "CREATE ROLE '{}'",
                escape_str(name, DbKind::Mysql)
            ))
            .await?;
        }
        DbKind::Postgres | DbKind::Gauss => {
            let login = if spec.can_login { "LOGIN" } else { "NOLOGIN" };
            let pw = if spec.password.is_empty() {
                String::new()
            } else {
                format!(
                    " PASSWORD '{}'",
                    escape_str(&spec.password, DbKind::Postgres)
                )
            };
            conn.exec(&format!(
                "CREATE ROLE \"{}\" {login}{pw}",
                name.replace('"', "\"\"")
            ))
            .await?;
        }
        DbKind::SqlServer => {
            conn.exec(&format!("CREATE SERVER ROLE {}", quote_ss(name)))
                .await?;
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            db.run_command(mdoc! {
                "createRole": name,
                "privileges": [],
                "roles": [],
            })
            .await
            .map_err(|e| AppError::msg(format!("MongoDB createRole 失败：{e}")))?;
        }
        DbKind::Oracle => {
            conn.exec(&format!("CREATE ROLE {}", quote_pg(name)))
                .await?;
        }
        DbKind::Snowflake => {
            conn.exec(&format!("CREATE ROLE {}", quote_pg(name)))
                .await?;
        }
        DbKind::Dm => {
            conn.exec(&format!("CREATE ROLE {}", quote_pg(name)))
                .await?;
        }
        DbKind::Sqlite | DbKind::Redis => {
            return Err(AppError::msg("该数据源没有角色概念"));
        }
    }
    Ok(())
}

/// 删除角色
pub async fn drop_role(conn: &dyn Connection, name: &str) -> Result<()> {
    let name = safe_ident(name)?;
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            conn.exec(&format!("DROP ROLE '{}'", escape_str(name, DbKind::Mysql)))
                .await?;
        }
        DbKind::Postgres | DbKind::Gauss => {
            conn.exec(&format!("DROP ROLE \"{}\"", name.replace('"', "\"\"")))
                .await?;
        }
        DbKind::SqlServer => {
            conn.exec(&format!("DROP SERVER ROLE {}", quote_ss(name)))
                .await?;
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            db.run_command(mdoc! { "dropRole": name })
                .await
                .map_err(|e| AppError::msg(format!("MongoDB dropRole 失败：{e}")))?;
        }
        DbKind::Oracle => {
            conn.exec(&format!("DROP ROLE {}", quote_pg(name))).await?;
        }
        DbKind::Snowflake => {
            conn.exec(&format!("DROP ROLE {}", quote_pg(name))).await?;
        }
        DbKind::Dm => {
            conn.exec(&format!("DROP ROLE {}", quote_pg(name))).await?;
        }
        DbKind::Sqlite | DbKind::Redis => {
            return Err(AppError::msg("该数据源没有角色概念"));
        }
    }
    Ok(())
}

/// 把角色授予某个用户
pub async fn grant_role(conn: &dyn Connection, role: &str, user: &str) -> Result<()> {
    let role = safe_ident(role)?;
    let user = safe_ident(user)?;
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            conn.exec(&format!(
                "GRANT '{}' TO '{}'@'%'",
                escape_str(role, DbKind::Mysql),
                escape_str(user, DbKind::Mysql)
            ))
            .await?;
        }
        DbKind::Postgres | DbKind::Gauss => {
            conn.exec(&format!(
                "GRANT \"{}\" TO \"{}\"",
                role.replace('"', "\"\""),
                user.replace('"', "\"\"")
            ))
            .await?;
        }
        DbKind::SqlServer => {
            conn.exec(&format!(
                "ALTER SERVER ROLE {} ADD MEMBER {}",
                quote_ss(role),
                quote_ss(user)
            ))
            .await?;
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            db.run_command(mdoc! {
                "grantRolesToUser": user,
                "roles": [role],
            })
            .await
            .map_err(|e| AppError::msg(format!("MongoDB grantRolesToUser 失败：{e}")))?;
        }
        DbKind::Oracle => {
            conn.exec(&format!("GRANT {} TO {}", quote_pg(role), quote_pg(user)))
                .await?;
        }
        DbKind::Snowflake => {
            conn.exec(&format!(
                "GRANT ROLE {} TO USER {}",
                quote_pg(role),
                quote_pg(user)
            ))
            .await?;
        }
        DbKind::Dm => {
            conn.exec(&format!("GRANT {} TO {}", quote_pg(role), quote_pg(user)))
                .await?;
        }
        DbKind::Sqlite | DbKind::Redis => {
            return Err(AppError::msg("该数据源没有角色概念"));
        }
    }
    Ok(())
}

/// 回收角色
pub async fn revoke_role(conn: &dyn Connection, role: &str, user: &str) -> Result<()> {
    let role = safe_ident(role)?;
    let user = safe_ident(user)?;
    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            conn.exec(&format!(
                "REVOKE '{}' FROM '{}'@'%'",
                escape_str(role, DbKind::Mysql),
                escape_str(user, DbKind::Mysql)
            ))
            .await?;
        }
        DbKind::Postgres | DbKind::Gauss => {
            conn.exec(&format!(
                "REVOKE \"{}\" FROM \"{}\"",
                role.replace('"', "\"\""),
                user.replace('"', "\"\"")
            ))
            .await?;
        }
        DbKind::SqlServer => {
            conn.exec(&format!(
                "ALTER SERVER ROLE {} DROP MEMBER {}",
                quote_ss(role),
                quote_ss(user)
            ))
            .await?;
        }
        DbKind::Mongo => {
            let db = mongo_db(conn)?;
            db.run_command(mdoc! {
                "revokeRolesFromUser": user,
                "roles": [role],
            })
            .await
            .map_err(|e| AppError::msg(format!("MongoDB revokeRolesFromUser 失败：{e}")))?;
        }
        DbKind::Oracle => {
            conn.exec(&format!(
                "REVOKE {} FROM {}",
                quote_pg(role),
                quote_pg(user)
            ))
            .await?;
        }
        DbKind::Snowflake => {
            conn.exec(&format!(
                "REVOKE ROLE {} FROM USER {}",
                quote_pg(role),
                quote_pg(user)
            ))
            .await?;
        }
        DbKind::Dm => {
            conn.exec(&format!(
                "REVOKE {} FROM {}",
                quote_pg(role),
                quote_pg(user)
            ))
            .await?;
        }
        DbKind::Sqlite | DbKind::Redis => {
            return Err(AppError::msg("该数据源没有角色概念"));
        }
    }
    Ok(())
}

pub fn privilege_list() -> Vec<&'static str> {
    PRIVS.to_vec()
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mongo_roles_map_sql_privileges() {
        let r = mongo_roles(&["SELECT".into(), "INSERT".into()]);
        assert_eq!(r, vec!["read", "readWrite"]);
        let all = mongo_roles(&["ALL PRIVILEGES".into()]);
        assert_eq!(all, vec!["dbOwner"]);
        let exec = mongo_roles(&["EXECUTE".into()]);
        assert_eq!(exec, vec!["readWrite"]);
    }

    #[test]
    fn redis_acl_categories_map_sql_privileges() {
        let cats = redis_acl_categories(&["SELECT".into(), "INSERT".into()]);
        assert_eq!(cats, vec!["@read", "@write"]);
        let all = redis_acl_categories(&["ALL PRIVILEGES".into()]);
        assert_eq!(all, vec!["@all"]);
        let exec = redis_acl_categories(&["EXECUTE".into()]);
        assert_eq!(exec, vec!["@scripting"]);
    }

    #[test]
    fn redis_arg_quotes_and_escapes() {
        assert_eq!(redis_arg("app user"), "'app user'");
        assert_eq!(redis_arg("a'b"), "'a\\'b'");
        assert_eq!(redis_arg("a\\b"), "'a\\\\b'");
    }

    #[test]
    fn rejects_injection_in_name() {
        assert!(safe_ident("root'; DROP TABLE x; --").is_err());
        assert!(safe_ident("a`b").is_err());
        assert!(safe_ident("a\"b").is_err());
        assert!(safe_ident("").is_err());
        assert!(safe_ident("正常用户名").is_ok());
        assert!(safe_ident("user_1").is_ok());
    }

    #[test]
    fn rejects_injection_in_scope() {
        assert!(safe_scope("*.*; DROP TABLE x").is_err());
        assert!(safe_scope("db.tbl").is_ok());
        assert!(safe_scope("DATABASE mydb").is_ok());
        assert!(safe_scope("").is_err());
        // 反引号允许，但必须成对
        assert!(safe_scope("`damao-test`.*").is_ok());
        assert!(safe_scope("`a`.`b`").is_ok());
        assert!(safe_scope("`a.b").is_err());
        // 引号一律拒绝
        assert!(safe_scope("db'; DROP").is_err());
        assert!(safe_scope("db\"x").is_err());
    }

    #[test]
    fn privilege_whitelist() {
        assert!(check_privs(&["select".into()]).is_ok());
        assert_eq!(check_privs(&["select".into()]).unwrap(), vec!["SELECT"]);
        assert!(check_privs(&["DROP DATABASE".into()]).is_err());
        assert!(check_privs(&["SELECT; DROP".into()]).is_err());
        assert!(check_privs(&[]).is_err());
    }

    #[test]
    fn password_escaping() {
        // MySQL：反斜杠是转义符，要写成两个
        assert_eq!(escape_str("a'b", DbKind::Mysql), "a''b");
        assert_eq!(escape_str("a\\b", DbKind::Mysql), "a\\\\b");
        // PostgreSQL / SQLite：反斜杠是普通字符，不能多转义
        assert_eq!(escape_str("a'b", DbKind::Postgres), "a''b");
        assert_eq!(escape_str("a\\b", DbKind::Postgres), "a\\b");
        assert_eq!(escape_str("a\\b", DbKind::Sqlite), "a\\b");
    }

    #[test]
    fn identifier_quoting() {
        assert_eq!(quote_pg("a\"b"), "\"a\"\"b\"");
    }

    #[test]
    fn privilege_list_not_empty() {
        let l = privilege_list();
        assert!(l.contains(&"SELECT"));
        assert!(l.contains(&"ALL PRIVILEGES"));
    }
}
