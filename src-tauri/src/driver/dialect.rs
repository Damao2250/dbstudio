//! SQL 方言层：所有 SQL 文本生成集中在这里。
//!
//! 业务层（commands / 前端）只描述"想做什么"，由方言决定"怎么写 SQL"。
//! 新增数据源时，实现一个 `Dialect` 即可获得 DDL 生成、行编辑、分页等全部能力。

use serde::{Deserialize, Serialize};

use super::sql_split;
use super::{CellValue, DbKind};

// ---------------------------------------------------------------- 规格定义

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnSpec {
    pub name: String,
    /// 原生类型字符串，如 `VARCHAR(255)`、`int8`、`TEXT`
    pub type_name: String,
    #[serde(default)]
    pub nullable: bool,
    /// 默认值原始 SQL 表达式（如 `'0'`、`CURRENT_TIMESTAMP`、`NULL`）
    #[serde(default)]
    pub default: Option<String>,
    #[serde(default)]
    pub auto_increment: bool,
    #[serde(default)]
    pub primary: bool,
    #[serde(default)]
    pub comment: Option<String>,
    /// 编辑已有表时用于识别重命名
    #[serde(default)]
    pub original_name: Option<String>,
    #[serde(default)]
    pub dropped: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexSpec {
    pub name: String,
    pub columns: Vec<String>,
    #[serde(default)]
    pub unique: bool,
    #[serde(default)]
    pub primary: bool,
    #[serde(default)]
    pub dropped: bool,
}

/// 外键定义（表设计器编辑用）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ForeignKeySpec {
    /// 约束名
    pub name: String,
    /// 本表列
    pub column: String,
    /// 引用表
    pub ref_table: String,
    /// 引用列
    pub ref_column: String,
    /// ON DELETE 行为（CASCADE / SET NULL / RESTRICT / NO ACTION / SET DEFAULT）
    #[serde(default)]
    pub on_delete: Option<String>,
    /// ON UPDATE 行为
    #[serde(default)]
    pub on_update: Option<String>,
    #[serde(default)]
    pub dropped: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableSpec {
    pub name: String,
    #[serde(default)]
    pub columns: Vec<ColumnSpec>,
    #[serde(default)]
    pub indexes: Vec<IndexSpec>,
    #[serde(default)]
    pub foreign_keys: Vec<ForeignKeySpec>,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub engine: Option<String>,
    #[serde(default)]
    pub charset: Option<String>,
}

// ---------------------------------------------------------------- trait

pub trait Dialect: Send + Sync {
    fn kind(&self) -> DbKind;

    /// 标识符引用
    fn quote(&self, ident: &str) -> String;

    /// 库名.表名
    fn qualify(&self, db: &str, table: &str) -> String;

    /// 字面量（用于生成可读的 SQL 预览 / 行编辑语句）
    fn literal(&self, v: &CellValue) -> String;

    fn limit_offset(&self, sql: &str, limit: u64, offset: u64) -> String {
        format!("{sql} LIMIT {limit} OFFSET {offset}")
    }

    /// 列的去重值（列头筛选下拉的值列表）
    ///
    /// 用 GROUP BY 而不是 DISTINCT：MySQL 下 GROUP BY 能走索引且顺序稳定，
    /// 而且 NULL 会作为一个独立分组出现，正好对应「(空)」这一项。
    fn distinct_values(&self, db: &str, table: &str, column: &str, limit: u64) -> String {
        format!(
            "SELECT {col} FROM {t} GROUP BY {col} ORDER BY {col} LIMIT {limit}",
            col = self.quote(column),
            t = self.qualify(db, table),
        )
    }

    fn split_statements(&self, script: &str) -> Vec<String> {
        sql_split::split(script)
    }

    // ------------------------------------------------------------ DDL

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String>;

    /// 对比 desired / original，生成 ALTER 语句（original 为空表示新建）
    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String>;

    fn drop_table(&self, db: &str, table: &str) -> String {
        format!("DROP TABLE {}", self.qualify(db, table))
    }

    fn truncate_table(&self, db: &str, table: &str) -> String {
        format!("TRUNCATE TABLE {}", self.qualify(db, table))
    }

    /// 清空表要执行的语句序列。
    ///
    /// 第一条是主操作，失败必须报错；后续是「尽力而为」的收尾
    /// （例如 SQLite 需要额外重置自增序列），失败可以忽略。
    fn truncate_statements(&self, db: &str, table: &str) -> Vec<String> {
        vec![self.truncate_table(db, table)]
    }

    fn rename_table(&self, db: &str, from: &str, to: &str) -> String {
        format!(
            "ALTER TABLE {} RENAME TO {}",
            self.qualify(db, from),
            self.quote(to)
        )
    }

    // ------------------------------------------------------------ DML

    fn insert_row(&self, db: &str, table: &str, cols: &[(String, CellValue)]) -> String {
        let names = cols
            .iter()
            .map(|(c, _)| self.quote(c))
            .collect::<Vec<_>>()
            .join(", ");
        let vals = cols
            .iter()
            .map(|(_, v)| self.literal(v))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "INSERT INTO {} ({names}) VALUES ({vals})",
            self.qualify(db, table)
        )
    }

    fn update_row(
        &self,
        db: &str,
        table: &str,
        set: &[(String, CellValue)],
        pk: &[(String, CellValue)],
    ) -> String {
        let sets = set
            .iter()
            .map(|(c, v)| format!("{} = {}", self.quote(c), self.literal(v)))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "UPDATE {} SET {sets} WHERE {}",
            self.qualify(db, table),
            self.where_pk(pk)
        )
    }

    fn delete_row(&self, db: &str, table: &str, pk: &[(String, CellValue)]) -> String {
        format!(
            "DELETE FROM {} WHERE {}",
            self.qualify(db, table),
            self.where_pk(pk)
        )
    }

    fn where_pk(&self, pk: &[(String, CellValue)]) -> String {
        pk.iter()
            .map(|(c, v)| match v {
                CellValue::Null => format!("{} IS NULL", self.quote(c)),
                _ => format!("{} = {}", self.quote(c), self.literal(v)),
            })
            .collect::<Vec<_>>()
            .join(" AND ")
    }

    /// 生成"取表数据"的 SQL（带排序/过滤）
    fn select_page(
        &self,
        db: &str,
        table: &str,
        limit: u64,
        offset: u64,
        order_by: Option<&str>,
        filter: Option<&str>,
    ) -> String {
        let mut sql = format!("SELECT * FROM {}", self.qualify(db, table));
        if let Some(f) = filter.filter(|f| !f.trim().is_empty()) {
            sql.push_str(" WHERE ");
            sql.push_str(f);
        }
        if let Some(o) = order_by.filter(|o| !o.trim().is_empty()) {
            sql.push_str(" ORDER BY ");
            sql.push_str(o);
        }
        self.limit_offset(&sql, limit, offset)
    }

    fn count_sql(&self, db: &str, table: &str, filter: Option<&str>) -> String {
        let mut sql = format!("SELECT COUNT(*) FROM {}", self.qualify(db, table));
        if let Some(f) = filter.filter(|f| !f.trim().is_empty()) {
            sql.push_str(" WHERE ");
            sql.push_str(f);
        }
        sql
    }
}

// ---------------------------------------------------------------- 公共工具

fn escape_single(s: &str, backslash: bool) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '\'' => out.push_str("''"),
            '\\' if backslash => out.push_str("\\\\"),
            _ => out.push(ch),
        }
    }
    out
}

/// 生成 `DEFAULT xxx` 子句（不含前导空格）。
///
/// 为什么不能直接拼：MySQL 的 `COLUMN_DEFAULT` 对字符串默认值返回**不带引号的裸值**
/// （`DEFAULT 'hello'` 读回来是 `hello`），直接拼进 `DEFAULT {}` 会生成
/// `DEFAULT hello` → ERROR 1064。这里按列类型和值的形态补引号。
///
/// 返回 None 表示「不加 DEFAULT 子句」。
fn default_clause(def: &str, type_name: &str, backslash: bool) -> Option<String> {
    let d = def.trim();
    let ty = type_name.to_lowercase();

    let is_num_type = [
        "int", "decimal", "numeric", "float", "double", "real", "serial", "bit", "bool",
    ]
    .iter()
    .any(|k| ty.contains(k));

    // 空值：字符串列允许 DEFAULT ''，数字列没有意义
    if d.is_empty() {
        return if is_num_type {
            None
        } else {
            Some("DEFAULT ''".into())
        };
    }

    let upper = d.to_uppercase();

    // 已经是 SQL 关键字 / 函数调用 → 原样
    let is_expr = matches!(
        upper.as_str(),
        "NULL"
            | "CURRENT_TIMESTAMP"
            | "CURRENT_DATE"
            | "CURRENT_TIME"
            | "NOW()"
            | "LOCALTIME"
            | "LOCALTIMESTAMP"
            | "TRUE"
            | "FALSE"
    ) || upper.starts_with("CURRENT_TIMESTAMP(")
        || upper.starts_with("NEXTVAL(")
        || upper.starts_with("UUID")
        || upper.starts_with("GEN_RANDOM_UUID");
    if is_expr {
        return Some(format!("DEFAULT {d}"));
    }

    // 已经带引号，或 PG 的类型转换表达式（'x'::text）→ 原样
    let quoted = (d.starts_with('\'') && d.ends_with('\'') && d.len() >= 2)
        || (d.starts_with('"') && d.ends_with('"') && d.len() >= 2);
    if quoted || d.contains("::") {
        return Some(format!("DEFAULT {d}"));
    }

    // 数字字面量 + 数字类型 → 原样
    if is_num_type && d.parse::<f64>().is_ok() {
        return Some(format!("DEFAULT {d}"));
    }

    // 其余一律当字符串字面量
    Some(format!("DEFAULT '{}'", escape_single(d, backslash)))
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02X}"));
    }
    s
}

fn num_f64(v: f64) -> String {
    if v.is_finite() {
        format!("{v}")
    } else {
        "NULL".to_string()
    }
}

// ---------------------------------------------------------------- MySQL

pub struct MySqlDialect {
    /// 旧版 MySQL（5.7）兼容：用 CHANGE COLUMN 代替 RENAME COLUMN
    pub legacy: bool,
}

pub static MYSQL_DIALECT: MySqlDialect = MySqlDialect { legacy: false };
pub static MYSQL_LEGACY_DIALECT: MySqlDialect = MySqlDialect { legacy: true };

impl Dialect for MySqlDialect {
    fn kind(&self) -> DbKind {
        DbKind::Mysql
    }

    fn quote(&self, ident: &str) -> String {
        format!("`{}`", ident.replace('`', "``"))
    }

