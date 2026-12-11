//! 结构同步：比较两个库的表结构，生成迁移 DDL。
//!
//! **安全原则**：本模块只负责"比较 + 生成脚本"，执行由上层显式触发，
//! 且前端必须展示脚本让用户确认。
//!
//! 语句生成顺序（保证依赖正确）：
//! 1. CREATE TABLE（不含外键）
//! 2. ALTER TABLE（列 / 索引）
//! 3. ADD FOREIGN KEY（所有表都建好之后）
//! 4. DROP TABLE（仅在显式允许时，逆序）

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::driver::dialect::{ColumnSpec, ForeignKeySpec, IndexSpec, TableSpec};
use crate::driver::{ColumnInfo, Connection, DbKind, ForeignKeyInfo, IndexInfo, TableInfo};
use crate::error::Result;

// ---------------------------------------------------------------- 模型

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnModel {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub default: Option<String>,
    pub auto_increment: bool,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexModel {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FkModel {
    pub name: String,
    pub column: String,
    pub ref_table: String,
    pub ref_column: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableModel {
    pub name: String,
    pub columns: Vec<ColumnModel>,
    pub indexes: Vec<IndexModel>,
    pub foreign_keys: Vec<FkModel>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SchemaModel {
    pub tables: Vec<TableModel>,
}

// ---------------------------------------------------------------- 差异

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TableAction {
    Create,
    Alter,
    Drop,
    Same,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnDiff {
    /// add | drop | modify
    pub action: String,
    pub name: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableDiff {
    pub name: String,
    pub action: TableAction,
    pub column_diffs: Vec<ColumnDiff>,
    pub index_added: Vec<String>,
    pub index_dropped: Vec<String>,
    pub fk_added: Vec<String>,
    pub fk_dropped: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DiffSummary {
    pub create: usize,
    pub alter: usize,
    pub drop: usize,
    pub same: usize,
    pub column_changes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompareResult {
    pub tables: Vec<TableDiff>,
    pub summary: DiffSummary,
    /// 按依赖顺序排列的迁移脚本
    pub statements: Vec<String>,
    /// 警告（如跨数据库类型比较无意义）
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CompareOptions {
    /// 只比较这些表（None = 全部）
    #[serde(default)]
    pub include_tables: Option<Vec<String>>,
    /// 目标库多出来的表是否生成 DROP
    #[serde(default)]
    pub drop_extra_tables: bool,
    /// 是否同步外键
    #[serde(default = "default_true")]
    pub with_foreign_keys: bool,
}

fn default_true() -> bool {
    true
}

impl Default for CompareOptions {
    fn default() -> Self {
        Self {
            include_tables: None,
            drop_extra_tables: false,
            with_foreign_keys: true,
        }
    }
}

// ---------------------------------------------------------------- 读取模型

pub async fn load_schema(conn: &Arc<dyn Connection>, db: &str) -> Result<SchemaModel> {
    let tables: Vec<TableInfo> = conn
        .list_tables(db)
        .await?
        .into_iter()
        .filter(|t| t.kind == "table")
        .collect();

    // 外键一次取全库，再按表分组
    let all_fks: Vec<ForeignKeyInfo> = conn.list_foreign_keys(db).await.unwrap_or_default();

    let mut out = Vec::with_capacity(tables.len());
    for t in tables {
        let cols: Vec<ColumnInfo> = conn.list_columns(db, &t.name).await?;
        let idxs: Vec<IndexInfo> = conn.list_indexes(db, &t.name).await.unwrap_or_default();
        let fks: Vec<FkModel> = all_fks
            .iter()
            .filter(|f| f.table == t.name)
            .map(|f| FkModel {
                name: f.name.clone(),
                column: f.column.clone(),
                ref_table: f.ref_table.clone(),
                ref_column: f.ref_column.clone(),
            })
            .collect();

        out.push(TableModel {
            name: t.name,
            columns: cols
                .into_iter()
                .map(|c| ColumnModel {
                    auto_increment: c.extra.to_lowercase().contains("auto_increment"),
                    name: c.name,
                    type_name: c.type_name,
                    nullable: c.nullable,
                    default: c.default,
                    comment: c.comment,
                })
                .collect(),
            indexes: idxs
                .into_iter()
                .map(|i| IndexModel {
                    name: i.name,
                    columns: i.columns,
                    unique: i.unique,
                    primary: i.primary,
                })
                .collect(),
            foreign_keys: fks,
        });
    }
    Ok(SchemaModel { tables: out })
}

// ---------------------------------------------------------------- 比较

pub fn compare(
    source: &SchemaModel,
    target: &SchemaModel,
    source_kind: DbKind,
    target_kind: DbKind,
    target_db: &str,
    opts: &CompareOptions,
) -> CompareResult {
    let mut warnings = Vec::new();
    if source_kind != target_kind {
        warnings.push(format!(
            "源库（{source_kind:?}）与目标库（{target_kind:?}）类型不同，列类型字符串无法直接比较，\
             生成的 DDL 可能需要手工调整"
        ));
    }

    let src_map: BTreeMap<&str, &TableModel> =
        source.tables.iter().map(|t| (t.name.as_str(), t)).collect();
    let tgt_map: BTreeMap<&str, &TableModel> =
        target.tables.iter().map(|t| (t.name.as_str(), t)).collect();

    let include = |name: &str| match &opts.include_tables {
        Some(list) => list.iter().any(|n| n == name),
        None => true,
    };

    let mut diffs: Vec<TableDiff> = Vec::new();
    let mut summary = DiffSummary::default();

    // 源有 -> 目标无 = 新建；两边都有 = 比较
    for (name, st) in &src_map {
        if !include(name) {
            continue;
        }
        match tgt_map.get(name) {
            None => {
                summary.create += 1;
                diffs.push(TableDiff {
                    name: (*name).to_string(),
                    action: TableAction::Create,
                    column_diffs: st
                        .columns
                        .iter()
                        .map(|c| ColumnDiff {
                            action: "add".into(),
                            name: c.name.clone(),
                            detail: c.type_name.clone(),
                        })
                        .collect(),
                    index_added: st.indexes.iter().map(|i| i.name.clone()).collect(),
                    index_dropped: vec![],
                    fk_added: st.foreign_keys.iter().map(|f| f.name.clone()).collect(),
                    fk_dropped: vec![],
                });
            }
            Some(tt) => {
                let td = diff_table(st, tt, opts);
                if td.action == TableAction::Same {
                    summary.same += 1;
                } else {
                    summary.alter += 1;
                    summary.column_changes += td.column_diffs.len();
                }
                diffs.push(td);
            }
        }
    }

    // 目标有 -> 源无 = 删除（需显式允许）
    if opts.drop_extra_tables {
        for name in tgt_map.keys() {
            if include(name) && !src_map.contains_key(name) {
                summary.drop += 1;
                diffs.push(TableDiff {
                    name: (*name).to_string(),
                    action: TableAction::Drop,
                    column_diffs: vec![],
                    index_added: vec![],
                    index_dropped: vec![],
                    fk_added: vec![],
                    fk_dropped: vec![],
                });
            }
        }
    }

    let statements = generate_statements(
        source,
        target,
        &diffs,
        source_kind,
        target_kind,
        target_db,
        opts,
    );

    CompareResult {
        tables: diffs,
        summary,
        statements,
        warnings,
    }
}

fn diff_table(st: &TableModel, tt: &TableModel, opts: &CompareOptions) -> TableDiff {
    let mut column_diffs = Vec::new();

    let tgt_cols: BTreeMap<&str, &ColumnModel> =
        tt.columns.iter().map(|c| (c.name.as_str(), c)).collect();
    let src_cols: BTreeMap<&str, &ColumnModel> =
        st.columns.iter().map(|c| (c.name.as_str(), c)).collect();

    for c in &st.columns {
        match tgt_cols.get(c.name.as_str()) {
            None => column_diffs.push(ColumnDiff {
                action: "add".into(),
                name: c.name.clone(),
                detail: c.type_name.clone(),
            }),
            Some(tc) => {
                let mut changes = Vec::new();
                if !type_eq(&c.type_name, &tc.type_name) {
                    changes.push(format!("类型 {} → {}", tc.type_name, c.type_name));
                }
                if c.nullable != tc.nullable {
                    changes.push(
                        (if c.nullable {
                            "改为可空"
                        } else {
                            "改为非空"
                        })
                        .to_string(),
                    );
                }
                if norm_default(&c.default) != norm_default(&tc.default) {
                    changes.push(format!(
                        "默认值 {} → {}",
                        tc.default.clone().unwrap_or_else(|| "NULL".into()),
                        c.default.clone().unwrap_or_else(|| "NULL".into())
                    ));
                }
                if c.auto_increment != tc.auto_increment {
                    changes.push("自增属性变化".into());
                }
                if !changes.is_empty() {
                    column_diffs.push(ColumnDiff {
                        action: "modify".into(),
                        name: c.name.clone(),
                        detail: changes.join("；"),
                    });
                }
            }
        }
    }
    for c in &tt.columns {
        if !src_cols.contains_key(c.name.as_str()) {
            column_diffs.push(ColumnDiff {
                action: "drop".into(),
                name: c.name.clone(),
                detail: c.type_name.clone(),
            });
        }
    }

    let tgt_idx: BTreeMap<&str, &IndexModel> =
        tt.indexes.iter().map(|i| (i.name.as_str(), i)).collect();
    let src_idx: BTreeMap<&str, &IndexModel> =
        st.indexes.iter().map(|i| (i.name.as_str(), i)).collect();

    let index_added: Vec<String> = src_idx
        .iter()
        .filter(|(n, i)| !tgt_idx.contains_key(*n) || !index_eq(i, tgt_idx[*n]))
        .map(|(n, _)| (*n).to_string())
        .collect();
    let index_dropped: Vec<String> = tgt_idx
        .keys()
        .filter(|n| !src_idx.contains_key(*n))
        .map(|n| (*n).to_string())
        .collect();

    let (fk_added, fk_dropped) = if opts.with_foreign_keys {
        let tgt_fk: BTreeMap<&str, &FkModel> = tt
            .foreign_keys
            .iter()
            .map(|f| (f.name.as_str(), f))
            .collect();
        let src_fk: BTreeMap<&str, &FkModel> = st
            .foreign_keys
            .iter()
            .map(|f| (f.name.as_str(), f))
            .collect();
        (
            src_fk
                .iter()
                .filter(|(n, f)| {
                    tgt_fk
                        .get(*n)
                        .map(|t| {
                            t.column != f.column
                                || t.ref_table != f.ref_table
                                || t.ref_column != f.ref_column
                        })
                        .unwrap_or(true)
                })
                .map(|(n, _)| (*n).to_string())
                .collect::<Vec<_>>(),
            tgt_fk
                .keys()
                .filter(|n| !src_fk.contains_key(*n))
                .map(|n| (*n).to_string())
                .collect::<Vec<_>>(),
        )
    } else {
        (vec![], vec![])
    };

    let action = if column_diffs.is_empty()
        && index_added.is_empty()
        && index_dropped.is_empty()
        && fk_added.is_empty()
        && fk_dropped.is_empty()
    {
        TableAction::Same
    } else {
        TableAction::Alter
    };

    TableDiff {
        name: st.name.clone(),
        action,
        column_diffs,
        index_added,
        index_dropped,
        fk_added,
        fk_dropped,
    }
}

/// 类型比较：忽略大小写与多余空格
fn type_eq(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.chars()
            .filter(|c| !c.is_whitespace())
            .collect::<String>()
            .to_lowercase()
    };
    norm(a) == norm(b)
}

fn norm_default(d: &Option<String>) -> Option<String> {
    d.as_ref().map(|s| {
        let t = s.trim().trim_matches('\'').to_lowercase();
        // MySQL 8 会把 CURRENT_TIMESTAMP 显示成 CURRENT_TIMESTAMP()
        t.trim_end_matches("()").to_string()
    })
}

fn index_eq(a: &IndexModel, b: &IndexModel) -> bool {
    a.unique == b.unique && a.columns == b.columns
}

// ---------------------------------------------------------------- 生成脚本

#[allow(clippy::too_many_arguments)]
fn generate_statements(
    source: &SchemaModel,
    target: &SchemaModel,
    diffs: &[TableDiff],
    source_kind: DbKind,
    target_kind: DbKind,
    target_db: &str,
    opts: &CompareOptions,
) -> Vec<String> {
    let src_map: BTreeMap<&str, &TableModel> =
        source.tables.iter().map(|t| (t.name.as_str(), t)).collect();
    let tgt_map: BTreeMap<&str, &TableModel> =
        target.tables.iter().map(|t| (t.name.as_str(), t)).collect();

    // 用目标方言生成（脚本要在目标库执行）
    let d = dialect_for(target_kind);
    let mut out: Vec<String> = Vec::new();

    // 1. CREATE TABLE（先不带外键）
    for td in diffs.iter().filter(|t| t.action == TableAction::Create) {
        if let Some(st) = src_map.get(td.name.as_str()) {
            let spec = to_table_spec(st, false);
            out.extend(d.create_table(target_db, &spec));
        }
    }

    // 2. ALTER TABLE
    for td in diffs.iter().filter(|t| t.action == TableAction::Alter) {
        if let (Some(st), Some(tt)) = (src_map.get(td.name.as_str()), tgt_map.get(td.name.as_str()))
        {
            let mut desired = to_table_spec(st, false);
            let original = to_table_spec(tt, false);

            // 目标有、源没有的列 / 索引 -> 显式标记为删除
            for tc in &tt.columns {
                if !st.columns.iter().any(|c| c.name == tc.name) {
                    desired.columns.push(ColumnSpec {
                        name: tc.name.clone(),
                        type_name: tc.type_name.clone(),
                        nullable: true,
                        default: None,
                        auto_increment: false,
                        primary: false,
                        comment: None,
                        original_name: Some(tc.name.clone()),
                        dropped: true,
                    });
                }
            }
            for ti in &tt.indexes {
                if !st.indexes.iter().any(|i| i.name == ti.name) {
                    desired.indexes.push(IndexSpec {
                        name: ti.name.clone(),
                        columns: ti.columns.clone(),
                        unique: ti.unique,
                        primary: ti.primary,
                        dropped: true,
                    });
                }
            }

            out.extend(d.alter_table(target_db, &td.name, &desired, &original));
        }
    }

    // 3. 外键（所有表都建好之后）
    if opts.with_foreign_keys {
        for td in diffs
            .iter()
            .filter(|t| t.action == TableAction::Create || t.action == TableAction::Alter)
        {
            if let Some(st) = src_map.get(td.name.as_str()) {
                // 先删后加
                for fk_name in &td.fk_dropped {
                    out.push(drop_fk_stmt(target_kind, target_db, &td.name, fk_name));
                }
                for fk in &st.foreign_keys {
                    if td.fk_added.contains(&fk.name) {
                        out.push(add_fk_stmt(target_kind, target_db, &td.name, fk));
                    }
                }
            }
        }
    }

    // 4. DROP TABLE（逆序，尽量先删依赖方）
    if opts.drop_extra_tables {
        let mut drops: Vec<&str> = diffs
            .iter()
            .filter(|t| t.action == TableAction::Drop)
            .map(|t| t.name.as_str())
            .collect();
        drops.sort();
        drops.reverse();
        for name in drops {
            out.push(d.drop_table(target_db, name));
        }
    }

    let _ = source_kind;
    out
}

fn to_table_spec(t: &TableModel, with_fk: bool) -> TableSpec {
    // 主键列：从 PRIMARY 索引反推（create_table 只认列上的 primary 标记）
    let pk_cols: Vec<String> = t
        .indexes
        .iter()
        .filter(|i| i.primary)
        .flat_map(|i| i.columns.clone())
        .collect();

    TableSpec {
        name: t.name.clone(),
        columns: t
            .columns
            .iter()
            .map(|c| ColumnSpec {
                name: c.name.clone(),
                type_name: c.type_name.clone(),
                nullable: c.nullable,
                default: c.default.clone(),
                auto_increment: c.auto_increment,
                primary: pk_cols.contains(&c.name),
                comment: c.comment.clone(),
                original_name: Some(c.name.clone()),
                dropped: false,
            })
            .collect(),
        indexes: t
            .indexes
            .iter()
            .map(|i| IndexSpec {
                name: i.name.clone(),
                columns: i.columns.clone(),
                unique: i.unique,
                primary: i.primary,
                dropped: false,
            })
            .collect(),
        foreign_keys: if with_fk {
            t.foreign_keys
                .iter()
                .map(|f| ForeignKeySpec {
                    name: f.name.clone(),
                    column: f.column.clone(),
                    ref_table: f.ref_table.clone(),
                    ref_column: f.ref_column.clone(),
                    on_delete: None,
                    on_update: None,
                    dropped: false,
                })
                .collect()
        } else {
            vec![]
        },
        comment: None,
        engine: None,
        charset: None,
    }
}

fn add_fk_stmt(kind: DbKind, db: &str, table: &str, fk: &FkModel) -> String {
    match kind {
        DbKind::Mysql | DbKind::Mariadb => format!(
            "ALTER TABLE `{db}`.`{table}` ADD CONSTRAINT `{}` FOREIGN KEY (`{}`) REFERENCES `{db}`.`{}` (`{}`);",
            fk.name, fk.column, fk.ref_table, fk.ref_column
        ),
        DbKind::Postgres | DbKind::Gauss => format!(
            "ALTER TABLE \"{db}\".\"{table}\" ADD CONSTRAINT \"{}\" FOREIGN KEY (\"{}\") REFERENCES \"{db}\".\"{}\" (\"{}\");",
            fk.name, fk.column, fk.ref_table, fk.ref_column
        ),
        DbKind::Sqlite => format!(
            "-- SQLite 不支持 ALTER TABLE ADD CONSTRAINT，需重建表以添加外键 {}",
            fk.name
        ),
        DbKind::SqlServer => format!(
            "ALTER TABLE [{}].[dbo].[{}] ADD CONSTRAINT [{}] FOREIGN KEY ([{}]) REFERENCES [{}].[dbo].[{}] ([{}]);",
            db, table, fk.name, fk.column, db, fk.ref_table, fk.ref_column
        ),
        DbKind::Redis => format!("-- Redis 不支持外键 {}", fk.name),
        DbKind::Mongo => format!("-- MongoDB 不支持外键 {}", fk.name),
        DbKind::Oracle => format!(
            "ALTER TABLE \"{db}\".\"{table}\" ADD CONSTRAINT \"{}\" FOREIGN KEY (\"{}\") REFERENCES \"{db}\".\"{}\" (\"{}\");",
            fk.name, fk.column, fk.ref_table, fk.ref_column
        ),
        DbKind::Snowflake => format!(
            "ALTER TABLE \"{db}\".\"{table}\" ADD CONSTRAINT \"{}\" FOREIGN KEY (\"{}\") REFERENCES \"{db}\".\"{}\" (\"{}\");",
            fk.name, fk.column, fk.ref_table, fk.ref_column
        ),
        DbKind::Dm => format!(
            "ALTER TABLE \"{db}\".\"{table}\" ADD CONSTRAINT \"{}\" FOREIGN KEY (\"{}\") REFERENCES \"{db}\".\"{}\" (\"{}\");",
            fk.name, fk.column, fk.ref_table, fk.ref_column
        ),
    }
}

fn drop_fk_stmt(kind: DbKind, db: &str, table: &str, fk_name: &str) -> String {
    match kind {
        DbKind::Mysql | DbKind::Mariadb => {
            format!("ALTER TABLE `{db}`.`{table}` DROP FOREIGN KEY `{fk_name}`;")
        }
        DbKind::Postgres | DbKind::Gauss => {
            format!("ALTER TABLE \"{db}\".\"{table}\" DROP CONSTRAINT \"{fk_name}\";")
        }
        DbKind::Sqlite => format!("-- SQLite 不支持删除外键 {fk_name}"),
        DbKind::SqlServer => {
            format!("ALTER TABLE [{db}].[dbo].[{table}] DROP CONSTRAINT [{fk_name}];")
        }
        DbKind::Redis => format!("-- Redis 不支持外键 {fk_name}"),
        DbKind::Mongo => format!("-- MongoDB 不支持外键 {fk_name}"),
        DbKind::Oracle => {
            format!("ALTER TABLE \"{db}\".\"{table}\" DROP CONSTRAINT \"{fk_name}\";")
        }
        DbKind::Snowflake => {
            format!("ALTER TABLE \"{db}\".\"{table}\" DROP CONSTRAINT \"{fk_name}\";")
        }
        DbKind::Dm => {
            format!("ALTER TABLE \"{db}\".\"{table}\" DROP CONSTRAINT \"{fk_name}\";")
        }
    }
}

fn dialect_for(kind: DbKind) -> &'static dyn crate::driver::dialect::Dialect {
    use crate::driver::dialect::{
        DM_DIALECT, MONGO_DIALECT, MYSQL_DIALECT, ORACLE_DIALECT, POSTGRES_DIALECT, REDIS_DIALECT,
        SNOWFLAKE_DIALECT, SQLITE_DIALECT, SQLSERVER_DIALECT,
    };
    match kind {
        DbKind::Mysql | DbKind::Mariadb => &MYSQL_DIALECT,
        DbKind::Postgres | DbKind::Gauss => &POSTGRES_DIALECT,
        DbKind::Sqlite => &SQLITE_DIALECT,
        DbKind::SqlServer => &SQLSERVER_DIALECT,
        DbKind::Redis => &REDIS_DIALECT,
        DbKind::Mongo => &MONGO_DIALECT,
        DbKind::Oracle => &ORACLE_DIALECT,
        DbKind::Snowflake => &SNOWFLAKE_DIALECT,
        DbKind::Dm => &DM_DIALECT,
    }
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    fn col(name: &str, ty: &str, nullable: bool) -> ColumnModel {
        ColumnModel {
            name: name.into(),
            type_name: ty.into(),
            nullable,
            default: None,
            auto_increment: false,
            comment: None,
        }
    }

    fn table(name: &str, cols: Vec<ColumnModel>) -> TableModel {
        TableModel {
            name: name.into(),
            columns: cols,
            indexes: vec![],
            foreign_keys: vec![],
        }
    }

    fn opts() -> CompareOptions {
        CompareOptions::default()
    }

    #[test]
    fn detects_new_table() {
        let src = SchemaModel {
            tables: vec![table("t1", vec![col("id", "INT", false)])],
        };
        let tgt = SchemaModel::default();
        let r = compare(&src, &tgt, DbKind::Mysql, DbKind::Mysql, "db", &opts());
        assert_eq!(r.summary.create, 1);
        assert_eq!(r.tables[0].action, TableAction::Create);
        assert!(r.statements[0].contains("CREATE TABLE"));
    }

    #[test]
    fn detects_added_column() {
        let src = SchemaModel {
            tables: vec![table(
                "t1",
                vec![col("id", "INT", false), col("name", "VARCHAR(64)", true)],
            )],
        };
        let tgt = SchemaModel {
            tables: vec![table("t1", vec![col("id", "INT", false)])],
        };
        let r = compare(&src, &tgt, DbKind::Mysql, DbKind::Mysql, "db", &opts());
        assert_eq!(r.summary.alter, 1);
        let td = &r.tables[0];
        assert_eq!(td.column_diffs.len(), 1);
        assert_eq!(td.column_diffs[0].action, "add");
        assert_eq!(td.column_diffs[0].name, "name");
        assert!(r.statements.iter().any(|s| s.contains("ADD COLUMN")));
    }

    #[test]
    fn detects_dropped_column() {
        let src = SchemaModel {
            tables: vec![table("t1", vec![col("id", "INT", false)])],
        };
        let tgt = SchemaModel {
            tables: vec![table(
                "t1",
                vec![col("id", "INT", false), col("old", "TEXT", true)],
            )],
        };
        let r = compare(&src, &tgt, DbKind::Mysql, DbKind::Mysql, "db", &opts());
        let td = &r.tables[0];
        assert_eq!(td.column_diffs[0].action, "drop");
        assert!(r.statements.iter().any(|s| s.contains("DROP COLUMN")));
    }

    #[test]
    fn detects_type_change() {
        let src = SchemaModel {
            tables: vec![table("t1", vec![col("id", "BIGINT", false)])],
        };
        let tgt = SchemaModel {
            tables: vec![table("t1", vec![col("id", "INT", false)])],
        };
        let r = compare(&src, &tgt, DbKind::Mysql, DbKind::Mysql, "db", &opts());
        let td = &r.tables[0];
        assert_eq!(td.action, TableAction::Alter);
        assert!(td.column_diffs[0].detail.contains("BIGINT"));
        assert!(r.statements.iter().any(|s| s.contains("MODIFY COLUMN")));
    }

    #[test]
    fn identical_schemas_produce_no_statements() {
        let s = SchemaModel {
            tables: vec![table("t1", vec![col("id", "INT", false)])],
        };
        let r = compare(&s, &s, DbKind::Mysql, DbKind::Mysql, "db", &opts());
        assert_eq!(r.summary.same, 1);
        assert!(r.statements.is_empty());
    }

    #[test]
    fn drop_extra_tables_only_when_enabled() {
        let src = SchemaModel::default();
        let tgt = SchemaModel {
            tables: vec![table("old", vec![col("id", "INT", false)])],
        };
        let r1 = compare(&src, &tgt, DbKind::Mysql, DbKind::Mysql, "db", &opts());
        assert_eq!(r1.summary.drop, 0);
        assert!(r1.statements.is_empty());

        let mut o = opts();
        o.drop_extra_tables = true;
        let r2 = compare(&src, &tgt, DbKind::Mysql, DbKind::Mysql, "db", &o);
        assert_eq!(r2.summary.drop, 1);
        assert!(r2.statements[0].contains("DROP TABLE"));
    }

    #[test]
    fn warns_on_cross_kind_compare() {
        let s = SchemaModel::default();
        let r = compare(&s, &s, DbKind::Mysql, DbKind::Postgres, "db", &opts());
        assert!(!r.warnings.is_empty());
    }

    #[test]
    fn fk_statements_use_target_dialect() {
        let mut t = table("child", vec![col("pid", "INT", true)]);
        t.foreign_keys.push(FkModel {
            name: "fk_parent".into(),
            column: "pid".into(),
            ref_table: "parent".into(),
            ref_column: "id".into(),
        });
        let src = SchemaModel { tables: vec![t] };
        let tgt = SchemaModel::default();

        let my = compare(&src, &tgt, DbKind::Mysql, DbKind::Mysql, "db", &opts());
        assert!(
            my.statements
                .iter()
                .any(|s| s.contains("ADD CONSTRAINT `fk_parent`"))
        );

        let pg = compare(&src, &tgt, DbKind::Mysql, DbKind::Postgres, "db", &opts());
        assert!(
            pg.statements
                .iter()
                .any(|s| s.contains("ADD CONSTRAINT \"fk_parent\""))
        );
    }

    #[test]
    fn default_normalization() {
        assert_eq!(
            norm_default(&Some("CURRENT_TIMESTAMP()".into())),
            norm_default(&Some("current_timestamp".into()))
        );
        assert_eq!(norm_default(&Some("'0'".into())), Some("0".into()));
    }
}
