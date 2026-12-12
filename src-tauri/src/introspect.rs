//! 元数据快照：一次性取回某库所有表及其列名，供 SQL 编辑器做补全。
//!
//! 每个库只发一条查询（SQLite 用表值函数），避免 N 张表发 N 次请求。

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::driver::{Connection, DbKind};
use crate::error::Result;

/// 列的简要信息（ER 图用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnBrief {
    pub name: String,
    #[serde(rename = "type")]
    pub type_name: String,
    pub pk: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableSchema {
    pub name: String,
    /// 列名（SQL 补全用）
    pub columns: Vec<String>,
    /// 列详情（ER 图用：名称 + 类型 + 是否主键）
    pub details: Vec<ColumnBrief>,
}

pub async fn snapshot(conn: &Arc<dyn Connection>, db: &str) -> Result<Vec<TableSchema>> {
    if conn.kind() == DbKind::Redis || conn.kind() == DbKind::Mongo {
        return Ok(Vec::new());
    }
    let sql = match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, \
                    CASE WHEN COLUMN_KEY = 'PRI' THEN '1' ELSE '0' END \
             FROM information_schema.COLUMNS \
             WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION"
            .to_string(),
        DbKind::Postgres | DbKind::Gauss => "SELECT c.table_name, c.column_name, c.data_type, \
                    CASE WHEN pk.column_name IS NOT NULL THEN '1' ELSE '0' END \
             FROM information_schema.columns c \
             LEFT JOIN ( \
               SELECT kcu.table_name, kcu.column_name \
               FROM information_schema.table_constraints tc \
               JOIN information_schema.key_column_usage kcu \
                 ON tc.constraint_name = kcu.constraint_name \
                AND tc.table_schema = kcu.table_schema \
               WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 \
             ) pk ON pk.table_name = c.table_name AND pk.column_name = c.column_name \
             WHERE c.table_schema = $1 ORDER BY c.table_name, c.ordinal_position"
            .to_string(),
        DbKind::Sqlite => {
            // 表值函数：一次查完所有表的列
            "SELECT m.name AS t, p.name AS c, p.type, \
                    CASE WHEN p.pk > 0 THEN '1' ELSE '0' END \
             FROM sqlite_master m \
             JOIN pragma_table_info(m.name) p \
             WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' \
             ORDER BY m.name, p.cid"
                .to_string()
        }
        DbKind::Redis | DbKind::Mongo => String::new(),
        DbKind::Oracle => format!(
            "SELECT c.table_name, c.column_name, c.data_type, \
                    CASE WHEN pk.column_name IS NOT NULL THEN '1' ELSE '0' END \
             FROM all_tab_columns c \
             LEFT JOIN ( \
               SELECT cc.table_name, cc.column_name \
               FROM all_constraints ac \
               JOIN all_cons_columns cc \
                 ON ac.constraint_name = cc.constraint_name AND ac.owner = cc.owner \
               WHERE ac.constraint_type = 'P' AND ac.owner = '{}' \
             ) pk ON pk.table_name = c.table_name AND pk.column_name = c.column_name \
             WHERE c.owner = '{}' ORDER BY c.table_name, c.column_id",
            db.replace('\'', "''"),
            db.replace('\'', "''")
        ),
        DbKind::Snowflake => format!(
            "SELECT table_schema || '.' || table_name AS table_name, column_name, data_type, \
                    CASE WHEN is_identity = 'YES' THEN '0' ELSE '0' END \
             FROM \"{}\".INFORMATION_SCHEMA.COLUMNS \
             WHERE table_schema <> 'INFORMATION_SCHEMA' \
             ORDER BY table_schema, table_name, ordinal_position",
            db.replace('"', "\"\"")
        ),
        DbKind::Dm => format!(
            "SELECT c.owner || '.' || c.table_name AS table_name, c.column_name, c.data_type, \
                    CASE WHEN pk.column_name IS NOT NULL THEN '1' ELSE '0' END \
             FROM all_tab_columns c \
             LEFT JOIN ( \
               SELECT cc.table_name, cc.column_name \
               FROM all_constraints ac \
               JOIN all_cons_columns cc \
                 ON ac.constraint_name = cc.constraint_name AND ac.owner = cc.owner \
               WHERE ac.constraint_type = 'P' AND ac.owner = '{}' \
             ) pk ON pk.table_name = c.table_name AND pk.column_name = c.column_name \
             WHERE c.owner = '{}' \
             ORDER BY c.owner, c.table_name, c.column_id",
            db.replace('\'', "''"),
            db.replace('\'', "''")
        ),
        DbKind::SqlServer => {
            let prefix = if db.trim().is_empty() {
                String::new()
            } else {
                format!("[{}].", db.replace(']', "]]"))
            };
            format!(
                "SELECT s.name + '.' + t.name AS table_name, c.name AS column_name, \
                        ty.name AS type_name, \
                        CASE WHEN ic.column_id IS NOT NULL THEN '1' ELSE '0' END \
                 FROM {prefix}sys.columns c \
                 JOIN {prefix}sys.objects t ON t.object_id = c.object_id \
                 JOIN {prefix}sys.schemas s ON s.schema_id = t.schema_id \
                 JOIN {prefix}sys.types ty ON ty.user_type_id = c.user_type_id \
                 LEFT JOIN ( \
                   SELECT ic.object_id, ic.column_id \
                   FROM {prefix}sys.index_columns ic \
                   JOIN {prefix}sys.indexes i \
                     ON i.object_id = ic.object_id AND i.index_id = ic.index_id \
                   WHERE i.is_primary_key = 1 \
                 ) ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id \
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
        let ty = r.get(2).and_then(|c| c.as_text()).unwrap_or_default();
        let pk = r
            .get(3)
            .and_then(|c| c.as_text())
            .map(|v| v == "1" || v.eq_ignore_ascii_case("pri"))
            .unwrap_or(false);
        if t.is_empty() {
            continue;
        }
        let brief = ColumnBrief {
            name: c.clone(),
            type_name: ty,
            pk,
        };
        match out.last_mut() {
            Some(last) if last.name == t => {
                last.columns.push(c);
                last.details.push(brief);
            }
            _ => out.push(TableSchema {
                name: t,
                columns: vec![c],
                details: vec![brief],
            }),
        }
    }
    Ok(out)
}
