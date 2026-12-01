//! 连接配置文件导入 / 导出（对齐 Navicat 第 4 章「配置文件」）。
//!
//! # 安全约定
//!
//! **导出文件里绝不含任何密码、SSH 口令、代理密码。**
//! 这不是偷懒，是刻意的：配置文件经常被丢进聊天软件、邮件、Git 仓库，
//! 带上密码等于把凭据公开。导入后由用户重新输入密码。
//!
//! 导出内容 = `ConnectionRow`（它本身就不含密文，只有 `has_secret` 标记），
//! 所以「导出」这条路径在类型层面就不可能泄漏密码。

use serde::{Deserialize, Serialize};

use crate::error::{AppError, Result};
use crate::store::{ConnectionInput, ConnectionRow, ProxyInput, SshInput};

/// 文件格式标识，导入时用它挡住「随便一个 JSON」。
pub const FORMAT: &str = "dbstudio-connections";
/// 格式版本。将来字段变化时递增，导入侧按版本分支处理。
pub const VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileFile {
    pub format: String,
    pub version: u32,
    /// 导出时间（Unix 秒），仅用于展示
    pub exported_at: i64,
    /// 导出时的应用版本，便于排查「新版本导出的文件旧版本读不了」
    #[serde(default)]
    pub app_version: String,
    pub connections: Vec<ConnectionRow>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    /// 新建的连接数
    pub created: usize,
    /// 因重名被自动改名的数量
    pub renamed: usize,
    /// 需要用户补密码的连接名（含 SSH / 代理口令）
    pub needs_password: Vec<String>,
}

/// 序列化成带缩进的 JSON —— 用户可能会手改这个文件。
pub fn export(rows: &[ConnectionRow], app_version: &str) -> Result<String> {
    let file = ProfileFile {
        format: FORMAT.to_string(),
        version: VERSION,
        exported_at: chrono::Utc::now().timestamp(),
        app_version: app_version.to_string(),
        connections: rows.to_vec(),
    };
    serde_json::to_string_pretty(&file)
        .map_err(|e| AppError::BadInput(format!("导出连接配置失败：{e}")))
}