    fn qualify(&self, db: &str, table: &str) -> String {
        format!("{}.{}", self.quote(db), self.quote(table))
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "NULL".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, true))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("X'{preview}'")
                } else {
                    format!("X'{}'", hex(raw))
                }
            }
        }
    }

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String> {
        let mut defs: Vec<String> = Vec::new();
        for c in spec.columns.iter().filter(|c| !c.dropped) {
            let mut d = format!("{} {}", self.quote(&c.name), c.type_name);
            if !c.nullable {
                d.push_str(" NOT NULL");
            } else {
                d.push_str(" NULL");
            }
            if c.auto_increment {
                d.push_str(" AUTO_INCREMENT");
            }
            if let Some(clause) = c
                .default
                .as_deref()
                .and_then(|def| default_clause(def, &c.type_name, true))
            {
                d.push(' ');
                d.push_str(&clause);
            }
            if let Some(cm) = c.comment.as_ref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" COMMENT '{}'", escape_single(cm, true)));
            }
            defs.push(d);
        }

        let pk: Vec<String> = spec
            .columns
            .iter()
            .filter(|c| c.primary && !c.dropped)
            .map(|c| self.quote(&c.name))
            .collect();
        if !pk.is_empty() {
            defs.push(format!("PRIMARY KEY ({})", pk.join(", ")));
        }
        for idx in spec.indexes.iter().filter(|i| !i.dropped && !i.primary) {
            let cols = idx
                .columns
                .iter()
                .map(|c| self.quote(c))
                .collect::<Vec<_>>()
                .join(", ");
            if idx.unique {
                defs.push(format!("UNIQUE KEY {} ({cols})", self.quote(&idx.name)));
            } else {
                defs.push(format!("KEY {} ({cols})", self.quote(&idx.name)));
            }
        }

        // 外键
        for fk in spec.foreign_keys.iter().filter(|f| !f.dropped) {
            let mut d = format!(
                "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.qualify(db, &fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            defs.push(d);
        }

        let mut sql = format!(
            "CREATE TABLE {} (\n  {}\n)",
            self.qualify(db, &spec.name),
            defs.join(",\n  ")
        );
        sql.push_str(&format!(
            " ENGINE={}",
            spec.engine.clone().unwrap_or_else(|| "InnoDB".into())
        ));
        sql.push_str(&format!(
            " DEFAULT CHARSET={}",
            spec.charset.clone().unwrap_or_else(|| "utf8mb4".into())
        ));
        if let Some(cm) = spec.comment.as_ref().filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" COMMENT='{}'", escape_single(cm, true)));
        }
        vec![sql]
    }

    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String> {
        let mut clauses: Vec<String> = Vec::new();

        for c in &desired.columns {
            let orig = original
                .columns
                .iter()
                .find(|o| Some(&o.name) == c.original_name.as_ref().or(Some(&c.name)));

            if c.dropped {
                if orig.is_some() {
                    clauses.push(format!("DROP COLUMN {}", self.quote(&c.name)));
                }
                continue;
            }

            match orig {
                None => {
                    let mut d = format!("ADD COLUMN {} {}", self.quote(&c.name), c.type_name);
                    d.push_str(if c.nullable { " NULL" } else { " NOT NULL" });
                    if c.auto_increment {
                        d.push_str(" AUTO_INCREMENT");
                    }
                    if let Some(clause) = c
                        .default
                        .as_deref()
                        .and_then(|def| default_clause(def, &c.type_name, true))
                    {
                        d.push(' ');
                        d.push_str(&clause);
                    }
                    if let Some(cm) = c.comment.as_ref().filter(|s| !s.is_empty()) {
                        d.push_str(&format!(" COMMENT '{}'", escape_single(cm, true)));
                    }
                    clauses.push(d);
                }
                Some(o) => {
                    let mut renamed_legacy = false;
                    if o.name != c.name {
                        if self.legacy {
                            // MySQL 5.7 没有 RENAME COLUMN，用 CHANGE COLUMN 同时完成改名和定义。
                            let mut d = format!(
                                "CHANGE COLUMN {} {} {}",
                                self.quote(&o.name),
                                self.quote(&c.name),
                                c.type_name
                            );
                            d.push_str(if c.nullable { " NULL" } else { " NOT NULL" });
                            if c.auto_increment {
                                d.push_str(" AUTO_INCREMENT");
                            }
                            if let Some(clause) = c
                                .default
                                .as_deref()
                                .and_then(|def| default_clause(def, &c.type_name, true))
                            {
                                d.push(' ');
                                d.push_str(&clause);
                            }
                            if let Some(cm) = c.comment.as_ref().filter(|s| !s.is_empty()) {
                                d.push_str(&format!(" COMMENT '{}'", escape_single(cm, true)));
                            }
                            clauses.push(d);
                            renamed_legacy = true;
                        } else {
                            clauses.push(format!(
                                "RENAME COLUMN {} TO {}",
                                self.quote(&o.name),
                                self.quote(&c.name)
                            ));
                        }
                    }
                    let changed = o.type_name != c.type_name
                        || o.nullable != c.nullable
                        || o.default != c.default
                        || o.comment != c.comment
                        || o.auto_increment != c.auto_increment;
                    if changed && !renamed_legacy {
                        let mut d =
                            format!("MODIFY COLUMN {} {}", self.quote(&c.name), c.type_name);
                        d.push_str(if c.nullable { " NULL" } else { " NOT NULL" });
                        if c.auto_increment {
                            d.push_str(" AUTO_INCREMENT");
                        }
                        if let Some(clause) = c
                            .default
                            .as_deref()
                            .and_then(|def| default_clause(def, &c.type_name, true))
                        {
                            d.push(' ');
                            d.push_str(&clause);
                        }
                        if let Some(cm) = c.comment.as_ref().filter(|s| !s.is_empty()) {
                            d.push_str(&format!(" COMMENT '{}'", escape_single(cm, true)));
                        }
                        clauses.push(d);
                    }
                }
            }
        }

        // 索引
        for idx in &desired.indexes {
            let orig = original.indexes.iter().find(|o| o.name == idx.name);
            if idx.dropped {
                if orig.is_some() {
                    if orig.map(|o| o.primary).unwrap_or(false) {
                        clauses.push("DROP PRIMARY KEY".into());
                    } else {
                        clauses.push(format!("DROP INDEX {}", self.quote(&idx.name)));
                    }
                }
                continue;
            }
            if orig.is_none() {
                let cols = idx
                    .columns
                    .iter()
                    .map(|c| self.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ");
                if idx.primary {
                    clauses.push(format!("ADD PRIMARY KEY ({cols})"));
                } else if idx.unique {
                    clauses.push(format!("ADD UNIQUE KEY {} ({cols})", self.quote(&idx.name)));
                } else {
                    clauses.push(format!("ADD KEY {} ({cols})", self.quote(&idx.name)));
                }
            }
        }

        if let Some(cm) = desired.comment.as_ref()
            && original.comment.as_ref() != Some(cm)
        {
            clauses.push(format!("COMMENT='{}'", escape_single(cm, true)));
        }

        // 外键：MySQL 不允许同一 ALTER TABLE 里先删后加同名约束，
        // 所以 DROP 和 ADD 拆成两条语句。
        let mut fk_drops: Vec<String> = Vec::new();
        let mut fk_adds: Vec<String> = Vec::new();
        for fk in &desired.foreign_keys {
            let orig = original.foreign_keys.iter().find(|o| o.name == fk.name);
            if fk.dropped {
                if orig.is_some() {
                    fk_drops.push(format!("DROP FOREIGN KEY {}", self.quote(&fk.name)));
                }
                continue;
            }
            // 已存在（且当前真的存在）且未变更则跳过
            if let Some(o) = orig {
                if !o.dropped
                    && o.column == fk.column
                    && o.ref_table == fk.ref_table
                    && o.ref_column == fk.ref_column
                    && o.on_delete == fk.on_delete
                    && o.on_update == fk.on_update
                {
                    continue;
                }
                // original 里标记为 dropped 说明库里已经没有，不需要 DROP
                if !o.dropped {
                    fk_drops.push(format!("DROP FOREIGN KEY {}", self.quote(&fk.name)));
                }
            }
            let mut d = format!(
                "ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.qualify(db, &fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            fk_adds.push(d);
        }

        let mut stmts: Vec<String> = Vec::new();
        if !clauses.is_empty() {
            stmts.push(format!(
                "ALTER TABLE {} \n  {}",
                self.qualify(db, table),
                clauses.join(",\n  ")
            ));
        }
        if !fk_drops.is_empty() {
            stmts.push(format!(
                "ALTER TABLE {} \n  {}",
                self.qualify(db, table),
                fk_drops.join(",\n  ")
            ));
        }
        if !fk_adds.is_empty() {
            stmts.push(format!(
                "ALTER TABLE {} \n  {}",
                self.qualify(db, table),
                fk_adds.join(",\n  ")
            ));
        }
        stmts
    }
}

// ---------------------------------------------------------------- PostgreSQL

pub struct PostgresDialect {
    /// 旧版 PostgreSQL（9.x）兼容：用 SERIAL / BIGSERIAL 代替 IDENTITY
    pub legacy: bool,
}

pub static POSTGRES_DIALECT: PostgresDialect = PostgresDialect { legacy: false };
pub static POSTGRES_LEGACY_DIALECT: PostgresDialect = PostgresDialect { legacy: true };

impl Dialect for PostgresDialect {
    fn kind(&self) -> DbKind {
        DbKind::Postgres
    }

    fn quote(&self, ident: &str) -> String {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }

    fn qualify(&self, db: &str, table: &str) -> String {
        format!("{}.{}", self.quote(db), self.quote(table))
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "NULL".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("'\\x{preview}'::bytea")
                } else {
                    format!("'\\x{}'::bytea", hex(raw))
                }
            }
        }
    }

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String> {
        let mut defs: Vec<String> = Vec::new();
        for c in spec.columns.iter().filter(|c| !c.dropped) {
            let type_name = if self.legacy && c.auto_increment {
                pg_serial_type(&c.type_name).to_string()
            } else {
                c.type_name.clone()
            };
            let mut d = format!("{} {}", self.quote(&c.name), type_name);
            if c.auto_increment && !self.legacy {
                d.push_str(" GENERATED BY DEFAULT AS IDENTITY");
            }
            if !c.nullable {
                d.push_str(" NOT NULL");
            }
            if let Some(clause) = c
                .default
                .as_deref()
                .and_then(|def| default_clause(def, &c.type_name, true))
            {
                d.push(' ');
                d.push_str(&clause);
            }
            defs.push(d);
        }
        let pk: Vec<String> = spec
            .columns
            .iter()
            .filter(|c| c.primary && !c.dropped)
            .map(|c| self.quote(&c.name))
            .collect();
        if !pk.is_empty() {
            defs.push(format!(
                "CONSTRAINT {} PRIMARY KEY ({})",
                self.quote(&format!("{}_pkey", spec.name)),
                pk.join(", ")
            ));
        }

        let mut stmts = vec![format!(
            "CREATE TABLE {} (\n  {}\n)",
            self.qualify(db, &spec.name),
            defs.join(",\n  ")
        )];
        for idx in spec.indexes.iter().filter(|i| !i.dropped && !i.primary) {
            let cols = idx
                .columns
                .iter()
                .map(|c| self.quote(c))
                .collect::<Vec<_>>()
                .join(", ");
            stmts.push(format!(
                "CREATE {}INDEX {} ON {} ({cols})",
                if idx.unique { "UNIQUE " } else { "" },
                self.quote(&idx.name),
                self.qualify(db, &spec.name)
            ));
        }
        if let Some(cm) = spec.comment.as_ref().filter(|s| !s.is_empty()) {
            stmts.push(format!(
                "COMMENT ON TABLE {} IS '{}'",
                self.qualify(db, &spec.name),
                escape_single(cm, false)
            ));
        }
        // 外键（PostgreSQL 用 ALTER TABLE ADD CONSTRAINT）
        for fk in spec.foreign_keys.iter().filter(|f| !f.dropped) {
            let mut d = format!(
                "ALTER TABLE {} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.qualify(db, &spec.name),
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.qualify(db, &fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            stmts.push(d);
        }
        stmts
    }

    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String> {
        let q = self.qualify(db, table);
        let mut stmts: Vec<String> = Vec::new();

        for c in &desired.columns {
            let orig = original
                .columns
                .iter()
                .find(|o| Some(&o.name) == c.original_name.as_ref().or(Some(&c.name)));

            if c.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP COLUMN {}",
                        self.quote(&c.name)
                    ));
                }
                continue;
            }
            match orig {
                None => {
                    let mut d = format!(
                        "ALTER TABLE {q} ADD COLUMN {} {}",
                        self.quote(&c.name),
                        c.type_name
                    );
                    if !c.nullable {
                        d.push_str(" NOT NULL");
                    }
                    if let Some(clause) = c
                        .default
                        .as_deref()
                        .and_then(|def| default_clause(def, &c.type_name, true))
                    {
                        d.push(' ');
                        d.push_str(&clause);
                    }
                    stmts.push(d);
                }
                Some(o) => {
                    if o.name != c.name {
                        stmts.push(format!(
                            "ALTER TABLE {q} RENAME COLUMN {} TO {}",
                            self.quote(&o.name),
                            self.quote(&c.name)
                        ));
                    }
                    if o.type_name != c.type_name {
                        stmts.push(format!(
                            "ALTER TABLE {q} ALTER COLUMN {} TYPE {}",
                            self.quote(&c.name),
                            c.type_name
                        ));
                    }
                    if o.nullable != c.nullable {
                        stmts.push(format!(
                            "ALTER TABLE {q} ALTER COLUMN {} {} NOT NULL",
                            self.quote(&c.name),
                            if c.nullable { "DROP" } else { "SET" }
                        ));
                    }
                    if o.default != c.default {
                        match c.default.as_ref().filter(|d| !d.trim().is_empty()) {
                            Some(def) => stmts.push(format!(
                                "ALTER TABLE {q} ALTER COLUMN {} SET DEFAULT {def}",
                                self.quote(&c.name)
                            )),
                            None => stmts.push(format!(
                                "ALTER TABLE {q} ALTER COLUMN {} DROP DEFAULT",
                                self.quote(&c.name)
                            )),
                        }
                    }
                }
            }
        }

        for idx in &desired.indexes {
            let orig = original.indexes.iter().find(|o| o.name == idx.name);
            if idx.dropped {
                if orig.is_some() {
                    if orig.map(|o| o.primary).unwrap_or(false) {
                        stmts.push(format!(
                            "ALTER TABLE {q} DROP CONSTRAINT {}",
                            self.quote(&format!("{table}_pkey"))
                        ));
                    } else {
                        stmts.push(format!("DROP INDEX {}", self.quote(&idx.name)));
                    }
                }
                continue;
            }
            if orig.is_none() {
                let cols = idx
                    .columns
                    .iter()
                    .map(|c| self.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ");
                if idx.primary {
                    stmts.push(format!(
                        "ALTER TABLE {q} ADD CONSTRAINT {} PRIMARY KEY ({cols})",
                        self.quote(&format!("{table}_pkey"))
                    ));
                } else {
                    stmts.push(format!(
                        "CREATE {}INDEX {} ON {q} ({cols})",
                        if idx.unique { "UNIQUE " } else { "" },
                        self.quote(&idx.name)
                    ));
                }
            }
        }

        if let Some(cm) = desired.comment.as_ref()
            && original.comment.as_ref() != Some(cm)
        {
            stmts.push(format!(
                "COMMENT ON TABLE {q} IS '{}'",
                escape_single(cm, false)
            ));
        }
        // 外键：先删后加
        for fk in &desired.foreign_keys {
            let orig = original.foreign_keys.iter().find(|o| o.name == fk.name);
            if fk.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP CONSTRAINT {}",
                        self.quote(&fk.name)
                    ));
                }
                continue;
            }
            if let Some(o) = orig {
                if !o.dropped
                    && o.column == fk.column
                    && o.ref_table == fk.ref_table
                    && o.ref_column == fk.ref_column
                    && o.on_delete == fk.on_delete
                    && o.on_update == fk.on_update
                {
                    continue;
                }
                // original 里标记为 dropped 说明库里已经没有，不需要 DROP
                if !o.dropped {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP CONSTRAINT {}",
                        self.quote(&fk.name)
                    ));
                }
            }
            let mut d = format!(
                "ALTER TABLE {q} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.qualify(db, &fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            stmts.push(d);
        }
        stmts
    }

    fn truncate_table(&self, db: &str, table: &str) -> String {
        format!("TRUNCATE TABLE {} CASCADE", self.qualify(db, table))
    }
}

