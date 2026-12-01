//! 元数据快照：一次性取回某库所有表及其列名，供 SQL 编辑器做补全。
//!
//! 每个库只发一条查询（SQLite 用表值函数），避免 N 张表发 N 次请求。

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::driver::{Connection, DbKind};
use crate::error::Result;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableSchema {
    pub name: String,
    pub columns: Vec<String>,
}

pub async fn snapshot(conn: &Arc<dyn Connection>, db: &str) -> Result<Vec<TableSchema>> {
    if conn.kind() == DbKind::Redis || conn.kind() == DbKind::Mongo {
        return Ok(Vec::new());
    }
    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            "SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS \
             WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION"
                .to_string()
        }
        DbKind::Postgres | DbKind::Gauss => {
            "SELECT table_name, column_name FROM information_schema.columns \
             WHERE table_schema = $1 ORDER BY table_name, ordinal_position"
                .to_string()
        }
        DbKind::Sqlite => {
            // 表值函数：一次查完所有表的列
            "SELECT m.name AS t, p.name AS c FROM sqlite_master m \
             JOIN pragma_table_info(m.name) p \
             WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' \
             ORDER BY m.name, p.cid"
                .to_string()
        }
        DbKind::Redis | DbKind::Mongo => String::new(),
        DbKind::Oracle => format!(
            "SELECT table_name, column_name FROM all_tab_columns              WHERE owner = '{}' ORDER BY table_name, column_id",
            db.replace('\'', "''")
        ),
        DbKind::Snowflake => format!(
            "SELECT table_schema || '.' || table_name AS table_name, column_name \
             FROM \"{}\".INFORMATION_SCHEMA.COLUMNS \
             WHERE table_schema <> 'INFORMATION_SCHEMA' \
             ORDER BY table_schema, table_name, ordinal_position",
            db.replace('"', "\"\"")
        ),
        DbKind::Dm => format!(
            "SELECT owner || '.' || table_name AS table_name, column_name \
             FROM all_tab_columns WHERE owner = '{}' \
             ORDER BY owner, table_name, column_id",
            db.replace('\'', "''")
        ),
        DbKind::SqlServer => {
            let prefix = if db.trim().is_empty() {
                String::new()
            } else {
                format!("[{}].", db.replace(']', "]]"))
            };
            format!(
                "SELECT s.name + '.' + t.name AS table_name, c.name AS column_name \
                 FROM {prefix}sys.columns c \
                 JOIN {prefix}sys.objects t ON t.object_id = c.object_id \
                 JOIN {prefix}sys.schemas s ON s.schema_id = t.schema_id \
                 WHERE t.type IN ('U','V') AND t.is_ms_shipped = 0 \
                 ORDER BY table_name, c.column_id"
            )
        }
    };

    // 参数化：MySQL 用 ?，PG 用 $1；SQLite 不需要参数
    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => {
            sql.replace('?', &format!("'{}'", db.replace('\'', "''")))
        }
        DbKind::Postgres | DbKind::Gauss => {
            sql.replace("$1", &format!("'{}'", db.replace('\'', "''")))
        }
        DbKind::Sqlite
        | DbKind::SqlServer
        | DbKind::Redis
        | DbKind::Mongo
        | DbKind::Oracle
        | DbKind::Snowflake
        | DbKind::Dm => sql,
    };

    let (_, rows) = conn.query_rows(&sql, 100_000).await?;

    let mut out: Vec<TableSchema> = Vec::new();
    for r in rows {
        let t = r.first().and_then(|c| c.as_text()).unwrap_or_default();
        let c = r.get(1).and_then(|c| c.as_text()).unwrap_or_default();
        if t.is_empty() {
            continue;
        }
        match out.last_mut() {
            Some(last) if last.name == t => last.columns.push(c),
            _ => out.push(TableSchema {
                name: t,
                columns: vec![c],
            }),
        }
    }
    Ok(out)
}