/// 解析配置文件，返回待写入的连接。
///
/// `existing_names` 用来处理重名：重名不覆盖，自动加 ` (2)`、` (3)` 后缀。
pub fn parse(
    json: &str,
    existing_names: &[String],
) -> Result<(Vec<ConnectionInput>, ImportSummary)> {
    let file: ProfileFile = serde_json::from_str(json)
        .map_err(|e| AppError::BadInput(format!("不是有效的连接配置文件：{e}")))?;

    if file.format != FORMAT {
        return Err(AppError::BadInput(format!(
            "文件格式不匹配：期望 \"{FORMAT}\"，实际 \"{}\"",
            file.format
        )));
    }
    if file.version > VERSION {
        return Err(AppError::BadInput(format!(
            "配置文件版本 {} 高于本程序支持的 {VERSION}，请升级 DB Studio",
            file.version
        )));
    }
    if file.connections.is_empty() {
        return Err(AppError::BadInput("配置文件里没有任何连接".into()));
    }

    let mut taken: Vec<String> = existing_names.to_vec();
    let mut out = Vec::with_capacity(file.connections.len());
    let mut summary = ImportSummary::default();

    for row in file.connections {
        let name = row.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::BadInput("配置文件里存在没有名称的连接".into()));
        }

        // 重名自动加后缀，绝不覆盖已有连接
        let mut final_name = name.clone();
        if taken.iter().any(|n| n == &final_name) {
            let mut n = 2;
            loop {
                let candidate = format!("{name} ({n})");
                if !taken.iter().any(|x| x == &candidate) {
                    final_name = candidate;
                    break;
                }
                n += 1;
            }
            summary.renamed += 1;
        }
        taken.push(final_name.clone());

        // 记录需要补密码的项（连接密码 / SSH 口令 / 代理密码）
        let mut needs = row.ssh.as_ref().is_some_and(|s| s.has_secret)
            || row.proxy.as_ref().is_some_and(|p| p.has_secret);
        // 非 SQLite 且导出时就没有密码的，也提醒一下
        if row.kind != crate::driver::DbKind::Sqlite {
            needs = true;
        }
        if needs {
            summary.needs_password.push(final_name.clone());
        }

        out.push(ConnectionInput {
            // 永远新建 id：配置文件可以在多台机器上重复导入
            id: None,
            name: final_name,
            kind: row.kind,
            host: row.host,
            port: Some(row.port),
            username: row.username,
            // 关键：绝不从文件里读密码
            password: None,
            database: row.database,
            ssl: row.ssl,
            ssl_mode: Some(row.ssl_mode),
            ssl_ca: row.ssl_ca,
            ssl_cert: row.ssl_cert,
            ssl_key: row.ssl_key,
            charset: row.charset,
            connect_timeout_secs: row.connect_timeout_secs,
            color: row.color,
            group_name: row.group_name,
            file: row.file,
            ssh: row.ssh.map(|s| SshInput {
                host: s.host,
                port: s.port,
                username: s.username,
                auth_type: s.auth_type,
                // 口令留空 = 保存时沿用旧值；新连接则需用户补
                password: None,
                key_path: s.key_path,
                passphrase: None,
            }),
            proxy: row.proxy.map(|p| ProxyInput {
                kind: p.kind,
                host: p.host,
                port: p.port,
                username: p.username,
                password: None,
            }),
            legacy_syntax: Some(row.legacy_syntax),
        });
        summary.created += 1;
    }

    Ok((out, summary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver::DbKind;
    use crate::store::{ProxyMeta, SshMeta};

    fn row(name: &str) -> ConnectionRow {
        ConnectionRow {
            id: "old-id".into(),
            name: name.into(),
            kind: DbKind::Mysql,
            host: "127.0.0.1".into(),
            port: 3306,
            username: "root".into(),
            database: Some("shop".into()),
            ssl: false,
            ssl_mode: "prefer".into(),
            ssl_ca: None,
            ssl_cert: None,
            ssl_key: None,
            charset: Some("utf8mb4".into()),
            connect_timeout_secs: Some(10),
            color: Some("#4a88c7".into()),
            group_name: Some("生产".into()),
            file: None,
            ssh: None,
            proxy: None,
            legacy_syntax: true,
            created_at: 1,
        }
    }

    #[test]
    fn roundtrip_preserves_non_secret_fields() {
        let json = export(&[row("本地 MySQL")], "0.3.0").unwrap();
        let (inputs, summary) = parse(&json, &[]).unwrap();
        assert_eq!(inputs.len(), 1);
        assert_eq!(summary.created, 1);
        assert_eq!(summary.renamed, 0);

        let c = &inputs[0];
        assert_eq!(c.name, "本地 MySQL");
        assert_eq!(c.kind, DbKind::Mysql);
        assert_eq!(c.host, "127.0.0.1");
        assert_eq!(c.port, Some(3306));
        assert_eq!(c.username, "root");
        assert_eq!(c.database.as_deref(), Some("shop"));
        assert_eq!(c.charset.as_deref(), Some("utf8mb4"));
        assert_eq!(c.group_name.as_deref(), Some("生产"));
        assert_eq!(c.color.as_deref(), Some("#4a88c7"));
        assert_eq!(c.legacy_syntax, Some(true));
        // id 必须重置，否则多机导入会撞 id
        assert_eq!(c.id, None);
    }

    #[test]
    fn export_never_contains_password_fields() {
        let json = export(&[row("a")], "0.3.0").unwrap();
        // 导出结构里根本没有 password 字段
        assert!(!json.contains("\"password\""));
        assert!(!json.contains("\"passphrase\""));
        assert!(!json.contains("password_enc"));
    }

    #[test]
    fn parse_ignores_password_in_hand_edited_file() {
        // 用户手改文件塞了 password，也必须被忽略
        let mut v: serde_json::Value =
            serde_json::from_str(&export(&[row("a")], "0.3.0").unwrap()).unwrap();
        v["connections"][0]["password"] = serde_json::json!("明文密码");
        let (inputs, _) = parse(&v.to_string(), &[]).unwrap();
        assert_eq!(inputs[0].password, None);
    }

    #[test]
    fn duplicate_names_get_suffix_instead_of_overwrite() {
        let json = export(&[row("本地 MySQL"), row("本地 MySQL")], "0.3.0").unwrap();
        let (inputs, summary) = parse(&json, &["本地 MySQL".to_string()]).unwrap();
        assert_eq!(
            inputs.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            vec!["本地 MySQL (2)", "本地 MySQL (3)"]
        );
        assert_eq!(summary.renamed, 2);
    }

    #[test]
    fn rejects_wrong_format() {
        let json = r#"{"format":"something-else","version":1,"exported_at":0,"connections":[]}"#;
        let e = parse(json, &[]).unwrap_err();
        assert!(format!("{e}").contains("格式不匹配"), "{e}");
    }

    #[test]
    fn rejects_future_version() {
        let json =
            format!(r#"{{"format":"{FORMAT}","version":99,"exported_at":0,"connections":[]}}"#);
        let e = parse(&json, &[]).unwrap_err();
        assert!(format!("{e}").contains("高于本程序支持"), "{e}");
    }

    #[test]
    fn rejects_empty_connection_list() {
        let json =
            format!(r#"{{"format":"{FORMAT}","version":1,"exported_at":0,"connections":[]}}"#);
        let e = parse(&json, &[]).unwrap_err();
        assert!(format!("{e}").contains("没有任何连接"), "{e}");
    }

    #[test]
    fn rejects_invalid_json() {
        let e = parse("not json", &[]).unwrap_err();
        assert!(format!("{e}").contains("不是有效的连接配置文件"), "{e}");
    }

    #[test]
    fn rejects_blank_name() {
        let mut r = row("x");
        r.name = "   ".into();
        let json = export(&[r], "0.3.0").unwrap();
        let e = parse(&json, &[]).unwrap_err();
        assert!(format!("{e}").contains("没有名称"), "{e}");
    }

    #[test]
    fn sqlite_needs_no_password_but_mysql_does() {
        let mut lite = row("演示");
        lite.kind = DbKind::Sqlite;
        lite.file = Some("/tmp/demo.db".into());
        let json = export(&[lite, row("mysql")], "0.3.0").unwrap();
        let (_, summary) = parse(&json, &[]).unwrap();
        // SQLite 不需要密码，MySQL 需要
        assert_eq!(summary.needs_password, vec!["mysql".to_string()]);
    }

    #[test]
    fn ssh_and_proxy_meta_survive_without_secrets() {
        let mut r = row("跳板机");
        r.ssh = Some(SshMeta {
            host: "jump.example.com".into(),
            port: 22,
            username: "ops".into(),
            auth_type: "key".into(),
            key_path: Some("~/.ssh/id_ed25519".into()),
            has_secret: true,
        });
        r.proxy = Some(ProxyMeta {
            kind: "socks5".into(),
            host: "127.0.0.1".into(),
            port: 1080,
            username: Some("u".into()),
            has_secret: true,
        });

        let json = export(&[r], "0.3.0").unwrap();
        assert!(!json.contains("passphrase"));
        let (inputs, summary) = parse(&json, &[]).unwrap();

        let ssh = inputs[0].ssh.as_ref().unwrap();
        assert_eq!(ssh.host, "jump.example.com");
        assert_eq!(ssh.auth_type, "key");
        assert_eq!(ssh.key_path.as_deref(), Some("~/.ssh/id_ed25519"));
        assert_eq!(ssh.password, None);
        assert_eq!(ssh.passphrase, None);

        let px = inputs[0].proxy.as_ref().unwrap();
        assert_eq!(px.kind, "socks5");
        assert_eq!(px.username.as_deref(), Some("u"));
        assert_eq!(px.password, None);

        assert_eq!(summary.needs_password, vec!["跳板机".to_string()]);
    }
}