// ---------------------------------------------------------------- SQLite

pub struct SqliteDialect;

pub static SQLITE_DIALECT: SqliteDialect = SqliteDialect;

impl Dialect for SqliteDialect {
    fn kind(&self) -> DbKind {
        DbKind::Sqlite
    }

    /// SQLite 没有 `TRUNCATE TABLE`，等价操作是 `DELETE FROM`。
    /// 另外 `INTEGER PRIMARY KEY AUTOINCREMENT` 的计数器存在 sqlite_sequence 里，
    /// 只删数据不重置的话，新插入的行 id 会接着涨，不符合「截断」的语义。
    /// 单语句版本也返回 `DELETE FROM`，避免有人直接调它拿到非法 SQL。
    fn truncate_table(&self, db: &str, table: &str) -> String {
        format!("DELETE FROM {}", self.qualify(db, table))
    }

    fn truncate_statements(&self, db: &str, table: &str) -> Vec<String> {
        vec![
            self.truncate_table(db, table),
            format!(
                "DELETE FROM sqlite_sequence WHERE name = '{}'",
                table.replace('\'', "''")
            ),
        ]
    }

    fn quote(&self, ident: &str) -> String {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }

    fn qualify(&self, db: &str, table: &str) -> String {
        if db.is_empty() || db == "main" {
            self.quote(table)
        } else {
            format!("{}.{}", self.quote(db), self.quote(table))
        }
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "NULL".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("X'{preview}'")
                } else {
                    format!("X'{}'", hex(raw))
                }
            }
        }
    }

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String> {
        let mut defs: Vec<String> = Vec::new();
        for c in spec.columns.iter().filter(|c| !c.dropped) {
            let mut d = format!("{} {}", self.quote(&c.name), c.type_name);
            if c.primary && c.auto_increment {
                d.push_str(" PRIMARY KEY AUTOINCREMENT");
            } else if c.primary {
                d.push_str(" PRIMARY KEY");
            }
            if !c.nullable && !c.primary {
                d.push_str(" NOT NULL");
            }
            if let Some(clause) = c
                .default
                .as_deref()
                .and_then(|def| default_clause(def, &c.type_name, true))
            {
                d.push(' ');
                d.push_str(&clause);
            }
            defs.push(d);
        }
        // 外键（SQLite 只支持在 CREATE TABLE 里定义）
        for fk in spec.foreign_keys.iter().filter(|f| !f.dropped) {
            let mut d = format!(
                "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.quote(&fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            defs.push(d);
        }
        let mut stmts = vec![format!(
            "CREATE TABLE {} (\n  {}\n)",
            self.qualify(db, &spec.name),
            defs.join(",\n  ")
        )];
        for idx in spec.indexes.iter().filter(|i| !i.dropped && !i.primary) {
            let cols = idx
                .columns
                .iter()
                .map(|c| self.quote(c))
                .collect::<Vec<_>>()
                .join(", ");
            stmts.push(format!(
                "CREATE {}INDEX {} ON {} ({cols})",
                if idx.unique { "UNIQUE " } else { "" },
                self.quote(&idx.name),
                self.qualify(db, &spec.name)
            ));
        }
        stmts
    }

    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String> {
        let q = self.qualify(db, table);
        let mut stmts: Vec<String> = Vec::new();
        for c in &desired.columns {
            let orig = original
                .columns
                .iter()
                .find(|o| Some(&o.name) == c.original_name.as_ref().or(Some(&c.name)));
            if c.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP COLUMN {}",
                        self.quote(&c.name)
                    ));
                }
                continue;
            }
            match orig {
                None => {
                    let mut d = format!(
                        "ALTER TABLE {q} ADD COLUMN {} {}",
                        self.quote(&c.name),
                        c.type_name
                    );
                    if !c.nullable {
                        d.push_str(" NOT NULL");
                    }
                    if let Some(clause) = c
                        .default
                        .as_deref()
                        .and_then(|def| default_clause(def, &c.type_name, true))
                    {
                        d.push(' ');
                        d.push_str(&clause);
                    }
                    stmts.push(d);
                }
                Some(o) => {
                    if o.name != c.name {
                        stmts.push(format!(
                            "ALTER TABLE {q} RENAME COLUMN {} TO {}",
                            self.quote(&o.name),
                            self.quote(&c.name)
                        ));
                    }
                    if o.type_name != c.type_name || o.nullable != c.nullable {
                        stmts.push(format!(
                            "-- SQLite 不支持修改列类型/约束，需重建表：{} -> {}",
                            o.name, c.type_name
                        ));
                    }
                }
            }
        }
        for idx in &desired.indexes {
            let orig = original.indexes.iter().find(|o| o.name == idx.name);
            if idx.dropped && orig.is_some() {
                stmts.push(format!("DROP INDEX {}", self.quote(&idx.name)));
            } else if orig.is_none() && !idx.dropped {
                let cols = idx
                    .columns
                    .iter()
                    .map(|c| self.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ");
                stmts.push(format!(
                    "CREATE {}INDEX {} ON {q} ({cols})",
                    if idx.unique { "UNIQUE " } else { "" },
                    self.quote(&idx.name)
                ));
            }
        }
        stmts
    }
}

