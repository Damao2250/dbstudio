//! IPC 契约测试：前端发的是 camelCase，后端必须能正确反序列化。
//!
//! 这类 bug 很隐蔽 —— 字段名对不上时 serde 会用 `#[serde(default)]` 静默填默认值，
//! 用户改了选项却毫无效果。所以每个「输入结构体」都要有一条断言。

use dbstudio_lib::backup::{BackupOptions, RestoreOptions};
use dbstudio_lib::data_sync::DataSyncOptions;
use dbstudio_lib::import::{ImportOptions, ImportSpec};
use dbstudio_lib::users::{GrantSpec, UserSpec};

#[test]
fn backup_options_camel_case() {
    let o: BackupOptions = serde_json::from_str(
        r#"{"includeStructure":false,"includeData":true,"batchSize":42,
            "compress":true,"tables":["a","b"]}"#,
    )
    .unwrap();
    assert!(!o.include_structure, "includeStructure 必须生效");
    assert!(o.include_data);
    assert_eq!(o.batch_size, 42, "batchSize 必须生效");
    assert!(o.compress);
    assert_eq!(
        o.tables.as_deref(),
        Some(&["a".to_string(), "b".to_string()][..])
    );
}

#[test]
fn restore_options_camel_case() {
    let o: RestoreOptions =
        serde_json::from_str(r#"{"continueOnError":true,"batchSize":7}"#).unwrap();
    assert!(o.continue_on_error, "continueOnError 必须生效");
    assert_eq!(o.batch_size, 7);
}

#[test]
fn import_options_camel_case() {
    let o: ImportOptions = serde_json::from_str(
        r#"{"format":"excel","delimiter":";","hasHeader":false,"skipRows":3,
            "emptyAsNull":true,"batchSize":99,"truncateFirst":true,"sheet":"Sheet2"}"#,
    )
    .unwrap();
    assert_eq!(o.format, "excel");
    assert_eq!(o.delimiter, ";");
    assert!(!o.has_header, "hasHeader 必须生效");
    assert_eq!(o.skip_rows, 3, "skipRows 必须生效");
    assert!(o.empty_as_null, "emptyAsNull 必须生效");
    assert_eq!(o.batch_size, 99);
    assert!(o.truncate_first, "truncateFirst 必须生效");
    assert_eq!(o.sheet.as_deref(), Some("Sheet2"));
}

#[test]
fn import_spec_camel_case() {
    let s: ImportSpec = serde_json::from_str(
        r#"{"sessionId":"s1","database":"db","table":"t","path":"/x.csv",
            "mapping":["a",null],"options":{"format":"csv"}}"#,
    )
    .unwrap();
    assert_eq!(s.session_id, "s1", "sessionId 必须映射到 session_id");
    assert_eq!(s.database, "db");
    assert_eq!(s.table, "t");
    assert_eq!(s.mapping, vec![Some("a".to_string()), None]);
}

#[test]
fn data_sync_options_camel_case() {
    let o: DataSyncOptions = serde_json::from_str(
        r#"{"keyColumns":["id","tenant"],"doInsert":false,"doUpdate":true,
            "doDelete":true,"batchSize":50}"#,
    )
    .unwrap();
    assert_eq!(o.key_columns, vec!["id", "tenant"], "keyColumns 必须生效");
    assert!(!o.do_insert, "doInsert 必须生效");
    assert!(o.do_update);
    assert!(o.do_delete, "doDelete 必须生效");
    assert_eq!(o.batch_size, 50);
}

#[test]
fn user_spec_camel_case() {
    let u: UserSpec = serde_json::from_str(
        r#"{"name":"app","host":"%","password":"p","superuser":true,"canLogin":false}"#,
    )
    .unwrap();
    assert_eq!(u.name, "app");
    assert!(u.superuser);
    assert!(!u.can_login, "canLogin 必须生效");
}

#[test]
fn grant_spec_camel_case() {
    let g: GrantSpec = serde_json::from_str(
        r#"{"name":"app","host":"%","privileges":["SELECT"],"scope":"*.*","withGrant":true}"#,
    )
    .unwrap();
    assert_eq!(g.privileges, vec!["SELECT"]);
    assert!(g.with_grant, "withGrant 必须生效");
}

#[test]
fn defaults_still_work_when_omitted() {
    // 前端不传的字段应回落到合理默认值，而不是报错
    let o: BackupOptions = serde_json::from_str("{}").unwrap();
    assert!(o.include_structure);
    assert!(o.include_data);
    assert_eq!(o.batch_size, 500);

    let o: DataSyncOptions = serde_json::from_str("{}").unwrap();
    assert!(
        o.key_columns.is_empty(),
        "未传主键时应为空，由后端给出友好错误"
    );
    assert!(o.do_insert);
    assert!(o.do_update);
    assert!(!o.do_delete, "删除必须默认关闭");
}

#[test]
fn connection_input_ssl_camel_case() {
    // 前端 ConnectionInput 用 camelCase，后端必须能反序列化
    let j = serde_json::json!({
        "name": "prod",
        "kind": "mysql",
        "host": "db.example.com",
        "port": 3306,
        "username": "app",
        "password": "secret",
        "database": "shop",
        "ssl": true,
        "ssl_mode": "verify-full",
        "ssl_ca": "/etc/ssl/ca.pem",
        "ssl_cert": "/etc/ssl/client.pem",
        "ssl_key": "/etc/ssl/client.key",
        "charset": "utf8mb4",
        "connect_timeout_secs": 30,
        "color": "#e06c75",
        "group_name": "生产"
    });
    let input: dbstudio_lib::store::ConnectionInput =
        serde_json::from_value(j).expect("ConnectionInput 反序列化失败");
    assert_eq!(input.ssl_mode.as_deref(), Some("verify-full"));
    assert_eq!(input.ssl_ca.as_deref(), Some("/etc/ssl/ca.pem"));
    assert_eq!(input.ssl_cert.as_deref(), Some("/etc/ssl/client.pem"));
    assert_eq!(input.ssl_key.as_deref(), Some("/etc/ssl/client.key"));
    assert_eq!(input.charset.as_deref(), Some("utf8mb4"));
    assert_eq!(input.connect_timeout_secs, Some(30));
    assert!(input.ssl);
}

#[test]
fn connection_input_ssl_fields_optional() {
    // 老前端不传 SSL 扩展字段时不能报错
    let j = serde_json::json!({
        "name": "old",
        "kind": "mysql",
        "host": "127.0.0.1",
        "username": "root",
        "ssl": false
    });
    let input: dbstudio_lib::store::ConnectionInput =
        serde_json::from_value(j).expect("缺省 SSL 字段应可反序列化");
    assert!(input.ssl_mode.is_none());
    assert!(input.ssl_ca.is_none());
    assert!(input.connect_timeout_secs.is_none());
}

#[test]
fn conn_config_ssl_defaults() {
    // ConnConfig 缺省 SSL 字段时按 disable 处理
    let j = serde_json::json!({
        "kind": "mysql",
        "host": "127.0.0.1",
        "port": 3306,
        "username": "root",
        "password": "root"
    });
    let cfg: dbstudio_lib::driver::ConnConfig =
        serde_json::from_value(j).expect("ConnConfig 反序列化失败");
    assert!(!cfg.ssl);
    assert_eq!(cfg.ssl_mode, "");
    assert!(cfg.ssl_ca.is_none());
    assert!(cfg.connect_timeout_secs.is_none());
}