// ---------------------------------------------------------------- MongoDB

pub struct MongoDialect;

pub static MONGO_DIALECT: MongoDialect = MongoDialect;

impl Dialect for MongoDialect {
    fn kind(&self) -> DbKind {
        DbKind::Mongo
    }

    fn quote(&self, ident: &str) -> String {
        format!("`{}`", ident.replace('`', "``"))
    }

    fn qualify(&self, _db: &str, table: &str) -> String {
        self.quote(table)
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "null".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("'{preview}'")
                } else {
                    format!("'{}'", String::from_utf8_lossy(raw).replace('\'', "''"))
                }
            }
        }
    }

    fn limit_offset(&self, sql: &str, _limit: u64, _offset: u64) -> String {
        sql.to_string()
    }

    fn split_statements(&self, script: &str) -> Vec<String> {
        let t = script.trim();
        if t.is_empty() {
            Vec::new()
        } else {
            vec![t.to_string()]
        }
    }

    fn create_table(&self, _db: &str, _spec: &TableSpec) -> Vec<String> {
        Vec::new()
    }

    fn alter_table(
        &self,
        _db: &str,
        _table: &str,
        _desired: &TableSpec,
        _original: &TableSpec,
    ) -> Vec<String> {
        Vec::new()
    }

    fn drop_table(&self, db: &str, table: &str) -> String {
        format!("DROP COLLECTION {}", self.qualify(db, table))
    }

    fn truncate_table(&self, db: &str, table: &str) -> String {
        format!("DELETE MANY {}", self.qualify(db, table))
    }

    fn rename_table(&self, db: &str, from: &str, to: &str) -> String {
        format!(
            "RENAME COLLECTION {} {}",
            self.qualify(db, from),
            self.qualify(db, to)
        )
    }
}

// ---------------------------------------------------------------- Redis

pub struct RedisDialect;

pub static REDIS_DIALECT: RedisDialect = RedisDialect;

impl Dialect for RedisDialect {
    fn kind(&self) -> DbKind {
        DbKind::Redis
    }

    fn quote(&self, ident: &str) -> String {
        format!("`{}`", ident.replace('`', "``"))
    }

    fn qualify(&self, _db: &str, table: &str) -> String {
        self.quote(table)
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "''".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("'{preview}'")
                } else {
                    format!("'{}'", String::from_utf8_lossy(raw).replace('\'', "''"))
                }
            }
        }
    }

    fn limit_offset(&self, sql: &str, _limit: u64, _offset: u64) -> String {
        sql.to_string()
    }

    fn split_statements(&self, script: &str) -> Vec<String> {
        split_redis_commands(script)
    }

    fn create_table(&self, _db: &str, _spec: &TableSpec) -> Vec<String> {
        Vec::new()
    }

    fn alter_table(
        &self,
        _db: &str,
        _table: &str,
        _desired: &TableSpec,
        _original: &TableSpec,
    ) -> Vec<String> {
        Vec::new()
    }

    fn drop_table(&self, db: &str, table: &str) -> String {
        format!("DEL {}", self.qualify(db, table))
    }

    fn truncate_table(&self, db: &str, table: &str) -> String {
        format!("DEL {}", self.qualify(db, table))
    }

    fn rename_table(&self, db: &str, from: &str, to: &str) -> String {
        format!("RENAME {} {}", self.qualify(db, from), self.qualify(db, to))
    }
}

/// 把 Redis 脚本切成一条条命令：换行 / 分号分隔，引号内的分隔符不切。
fn split_redis_commands(script: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escape = false;
    for ch in script.chars() {
        if escape {
            cur.push(ch);
            escape = false;
            continue;
        }
        if ch == '\\' && quote.is_some() {
            cur.push(ch);
            escape = true;
            continue;
        }
        if let Some(q) = quote {
            cur.push(ch);
            if ch == q {
                quote = None;
            }
            continue;
        }
        match ch {
            '\'' | '"' => {
                quote = Some(ch);
                cur.push(ch);
            }
            ';' | '\n' | '\r' => {
                let t = cur.trim();
                if !t.is_empty() && !t.starts_with('#') {
                    out.push(t.to_string());
                }
                cur.clear();
            }
            _ => cur.push(ch),
        }
    }
    let t = cur.trim();
    if !t.is_empty() && !t.starts_with('#') {
        out.push(t.to_string());
    }
    out
}

/// PostgreSQL 9.x 没有 IDENTITY，用 SERIAL 系列代替。
fn pg_serial_type(type_name: &str) -> &'static str {
    let t = type_name.trim().to_ascii_lowercase();
    if t.contains("bigint") || t.contains("int8") {
        "BIGSERIAL"
    } else if t.contains("smallint") || t.contains("int2") {
        "SMALLSERIAL"
    } else {
        "SERIAL"
    }
}

// ---------------------------------------------------------------- Oracle

pub struct OracleDialect;

pub static ORACLE_DIALECT: OracleDialect = OracleDialect;

impl Dialect for OracleDialect {
    fn kind(&self) -> DbKind {
        DbKind::Oracle
    }

    fn quote(&self, ident: &str) -> String {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }

    fn qualify(&self, db: &str, table: &str) -> String {
        if db.is_empty() {
            self.quote(table)
        } else {
            format!("{}.{}", self.quote(db), self.quote(table))
        }
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "NULL".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("hextoraw('{preview}')")
                } else {
                    format!("hextoraw('{}')", hex(raw))
                }
            }
        }
    }

    fn limit_offset(&self, sql: &str, limit: u64, offset: u64) -> String {
        if offset > 0 {
            format!("{sql} OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY")
        } else {
            format!("{sql} FETCH FIRST {limit} ROWS ONLY")
        }
    }

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String> {
        let mut defs: Vec<String> = Vec::new();
        for c in spec.columns.iter().filter(|c| !c.dropped) {
            let mut d = if c.auto_increment {
                format!(
                    "{} NUMBER GENERATED BY DEFAULT AS IDENTITY",
                    self.quote(&c.name)
                )
            } else {
                format!("{} {}", self.quote(&c.name), c.type_name)
            };
            if !c.nullable {
                d.push_str(" NOT NULL");
            }
            if let Some(clause) = c
                .default
                .as_deref()
                .and_then(|def| default_clause(def, &c.type_name, false))
            {
                d.push(' ');
                d.push_str(&clause);
            }
            defs.push(d);
        }
        let pk: Vec<String> = spec
            .columns
            .iter()
            .filter(|c| c.primary && !c.dropped)
            .map(|c| self.quote(&c.name))
            .collect();
        if !pk.is_empty() {
            defs.push(format!(
                "CONSTRAINT {} PRIMARY KEY ({})",
                self.quote(&format!("{}_pk", spec.name)),
                pk.join(", ")
            ));
        }
        // 外键
        for fk in spec.foreign_keys.iter().filter(|f| !f.dropped) {
            let mut d = format!(
                "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.qualify(db, &fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            defs.push(d);
        }
        let mut stmts = vec![format!(
            "CREATE TABLE {} (\n  {}\n)",
            self.qualify(db, &spec.name),
            defs.join(",\n  ")
        )];
        for idx in spec.indexes.iter().filter(|i| !i.dropped && !i.primary) {
            let cols = idx
                .columns
                .iter()
                .map(|c| self.quote(c))
                .collect::<Vec<_>>()
                .join(", ");
            stmts.push(format!(
                "CREATE {}INDEX {} ON {} ({cols})",
                if idx.unique { "UNIQUE " } else { "" },
                self.quote(&idx.name),
                self.qualify(db, &spec.name)
            ));
        }
        if let Some(cm) = spec.comment.as_ref().filter(|s| !s.is_empty()) {
            stmts.push(format!(
                "COMMENT ON TABLE {} IS '{}'",
                self.qualify(db, &spec.name),
                escape_single(cm, false)
            ));
        }
        stmts
    }

    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String> {
        let q = self.qualify(db, table);
        let mut stmts: Vec<String> = Vec::new();
        for c in &desired.columns {
            let orig = original
                .columns
                .iter()
                .find(|o| Some(&o.name) == c.original_name.as_ref().or(Some(&c.name)));
            if c.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP COLUMN {}",
                        self.quote(&c.name)
                    ));
                }
                continue;
            }
            match orig {
                None => {
                    let mut d = format!(
                        "ALTER TABLE {q} ADD ({} {}",
                        self.quote(&c.name),
                        c.type_name
                    );
                    if !c.nullable {
                        d.push_str(" NOT NULL");
                    }
                    if let Some(clause) = c
                        .default
                        .as_deref()
                        .and_then(|def| default_clause(def, &c.type_name, false))
                    {
                        d.push(' ');
                        d.push_str(&clause);
                    }
                    d.push(')');
                    stmts.push(d);
                }
                Some(o) => {
                    if o.name != c.name {
                        stmts.push(format!(
                            "ALTER TABLE {q} RENAME COLUMN {} TO {}",
                            self.quote(&o.name),
                            self.quote(&c.name)
                        ));
                    }
                    if o.type_name != c.type_name {
                        stmts.push(format!(
                            "ALTER TABLE {q} MODIFY ({} {})",
                            self.quote(&c.name),
                            c.type_name
                        ));
                    }
                    if o.nullable != c.nullable {
                        stmts.push(format!(
                            "ALTER TABLE {q} MODIFY ({} {})",
                            self.quote(&c.name),
                            if c.nullable { "NULL" } else { "NOT NULL" }
                        ));
                    }
                    if o.default != c.default {
                        match c.default.as_ref().filter(|d| !d.trim().is_empty()) {
                            Some(def) => stmts.push(format!(
                                "ALTER TABLE {q} MODIFY ({} DEFAULT {def})",
                                self.quote(&c.name)
                            )),
                            None => stmts.push(format!(
                                "ALTER TABLE {q} MODIFY ({} DEFAULT NULL)",
                                self.quote(&c.name)
                            )),
                        }
                    }
                }
            }
        }
        for idx in &desired.indexes {
            let orig = original.indexes.iter().find(|o| o.name == idx.name);
            if idx.dropped {
                if orig.is_some() {
                    if orig.map(|o| o.primary).unwrap_or(false) {
                        stmts.push(format!(
                            "ALTER TABLE {q} DROP CONSTRAINT {}",
                            self.quote(&format!("{table}_pk"))
                        ));
                    } else {
                        stmts.push(format!("DROP INDEX {}", self.quote(&idx.name)));
                    }
                }
                continue;
            }
            if orig.is_none() {
                let cols = idx
                    .columns
                    .iter()
                    .map(|c| self.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ");
                if idx.primary {
                    stmts.push(format!(
                        "ALTER TABLE {q} ADD CONSTRAINT {} PRIMARY KEY ({cols})",
                        self.quote(&format!("{table}_pk"))
                    ));
                } else {
                    stmts.push(format!(
                        "CREATE {}INDEX {} ON {q} ({cols})",
                        if idx.unique { "UNIQUE " } else { "" },
                        self.quote(&idx.name)
                    ));
                }
            }
        }
        if let Some(cm) = desired.comment.as_ref().filter(|s| !s.is_empty()) {
            stmts.push(format!(
                "COMMENT ON TABLE {q} IS '{}'",
                escape_single(cm, false)
            ));
        }
        stmts
    }

    fn drop_table(&self, db: &str, table: &str) -> String {
        format!("DROP TABLE {} CASCADE CONSTRAINTS", self.qualify(db, table))
    }

    fn rename_table(&self, db: &str, from: &str, to: &str) -> String {
        format!(
            "ALTER TABLE {} RENAME TO {}",
            self.qualify(db, from),
            self.quote(to)
        )
    }
}

// ---------------------------------------------------------------- Snowflake

pub struct SnowflakeDialect;

pub static SNOWFLAKE_DIALECT: SnowflakeDialect = SnowflakeDialect;

impl Dialect for SnowflakeDialect {
    fn kind(&self) -> DbKind {
        DbKind::Snowflake
    }

    fn quote(&self, ident: &str) -> String {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }

    fn qualify(&self, db: &str, table: &str) -> String {
        let table = table
            .split('.')
            .map(|p| self.quote(p.trim()))
            .collect::<Vec<_>>()
            .join(".");
        if db.is_empty() {
            table
        } else {
            format!("{}.{}", self.quote(db), table)
        }
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "NULL".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("TO_BINARY('{preview}', 'BASE64')")
                } else {
                    format!("TO_BINARY('{}', 'HEX')", hex(raw))
                }
            }
        }
    }

    fn limit_offset(&self, sql: &str, limit: u64, offset: u64) -> String {
        if offset > 0 {
            format!("{sql} LIMIT {limit} OFFSET {offset}")
        } else {
            format!("{sql} LIMIT {limit}")
        }
    }

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String> {
        let mut defs: Vec<String> = Vec::new();
        for c in spec.columns.iter().filter(|c| !c.dropped) {
            let mut d = format!("{} {}", self.quote(&c.name), c.type_name);
            if c.auto_increment {
                d.push_str(" AUTOINCREMENT");
            }
            if !c.nullable {
                d.push_str(" NOT NULL");
            }
            if let Some(clause) = c
                .default
                .as_deref()
                .and_then(|def| default_clause(def, &c.type_name, false))
            {
                d.push(' ');
                d.push_str(&clause);
            }
            defs.push(d);
        }
        let pk: Vec<String> = spec
            .columns
            .iter()
            .filter(|c| c.primary && !c.dropped)
            .map(|c| self.quote(&c.name))
            .collect();
        if !pk.is_empty() {
            defs.push(format!(
                "CONSTRAINT {} PRIMARY KEY ({})",
                self.quote(&format!("{}_pk", spec.name)),
                pk.join(", ")
            ));
        }
        let mut stmts = vec![format!(
            "CREATE TABLE {} (\n  {}\n)",
            self.qualify(db, &spec.name),
            defs.join(",\n  ")
        )];
        if let Some(cm) = spec.comment.as_ref().filter(|s| !s.is_empty()) {
            stmts.push(format!(
                "COMMENT ON TABLE {} IS '{}'",
                self.qualify(db, &spec.name),
                escape_single(cm, false)
            ));
        }
        stmts
    }

    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String> {
        let q = self.qualify(db, table);
        let mut stmts: Vec<String> = Vec::new();
        for c in &desired.columns {
            let orig = original
                .columns
                .iter()
                .find(|o| Some(&o.name) == c.original_name.as_ref().or(Some(&c.name)));
            if c.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP COLUMN {}",
                        self.quote(&c.name)
                    ));
                }
                continue;
            }
            match orig {
                None => {
                    let mut d = format!(
                        "ALTER TABLE {q} ADD COLUMN {} {}",
                        self.quote(&c.name),
                        c.type_name
                    );
                    if !c.nullable {
                        d.push_str(" NOT NULL");
                    }
                    if let Some(clause) = c
                        .default
                        .as_deref()
                        .and_then(|def| default_clause(def, &c.type_name, false))
                    {
                        d.push(' ');
                        d.push_str(&clause);
                    }
                    stmts.push(d);
                }
                Some(o) => {
                    if o.name != c.name {
                        stmts.push(format!(
                            "ALTER TABLE {q} RENAME COLUMN {} TO {}",
                            self.quote(&o.name),
                            self.quote(&c.name)
                        ));
                    }
                    if o.type_name != c.type_name {
                        stmts.push(format!(
                            "ALTER TABLE {q} ALTER COLUMN {} SET DATA TYPE {}",
                            self.quote(&c.name),
                            c.type_name
                        ));
                    }
                    if o.nullable != c.nullable {
                        stmts.push(format!(
                            "ALTER TABLE {q} ALTER COLUMN {} {} NOT NULL",
                            self.quote(&c.name),
                            if c.nullable { "DROP" } else { "SET" }
                        ));
                    }
                    if o.default != c.default {
                        match c.default.as_ref().filter(|d| !d.trim().is_empty()) {
                            Some(def) => stmts.push(format!(
                                "ALTER TABLE {q} ALTER COLUMN {} SET DEFAULT {def}",
                                self.quote(&c.name)
                            )),
                            None => stmts.push(format!(
                                "ALTER TABLE {q} ALTER COLUMN {} DROP DEFAULT",
                                self.quote(&c.name)
                            )),
                        }
                    }
                }
            }
        }
        if let Some(cm) = desired.comment.as_ref().filter(|s| !s.is_empty()) {
            stmts.push(format!(
                "COMMENT ON TABLE {q} IS '{}'",
                escape_single(cm, false)
            ));
        }
        stmts
    }

    fn rename_table(&self, db: &str, from: &str, to: &str) -> String {
        format!(
            "ALTER TABLE {} RENAME TO {}",
            self.qualify(db, from),
            self.qualify(db, to)
        )
    }
}

// ---------------------------------------------------------------- 达梦 DM8

pub struct DmDialect;

pub static DM_DIALECT: DmDialect = DmDialect;

impl Dialect for DmDialect {
    fn kind(&self) -> DbKind {
        DbKind::Dm
    }

    fn quote(&self, ident: &str) -> String {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }

    fn qualify(&self, db: &str, table: &str) -> String {
        if db.is_empty() {
            self.quote(table)
        } else {
            format!("{}.{}", self.quote(db), self.quote(table))
        }
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "NULL".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("hextoraw('{preview}')")
                } else {
                    format!("hextoraw('{}')", hex(raw))
                }
            }
        }
    }

    fn limit_offset(&self, sql: &str, limit: u64, offset: u64) -> String {
        if offset > 0 {
            format!("{sql} LIMIT {limit} OFFSET {offset}")
        } else {
            format!("{sql} LIMIT {limit}")
        }
    }

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String> {
        let mut defs: Vec<String> = Vec::new();
        for c in spec.columns.iter().filter(|c| !c.dropped) {
            let mut d = format!("{} {}", self.quote(&c.name), c.type_name);
            if c.auto_increment {
                d.push_str(" IDENTITY(1,1)");
            }
            if !c.nullable {
                d.push_str(" NOT NULL");
            }
            if let Some(clause) = c
                .default
                .as_deref()
                .and_then(|def| default_clause(def, &c.type_name, false))
            {
                d.push(' ');
                d.push_str(&clause);
            }
            defs.push(d);
        }
        let pk: Vec<String> = spec
            .columns
            .iter()
            .filter(|c| c.primary && !c.dropped)
            .map(|c| self.quote(&c.name))
            .collect();
        if !pk.is_empty() {
            defs.push(format!(
                "CONSTRAINT {} PRIMARY KEY ({})",
                self.quote(&format!("{}_pk", spec.name)),
                pk.join(", ")
            ));
        }
        let mut stmts = vec![format!(
            "CREATE TABLE {} (\n  {}\n)",
            self.qualify(db, &spec.name),
            defs.join(",\n  ")
        )];
        for idx in spec.indexes.iter().filter(|i| !i.dropped && !i.primary) {
            let cols = idx
                .columns
                .iter()
                .map(|c| self.quote(c))
                .collect::<Vec<_>>()
                .join(", ");
            stmts.push(format!(
                "CREATE {}INDEX {} ON {} ({cols})",
                if idx.unique { "UNIQUE " } else { "" },
                self.quote(&idx.name),
                self.qualify(db, &spec.name)
            ));
        }
        if let Some(cm) = spec.comment.as_ref().filter(|s| !s.is_empty()) {
            stmts.push(format!(
                "COMMENT ON TABLE {} IS '{}'",
                self.qualify(db, &spec.name),
                escape_single(cm, false)
            ));
        }
        stmts
    }

    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String> {
        let q = self.qualify(db, table);
        let mut stmts: Vec<String> = Vec::new();
        for c in &desired.columns {
            let orig = original
                .columns
                .iter()
                .find(|o| Some(&o.name) == c.original_name.as_ref().or(Some(&c.name)));
            if c.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP COLUMN {}",
                        self.quote(&c.name)
                    ));
                }
                continue;
            }
            match orig {
                None => {
                    let mut d = format!(
                        "ALTER TABLE {q} ADD ({} {}",
                        self.quote(&c.name),
                        c.type_name
                    );
                    if !c.nullable {
                        d.push_str(" NOT NULL");
                    }
                    if let Some(clause) = c
                        .default
                        .as_deref()
                        .and_then(|def| default_clause(def, &c.type_name, false))
                    {
                        d.push(' ');
                        d.push_str(&clause);
                    }
                    d.push(')');
                    stmts.push(d);
                }
                Some(o) => {
                    if o.name != c.name {
                        stmts.push(format!(
                            "ALTER TABLE {q} RENAME COLUMN {} TO {}",
                            self.quote(&o.name),
                            self.quote(&c.name)
                        ));
                    }
                    if o.type_name != c.type_name {
                        stmts.push(format!(
                            "ALTER TABLE {q} MODIFY ({} {})",
                            self.quote(&c.name),
                            c.type_name
                        ));
                    }
                    if o.nullable != c.nullable {
                        stmts.push(format!(
                            "ALTER TABLE {q} MODIFY ({} {})",
                            self.quote(&c.name),
                            if c.nullable { "NULL" } else { "NOT NULL" }
                        ));
                    }
                    if o.default != c.default {
                        match c.default.as_ref().filter(|d| !d.trim().is_empty()) {
                            Some(def) => stmts.push(format!(
                                "ALTER TABLE {q} MODIFY ({} DEFAULT {def})",
                                self.quote(&c.name)
                            )),
                            None => stmts.push(format!(
                                "ALTER TABLE {q} MODIFY ({} DEFAULT NULL)",
                                self.quote(&c.name)
                            )),
                        }
                    }
                }
            }
        }
        for idx in &desired.indexes {
            let orig = original.indexes.iter().find(|o| o.name == idx.name);
            if idx.dropped {
                if orig.is_some() {
                    if orig.map(|o| o.primary).unwrap_or(false) {
                        stmts.push(format!(
                            "ALTER TABLE {q} DROP CONSTRAINT {}",
                            self.quote(&format!("{table}_pk"))
                        ));
                    } else {
                        stmts.push(format!("DROP INDEX {}", self.quote(&idx.name)));
                    }
                }
                continue;
            }
            if orig.is_none() {
                let cols = idx
                    .columns
                    .iter()
                    .map(|c| self.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ");
                if idx.primary {
                    stmts.push(format!(
                        "ALTER TABLE {q} ADD CONSTRAINT {} PRIMARY KEY ({cols})",
                        self.quote(&format!("{table}_pk"))
                    ));
                } else {
                    stmts.push(format!(
                        "CREATE {}INDEX {} ON {q} ({cols})",
                        if idx.unique { "UNIQUE " } else { "" },
                        self.quote(&idx.name)
                    ));
                }
            }
        }
        if let Some(cm) = desired.comment.as_ref().filter(|s| !s.is_empty()) {
            stmts.push(format!(
                "COMMENT ON TABLE {q} IS '{}'",
                escape_single(cm, false)
            ));
        }
        stmts
    }

    fn drop_table(&self, db: &str, table: &str) -> String {
        format!("DROP TABLE {} CASCADE CONSTRAINTS", self.qualify(db, table))
    }

    fn rename_table(&self, db: &str, from: &str, to: &str) -> String {
        format!(
            "ALTER TABLE {} RENAME TO {}",
            self.qualify(db, from),
            self.qualify(db, to)
        )
    }
}

// ---------------------------------------------------------------- SQL Server

pub struct SqlServerDialect;

pub static SQLSERVER_DIALECT: SqlServerDialect = SqlServerDialect;

impl Dialect for SqlServerDialect {
    fn kind(&self) -> DbKind {
        DbKind::SqlServer
    }

    fn quote(&self, ident: &str) -> String {
        format!("[{}]", ident.replace(']', "]]"))
    }

    fn qualify(&self, db: &str, table: &str) -> String {
        let t = if table.contains('.') {
            table
                .split('.')
                .map(|p| self.quote(p))
                .collect::<Vec<_>>()
                .join(".")
        } else {
            format!("{}.{}", self.quote("dbo"), self.quote(table))
        };
        if db.is_empty() {
            t
        } else {
            format!("{}.{}", self.quote(db), t)
        }
    }

    fn literal(&self, v: &CellValue) -> String {
        match v {
            CellValue::Null => "NULL".into(),
            CellValue::Int(i) => i.to_string(),
            CellValue::UInt(u) => u.to_string(),
            CellValue::Float(f) => num_f64(*f),
            CellValue::Text(s) | CellValue::Date(s) | CellValue::Time(s) => {
                format!("N'{}'", escape_single(s, false))
            }
            CellValue::Bytes { preview, raw, .. } => {
                if raw.is_empty() {
                    format!("0x{preview}")
                } else {
                    format!("0x{}", hex(raw))
                }
            }
        }
    }

    fn limit_offset(&self, sql: &str, limit: u64, offset: u64) -> String {
        if sql.to_ascii_uppercase().contains(" ORDER BY ") {
            format!("{sql} OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY")
        } else {
            format!(
                "{sql} ORDER BY (SELECT NULL) OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY"
            )
        }
    }

    fn distinct_values(&self, db: &str, table: &str, column: &str, limit: u64) -> String {
        format!(
            "SELECT TOP {limit} {col} FROM {t} GROUP BY {col} ORDER BY {col}",
            col = self.quote(column),
            t = self.qualify(db, table),
        )
    }

    fn split_statements(&self, script: &str) -> Vec<String> {
        // SQL Server 的 GO 是客户端批处理分隔符，不是 T-SQL 语句。
        // 先按单独成行的 GO 切批，再在每批里按分号切语句。
        let mut out = Vec::new();
        let mut batch = String::new();
        for line in script.lines() {
            if line.trim().eq_ignore_ascii_case("GO") {
                if !batch.trim().is_empty() {
                    out.extend(sql_split::split(&batch));
                    batch.clear();
                }
            } else {
                batch.push_str(line);
                batch.push('\n');
            }
        }
        if !batch.trim().is_empty() {
            out.extend(sql_split::split(&batch));
        }
        out
    }

    fn truncate_table(&self, db: &str, table: &str) -> String {
        format!("TRUNCATE TABLE {}", self.qualify(db, table))
    }

    fn rename_table(&self, db: &str, from: &str, to: &str) -> String {
        format!(
            "EXEC sp_rename '{}.{}.{}', '{}'",
            db.replace('\'', "''"),
            "dbo",
            from.replace('\'', "''"),
            to.replace('\'', "''")
        )
    }

    fn create_table(&self, db: &str, spec: &TableSpec) -> Vec<String> {
        let mut defs: Vec<String> = Vec::new();
        for c in spec.columns.iter().filter(|c| !c.dropped) {
            let mut d = format!("{} {}", self.quote(&c.name), c.type_name);
            if c.auto_increment {
                d.push_str(" IDENTITY(1,1)");
            }
            if c.primary {
                d.push_str(" PRIMARY KEY");
            }
            if !c.nullable && !c.primary {
                d.push_str(" NOT NULL");
            }
            if let Some(clause) = c
                .default
                .as_deref()
                .and_then(|def| default_clause(def, &c.type_name, false))
            {
                d.push(' ');
                d.push_str(&clause);
            }
            defs.push(d);
        }
        // 外键
        for fk in spec.foreign_keys.iter().filter(|f| !f.dropped) {
            let mut d = format!(
                "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.qualify(db, &fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            defs.push(d);
        }
        let mut stmts = vec![format!(
            "CREATE TABLE {} (\n  {}\n)",
            self.qualify(db, &spec.name),
            defs.join(",\n  ")
        )];
        for idx in spec.indexes.iter().filter(|i| !i.dropped && !i.primary) {
            let cols = idx
                .columns
                .iter()
                .map(|c| self.quote(c))
                .collect::<Vec<_>>()
                .join(", ");
            stmts.push(format!(
                "CREATE {}INDEX {} ON {} ({cols})",
                if idx.unique { "UNIQUE " } else { "" },
                self.quote(&idx.name),
                self.qualify(db, &spec.name)
            ));
        }
        stmts
    }

    fn alter_table(
        &self,
        db: &str,
        table: &str,
        desired: &TableSpec,
        original: &TableSpec,
    ) -> Vec<String> {
        let q = self.qualify(db, table);
        let mut stmts: Vec<String> = Vec::new();
        for c in &desired.columns {
            let orig = original
                .columns
                .iter()
                .find(|o| Some(&o.name) == c.original_name.as_ref().or(Some(&c.name)));
            if c.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP COLUMN {}",
                        self.quote(&c.name)
                    ));
                }
                continue;
            }
            match orig {
                None => {
                    let mut d = format!(
                        "ALTER TABLE {q} ADD {} {}",
                        self.quote(&c.name),
                        c.type_name
                    );
                    if c.auto_increment {
                        d.push_str(" IDENTITY(1,1)");
                    }
                    if !c.nullable {
                        d.push_str(" NOT NULL");
                    }
                    stmts.push(d);
                }
                Some(o) => {
                    if o.name != c.name {
                        stmts.push(format!(
                            "EXEC sp_rename '{}.{}.{}.{}', '{}', 'COLUMN'",
                            db.replace('\'', "''"),
                            "dbo",
                            table.replace('\'', "''"),
                            o.name.replace('\'', "''"),
                            c.name.replace('\'', "''")
                        ));
                    }
                    if o.type_name != c.type_name || o.nullable != c.nullable {
                        let mut d = format!(
                            "ALTER TABLE {q} ALTER COLUMN {} {}",
                            self.quote(&c.name),
                            c.type_name
                        );
                        if !c.nullable {
                            d.push_str(" NOT NULL");
                        } else {
                            d.push_str(" NULL");
                        }
                        stmts.push(d);
                    }
                }
            }
        }
        for idx in &desired.indexes {
            let orig = original.indexes.iter().find(|o| o.name == idx.name);
            if idx.dropped && orig.is_some() {
                stmts.push(format!("DROP INDEX {} ON {q}", self.quote(&idx.name)));
            } else if orig.is_none() && !idx.dropped {
                let cols = idx
                    .columns
                    .iter()
                    .map(|c| self.quote(c))
                    .collect::<Vec<_>>()
                    .join(", ");
                stmts.push(format!(
                    "CREATE {}INDEX {} ON {q} ({cols})",
                    if idx.unique { "UNIQUE " } else { "" },
                    self.quote(&idx.name)
                ));
            }
        }
        // 外键：DROP 和 ADD 分开（SQL Server 同一语句里不能先删后加同名约束）
        for fk in &desired.foreign_keys {
            let orig = original.foreign_keys.iter().find(|o| o.name == fk.name);
            if fk.dropped {
                if orig.is_some() {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP CONSTRAINT {}",
                        self.quote(&fk.name)
                    ));
                }
                continue;
            }
            if let Some(o) = orig {
                if !o.dropped
                    && o.column == fk.column
                    && o.ref_table == fk.ref_table
                    && o.ref_column == fk.ref_column
                    && o.on_delete == fk.on_delete
                    && o.on_update == fk.on_update
                {
                    continue;
                }
                // original 里标记为 dropped 说明库里已经没有，不需要 DROP
                if !o.dropped {
                    stmts.push(format!(
                        "ALTER TABLE {q} DROP CONSTRAINT {}",
                        self.quote(&fk.name)
                    ));
                }
            }
            let mut d = format!(
                "ALTER TABLE {q} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                self.quote(&fk.name),
                self.quote(&fk.column),
                self.qualify(db, &fk.ref_table),
                self.quote(&fk.ref_column)
            );
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON DELETE {od}"));
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                d.push_str(&format!(" ON UPDATE {ou}"));
            }
            stmts.push(d);
        }
        stmts
    }
}

/// 十六进制工具，供驱动层复用
pub fn to_hex(bytes: &[u8]) -> String {
    hex(bytes)
}

#[cfg(test)]
mod default_clause_tests {
    use super::default_clause;

    #[test]
    fn string_default_gets_quoted() {
        // MySQL 的 COLUMN_DEFAULT 对 DEFAULT 'hello' 返回裸值 hello
        assert_eq!(
            default_clause("hello", "varchar(50)", true).as_deref(),
            Some("DEFAULT 'hello'")
        );
    }

    #[test]
    fn string_default_with_quote_is_escaped() {
        assert_eq!(
            default_clause("a'b", "varchar(50)", true).as_deref(),
            Some("DEFAULT 'a''b'")
        );
    }

    #[test]
    fn string_default_with_backslash() {
        // MySQL 需要转义反斜杠
        assert_eq!(
            default_clause("a\\b", "varchar(50)", true).as_deref(),
            Some("DEFAULT 'a\\\\b'")
        );
        // PG / SQLite 不需要
        assert_eq!(
            default_clause("a\\b", "varchar(50)", false).as_deref(),
            Some("DEFAULT 'a\\b'")
        );
    }

    #[test]
    fn empty_string_default_is_kept_for_text_columns() {
        // 这是之前的 bug：DEFAULT '' 被当成「没有默认值」丢掉了
        assert_eq!(
            default_clause("", "varchar(20)", true).as_deref(),
            Some("DEFAULT ''")
        );
    }

    #[test]
    fn empty_default_is_dropped_for_numeric_columns() {
        assert_eq!(default_clause("", "int", true), None);
        assert_eq!(default_clause("", "decimal(10,2)", true), None);
    }

    #[test]
    fn numeric_default_stays_raw() {
        assert_eq!(
            default_clause("42", "int", true).as_deref(),
            Some("DEFAULT 42")
        );
        assert_eq!(
            default_clause("1.50", "decimal(10,2)", true).as_deref(),
            Some("DEFAULT 1.50")
        );
    }

    #[test]
    fn numeric_looking_string_on_text_column_gets_quoted() {
        // varchar 列默认值 "42" 应该是字符串 '42'
        assert_eq!(
            default_clause("42", "varchar(10)", true).as_deref(),
            Some("DEFAULT '42'")
        );
    }

    #[test]
    fn sql_keywords_stay_raw() {
        for (def, ty) in [
            ("CURRENT_TIMESTAMP", "timestamp"),
            ("current_timestamp", "timestamp"),
            ("CURRENT_TIMESTAMP(3)", "timestamp(3)"),
            ("NULL", "varchar(10)"),
            ("TRUE", "tinyint(1)"),
            ("FALSE", "bool"),
            ("NOW()", "datetime"),
        ] {
            let got = default_clause(def, ty, true);
            assert_eq!(
                got.as_deref(),
                Some(format!("DEFAULT {def}").as_str()),
                "{def} on {ty}"
            );
        }
    }

    #[test]
    fn already_quoted_default_stays_raw() {
        assert_eq!(
            default_clause("'hello'", "varchar(50)", true).as_deref(),
            Some("DEFAULT 'hello'")
        );
        assert_eq!(
            default_clause("\"hello\"", "varchar(50)", true).as_deref(),
            Some("DEFAULT \"hello\"")
        );
    }

    #[test]
    fn postgres_cast_expression_stays_raw() {
        // PG 的 column_default 返回 'hello'::character varying
        assert_eq!(
            default_clause("'hello'::character varying", "varchar(50)", false).as_deref(),
            Some("DEFAULT 'hello'::character varying")
        );
        assert_eq!(
            default_clause("42", "integer", false).as_deref(),
            Some("DEFAULT 42")
        );
    }

    #[test]
    fn uuid_function_stays_raw() {
        assert_eq!(
            default_clause("uuid_generate_v4()", "uuid", false).as_deref(),
            Some("DEFAULT uuid_generate_v4()")
        );
        assert_eq!(
            default_clause("gen_random_uuid()", "uuid", false).as_deref(),
            Some("DEFAULT gen_random_uuid()")
        );
    }

    #[test]
    fn whitespace_is_trimmed() {
        assert_eq!(
            default_clause("  hello  ", "varchar(50)", true).as_deref(),
            Some("DEFAULT 'hello'")
        );
    }
}

/// 清空表的方言差异：SQLite 没有 TRUNCATE TABLE，必须用 DELETE FROM。
#[cfg(test)]
mod truncate_tests {
    use super::*;

    #[test]
    fn mysql_uses_truncate() {
        let d = &MYSQL_DIALECT;
        assert_eq!(
            d.truncate_statements("shop", "orders"),
            vec!["TRUNCATE TABLE `shop`.`orders`".to_string()]
        );
    }

    #[test]
    fn postgres_uses_truncate_cascade() {
        let d = &POSTGRES_DIALECT;
        let s = d.truncate_statements("public", "orders");
        assert_eq!(s.len(), 1);
        assert!(s[0].starts_with("TRUNCATE TABLE"));
        assert!(s[0].ends_with("CASCADE"), "s = {}", s[0]);
    }

    #[test]
    fn sqlite_uses_delete_from() {
        let d = SqliteDialect;
        let s = d.truncate_statements("main", "orders");
        assert_eq!(s.len(), 2, "s = {s:?}");
        assert_eq!(s[0], "DELETE FROM \"orders\"");
        assert!(!s[0].to_uppercase().contains("TRUNCATE"));
    }

    #[test]
    fn sqlite_resets_autoincrement() {
        let d = SqliteDialect;
        let s = d.truncate_statements("main", "orders");
        assert_eq!(s[1], "DELETE FROM sqlite_sequence WHERE name = 'orders'");
    }

    #[test]
    fn sqlite_escapes_single_quote_in_table_name() {
        let d = SqliteDialect;
        let s = d.truncate_statements("main", "o'brien");
        // 表名里的单引号必须翻倍，否则 SQL 注入 / 语法错误
        assert!(s[1].contains("'o''brien'"), "s = {}", s[1]);
    }

    #[test]
    fn sqlite_single_statement_matches_first_of_sequence() {
        let d = SqliteDialect;
        assert_eq!(
            d.truncate_table("main", "orders"),
            d.truncate_statements("main", "orders")[0]
        );
    }

    #[test]
    fn default_impl_returns_single_statement() {
        // 任何没覆盖 truncate_statements 的方言都只返回一条
        let d = &MYSQL_DIALECT;
        assert_eq!(d.truncate_statements("a", "b").len(), 1);
    }
}

#[cfg(test)]
mod sqlserver_dialect_tests {
    use super::*;

    #[test]
    fn quotes_and_qualifies() {
        let d = &SQLSERVER_DIALECT;
        assert_eq!(d.quote("a]b"), "[a]]b]");
        assert_eq!(d.qualify("shop", "orders"), "[shop].[dbo].[orders]");
        assert_eq!(d.qualify("shop", "sales.orders"), "[shop].[sales].[orders]");
    }

    #[test]
    fn pagination_uses_offset_fetch() {
        let d = &SQLSERVER_DIALECT;
        assert_eq!(
            d.limit_offset("SELECT * FROM t", 10, 20),
            "SELECT * FROM t ORDER BY (SELECT NULL) OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY"
        );
        assert_eq!(
            d.limit_offset("SELECT * FROM t ORDER BY id", 10, 0),
            "SELECT * FROM t ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY"
        );
    }

    #[test]
    fn go_is_a_batch_separator() {
        let d = &SQLSERVER_DIALECT;
        let stmts = d.split_statements("SELECT 1\nGO\nSELECT 2;\nSELECT 3");
        assert_eq!(stmts.len(), 3);
        assert!(stmts[0].contains("SELECT 1"));
        assert!(stmts[1].contains("SELECT 2"));
        assert!(stmts[2].contains("SELECT 3"));
    }

    #[test]
    fn create_table_identity_and_primary_key() {
        let d = &SQLSERVER_DIALECT;
        let spec = TableSpec {
            name: "users".into(),
            columns: vec![
                ColumnSpec {
                    name: "id".into(),
                    type_name: "int".into(),
                    nullable: false,
                    default: None,
                    auto_increment: true,
                    primary: true,
                    comment: None,
                    original_name: None,
                    dropped: false,
                },
                ColumnSpec {
                    name: "name".into(),
                    type_name: "nvarchar(50)".into(),
                    nullable: false,
                    default: None,
                    auto_increment: false,
                    primary: false,
                    comment: None,
                    original_name: None,
                    dropped: false,
                },
            ],
            indexes: vec![],
            foreign_keys: vec![],
            comment: None,
            engine: None,
            charset: None,
        };
        let sql = d.create_table("shop", &spec).join("\n");
        assert!(sql.contains("[shop].[dbo].[users]"));
        assert!(sql.contains("[id] int IDENTITY(1,1) PRIMARY KEY"));
        assert!(sql.contains("[name] nvarchar(50) NOT NULL"));
    }
}

#[cfg(test)]
mod oracle_dialect_tests {
    use super::*;

    #[test]
    fn oracle_quote_and_qualify() {
        let d = OracleDialect;
        assert_eq!(d.quote("a\"b"), "\"a\"\"b\"");
        assert_eq!(d.qualify("SCOTT", "EMP"), "\"SCOTT\".\"EMP\"");
        assert_eq!(d.qualify("", "EMP"), "\"EMP\"");
    }

    #[test]
    fn oracle_limit_uses_fetch_first() {
        let d = OracleDialect;
        assert_eq!(
            d.limit_offset("SELECT * FROM t", 10, 0),
            "SELECT * FROM t FETCH FIRST 10 ROWS ONLY"
        );
        assert_eq!(
            d.limit_offset("SELECT * FROM t", 10, 20),
            "SELECT * FROM t OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY"
        );
    }

    #[test]
    fn oracle_create_table_identity_and_pk() {
        let d = OracleDialect;
        let spec = TableSpec {
            name: "EMP".into(),
            columns: vec![
                ColumnSpec {
                    name: "ID".into(),
                    type_name: "NUMBER".into(),
                    nullable: false,
                    default: None,
                    auto_increment: true,
                    primary: true,
                    comment: None,
                    original_name: None,
                    dropped: false,
                },
                ColumnSpec {
                    name: "NAME".into(),
                    type_name: "VARCHAR2(50)".into(),
                    nullable: true,
                    default: None,
                    auto_increment: false,
                    primary: false,
                    comment: None,
                    original_name: None,
                    dropped: false,
                },
            ],
            indexes: vec![],
            foreign_keys: vec![],
            comment: None,
            engine: None,
            charset: None,
        };
        let sql = d.create_table("SCOTT", &spec).join("\n");
        assert!(sql.contains("GENERATED BY DEFAULT AS IDENTITY"));
        assert!(sql.contains("CONSTRAINT \"EMP_pk\" PRIMARY KEY (\"ID\")"));
        assert!(sql.contains("\"NAME\" VARCHAR2(50)"));
    }
}

#[cfg(test)]
mod snowflake_dialect_tests {
    use super::*;

    #[test]
    fn snowflake_quote_and_limit() {
        let d = SnowflakeDialect;
        assert_eq!(d.quote("a\"b"), "\"a\"\"b\"");
        assert_eq!(d.qualify("DB", "T"), "\"DB\".\"T\"");
        assert_eq!(d.limit_offset("SELECT 1", 10, 0), "SELECT 1 LIMIT 10");
        assert_eq!(
            d.limit_offset("SELECT 1", 10, 5),
            "SELECT 1 LIMIT 10 OFFSET 5"
        );
    }

    #[test]
    fn snowflake_create_table_autoincrement() {
        let d = SnowflakeDialect;
        let spec = TableSpec {
            name: "T".into(),
            columns: vec![ColumnSpec {
                name: "ID".into(),
                type_name: "NUMBER".into(),
                nullable: false,
                default: None,
                auto_increment: true,
                primary: true,
                comment: None,
                original_name: None,
                dropped: false,
            }],
            indexes: vec![],
            foreign_keys: vec![],
            comment: None,
            engine: None,
            charset: None,
        };
        let sql = d.create_table("DB", &spec).join("\n");
        assert!(sql.contains("AUTOINCREMENT"));
        assert!(sql.contains("PRIMARY KEY (\"ID\")"));
    }
}

#[cfg(test)]
mod dm_dialect_tests {
    use super::*;

    #[test]
    fn dm_quote_and_limit() {
        let d = DmDialect;
        assert_eq!(d.quote("a\"b"), "\"a\"\"b\"");
        assert_eq!(d.qualify("SYSDBA", "T"), "\"SYSDBA\".\"T\"");
        assert_eq!(d.limit_offset("SELECT 1", 10, 0), "SELECT 1 LIMIT 10");
        assert_eq!(
            d.limit_offset("SELECT 1", 10, 5),
            "SELECT 1 LIMIT 10 OFFSET 5"
        );
    }

    #[test]
    fn dm_create_table_identity() {
        let d = DmDialect;
        let spec = TableSpec {
            name: "T".into(),
            columns: vec![ColumnSpec {
                name: "ID".into(),
                type_name: "INT".into(),
                nullable: false,
                default: None,
                auto_increment: true,
                primary: true,
                comment: None,
                original_name: None,
                dropped: false,
            }],
            indexes: vec![],
            foreign_keys: vec![],
            comment: None,
            engine: None,
            charset: None,
        };
        let sql = d.create_table("SYSDBA", &spec).join("\n");
        assert!(sql.contains("IDENTITY(1,1)"));
        assert!(sql.contains("PRIMARY KEY (\"ID\")"));
    }
}

#[cfg(test)]
mod legacy_dialect_tests {
    use super::*;

    fn col(name: &str, type_name: &str, auto_increment: bool) -> ColumnSpec {
        ColumnSpec {
            name: name.into(),
            type_name: type_name.into(),
            nullable: false,
            default: None,
            auto_increment,
            primary: auto_increment,
            comment: None,
            original_name: None,
            dropped: false,
        }
    }

    fn spec(name: &str, columns: Vec<ColumnSpec>) -> TableSpec {
        TableSpec {
            name: name.into(),
            columns,
            indexes: vec![],
            foreign_keys: vec![],
            comment: None,
            engine: None,
            charset: None,
        }
    }

    #[test]
    fn mysql_legacy_rename_uses_change_column() {
        let original = spec("t", vec![col("old", "INT", false)]);
        let mut desired_col = col("new", "INT", false);
        desired_col.original_name = Some("old".into());
        let desired = spec("t", vec![desired_col]);

        let legacy = MYSQL_LEGACY_DIALECT
            .alter_table("db", "t", &desired, &original)
            .join("\n");
        assert!(legacy.contains("CHANGE COLUMN `old` `new` INT"), "{legacy}");
        assert!(!legacy.contains("RENAME COLUMN"), "{legacy}");

        let modern = MYSQL_DIALECT
            .alter_table("db", "t", &desired, &original)
            .join("\n");
        assert!(modern.contains("RENAME COLUMN `old` TO `new`"), "{modern}");
    }

    #[test]
    fn postgres_legacy_autoincrement_uses_serial() {
        let s = spec("t", vec![col("id", "INT", true)]);
        let legacy = POSTGRES_LEGACY_DIALECT
            .create_table("public", &s)
            .join("\n");
        assert!(legacy.contains("\"id\" SERIAL"), "{legacy}");
        assert!(!legacy.contains("IDENTITY"), "{legacy}");

        let modern = POSTGRES_DIALECT.create_table("public", &s).join("\n");
        assert!(
            modern.contains("GENERATED BY DEFAULT AS IDENTITY"),
            "{modern}"
        );
    }

    #[test]
    fn postgres_legacy_bigint_uses_bigserial() {
        let s = spec("t", vec![col("id", "BIGINT", true)]);
        let legacy = POSTGRES_LEGACY_DIALECT
            .create_table("public", &s)
            .join("\n");
        assert!(legacy.contains("\"id\" BIGSERIAL"), "{legacy}");
    }
}

#[cfg(test)]
mod foreign_key_tests {
    use super::*;

    fn col(name: &str, type_name: &str) -> ColumnSpec {
        ColumnSpec {
            name: name.into(),
            type_name: type_name.into(),
            nullable: true,
            default: None,
            auto_increment: false,
            primary: false,
            comment: None,
            original_name: None,
            dropped: false,
        }
    }

    fn fk(name: &str, column: &str, ref_table: &str, ref_column: &str) -> ForeignKeySpec {
        ForeignKeySpec {
            name: name.into(),
            column: column.into(),
            ref_table: ref_table.into(),
            ref_column: ref_column.into(),
            on_delete: None,
            on_update: None,
            dropped: false,
        }
    }

    fn spec_with_fk(name: &str, fks: Vec<ForeignKeySpec>) -> TableSpec {
        TableSpec {
            name: name.into(),
            columns: vec![col("id", "INT"), col("user_id", "INT")],
            indexes: vec![],
            foreign_keys: fks,
            comment: None,
            engine: None,
            charset: None,
        }
    }

    #[test]
    fn mysql_create_table_includes_foreign_key() {
        let s = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let sql = MYSQL_DIALECT.create_table("shop", &s).join("\n");
        assert!(
            sql.contains(
                "CONSTRAINT `fk_user` FOREIGN KEY (`user_id`) REFERENCES `shop`.`users` (`id`)"
            ),
            "{sql}"
        );
    }

    #[test]
    fn mysql_foreign_key_with_actions() {
        let mut f = fk("fk_user", "user_id", "users", "id");
        f.on_delete = Some("CASCADE".into());
        f.on_update = Some("RESTRICT".into());
        let s = spec_with_fk("orders", vec![f]);
        let sql = MYSQL_DIALECT.create_table("shop", &s).join("\n");
        assert!(sql.contains("ON DELETE CASCADE"), "{sql}");
        assert!(sql.contains("ON UPDATE RESTRICT"), "{sql}");
    }

    #[test]
    fn mysql_alter_adds_foreign_key() {
        let original = spec_with_fk("orders", vec![]);
        let desired = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let stmts = MYSQL_DIALECT.alter_table("shop", "orders", &desired, &original);
        let sql = stmts.join("\n");
        assert!(
            sql.contains("ADD CONSTRAINT `fk_user` FOREIGN KEY"),
            "{sql}"
        );
    }

    #[test]
    fn mysql_alter_drops_foreign_key() {
        let original = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let mut f = fk("fk_user", "user_id", "users", "id");
        f.dropped = true;
        let desired = spec_with_fk("orders", vec![f]);
        let stmts = MYSQL_DIALECT.alter_table("shop", "orders", &desired, &original);
        let sql = stmts.join("\n");
        assert!(sql.contains("DROP FOREIGN KEY `fk_user`"), "{sql}");
    }

    #[test]
    fn mysql_alter_changed_fk_splits_drop_and_add() {
        // MySQL 不允许同一 ALTER TABLE 里先删后加同名约束，必须拆成两条
        let original = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let desired = spec_with_fk("orders", vec![fk("fk_user", "user_id", "members", "id")]);
        let stmts = MYSQL_DIALECT.alter_table("shop", "orders", &desired, &original);
        assert_eq!(stmts.len(), 2, "应拆成 DROP 和 ADD 两条：{stmts:?}");
        assert!(stmts[0].contains("DROP FOREIGN KEY"), "{:?}", stmts[0]);
        assert!(stmts[1].contains("ADD CONSTRAINT"), "{:?}", stmts[1]);
    }

    #[test]
    fn mysql_alter_unchanged_fk_produces_nothing() {
        let f = fk("fk_user", "user_id", "users", "id");
        let original = spec_with_fk("orders", vec![f.clone()]);
        let desired = spec_with_fk("orders", vec![f]);
        let stmts = MYSQL_DIALECT.alter_table("shop", "orders", &desired, &original);
        assert!(stmts.is_empty(), "未变更不应生成 SQL：{stmts:?}");
    }

    #[test]
    fn postgres_create_table_adds_fk_via_alter() {
        let s = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let sql = POSTGRES_DIALECT.create_table("public", &s).join("\n");
        assert!(
            sql.contains("ALTER TABLE \"public\".\"orders\" ADD CONSTRAINT \"fk_user\" FOREIGN KEY (\"user_id\") REFERENCES \"public\".\"users\" (\"id\")"),
            "{sql}"
        );
    }

    #[test]
    fn postgres_alter_drops_and_adds_fk() {
        let original = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let desired = spec_with_fk("orders", vec![fk("fk_user", "user_id", "members", "id")]);
        let stmts = POSTGRES_DIALECT.alter_table("public", "orders", &desired, &original);
        let sql = stmts.join("\n");
        assert!(sql.contains("DROP CONSTRAINT \"fk_user\""), "{sql}");
        assert!(sql.contains("ADD CONSTRAINT \"fk_user\""), "{sql}");
    }

    #[test]
    fn sqlite_create_table_includes_fk() {
        let s = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let sql = SQLITE_DIALECT.create_table("main", &s).join("\n");
        assert!(
            sql.contains(
                "CONSTRAINT \"fk_user\" FOREIGN KEY (\"user_id\") REFERENCES \"users\" (\"id\")"
            ),
            "{sql}"
        );
    }

    #[test]
    fn sqlserver_create_table_includes_fk() {
        let s = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let sql = SQLSERVER_DIALECT.create_table("shop", &s).join("\n");
        assert!(sql.contains("CONSTRAINT [fk_user] FOREIGN KEY"), "{sql}");
        assert!(sql.contains("REFERENCES [shop].[dbo].[users]"), "{sql}");
    }

    #[test]
    fn sqlserver_alter_drops_and_adds_fk() {
        let original = spec_with_fk("orders", vec![fk("fk_user", "user_id", "users", "id")]);
        let desired = spec_with_fk("orders", vec![fk("fk_user", "user_id", "members", "id")]);
        let stmts = SQLSERVER_DIALECT.alter_table("shop", "orders", &desired, &original);
        let sql = stmts.join("\n");
        assert!(sql.contains("DROP CONSTRAINT [fk_user]"), "{sql}");
        assert!(sql.contains("ADD CONSTRAINT [fk_user]"), "{sql}");
    }
}
