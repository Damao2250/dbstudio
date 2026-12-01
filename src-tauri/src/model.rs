//! 数据模型器（对齐 Navicat 的 Model）。
//!
//! 支持 5 种模型类型（Navicat 的划分）：
//! - **概念模型**：只画实体和关系，不关心字段类型
//! - **逻辑模型**：实体 + 属性 + 关系，与具体数据库无关
//! - **物理模型（关系型）**：直接对应某张表的结构
//! - **物理模型（维度）**：星型/雪花模型，区分事实表和维度表
//! - **物理模型（数据仓库）**：面向数仓的分层（ODS/DWD/DWS/ADS）
//!
//! 设计取舍：
//! - **模型文档存本地 `ui_state`**（JSON），不写进数据库 —— 模型是设计产物，
//!   不该污染业务库。
//! - **自动布局用分层算法**（Sugiyama 简化版）：按外键依赖拓扑排序分层，
//!   同层内按名字排序，避免连线交叉。比力导向稳定、可复现。
//! - **关系推断**：真实外键之外，按 `<表名>_id` / `<表名单数>_id` 命名约定猜，
//!   标注 `inferred: true` 让用户知道这是猜的。

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::driver::Connection;
use crate::error::Result;

/// 模型类型
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelKind {
    /// 概念模型
    Conceptual,
    /// 逻辑模型
    Logical,
    /// 物理模型（关系型）
    PhysicalRelational,
    /// 物理模型（维度）
    PhysicalDimensional,
    /// 物理模型（数据仓库）
    PhysicalWarehouse,
}

impl ModelKind {
    pub fn label(self) -> &'static str {
        match self {
            ModelKind::Conceptual => "概念模型",
            ModelKind::Logical => "逻辑模型",
            ModelKind::PhysicalRelational => "物理模型（关系型）",
            ModelKind::PhysicalDimensional => "物理模型（维度）",
            ModelKind::PhysicalWarehouse => "物理模型（数据仓库）",
        }
    }
}

/// 模型里的一个字段
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelColumn {
    pub name: String,
    #[serde(default)]
    pub type_name: String,
    #[serde(default)]
    pub primary: bool,
    #[serde(default)]
    pub nullable: bool,
    #[serde(default)]
    pub comment: String,
}

/// 模型里的一张表 / 实体
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelTable {
    pub name: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub columns: Vec<ModelColumn>,
    /// 画布位置
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    /// 维度模型里标记事实表
    #[serde(default)]
    pub is_fact: bool,
    /// 数仓分层（ODS/DWD/DWS/ADS）
    #[serde(default)]
    pub layer: String,
    #[serde(default)]
    pub comment: String,
}

/// 关系（外键连线）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelRelation {
    pub from: String,
    pub from_column: String,
    pub to: String,
    pub to_column: String,
    /// true = 按命名约定推断的，不是真实外键约束
    #[serde(default)]
    pub inferred: bool,
    /// 关系名（可选）
    #[serde(default)]
    pub label: String,
}

/// 模型里的一个视图
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelView {
    pub name: String,
    #[serde(default)]
    pub sql: String,
    #[serde(default)]
    pub comment: String,
}

/// 模型里的一个函数 / 存储过程
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelFunction {
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub comment: String,
}

/// 模型里的一个集合（MongoDB）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelCollection {
    pub name: String,
    #[serde(default)]
    pub fields: Vec<ModelColumn>,
    #[serde(default)]
    pub comment: String,
}

/// 一个模型文档
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelDoc {
    pub id: String,
    pub name: String,
    pub kind: ModelKind,
    /// 来源连接（可选，物理模型才有）
    #[serde(default)]
    pub conn_id: String,
    #[serde(default)]
    pub db: String,
    pub tables: Vec<ModelTable>,
    pub relations: Vec<ModelRelation>,
    /// 视图
    #[serde(default)]
    pub views: Vec<ModelView>,
    /// 函数 / 存储过程
    #[serde(default)]
    pub functions: Vec<ModelFunction>,
    /// 集合（MongoDB）
    #[serde(default)]
    pub collections: Vec<ModelCollection>,
    /// 画布缩放
    #[serde(default = "one")]
    pub zoom: f64,
    pub updated_at: u64,
}

fn one() -> f64 {
    1.0
}

/// 从库结构生成模型（物理模型）
pub async fn build_from_db(
    conn: &dyn Connection,
    db: &str,
    kind: ModelKind,
    conn_id: &str,
) -> Result<ModelDoc> {
    let tables = conn.list_tables(db).await?;
    let fks = conn.list_foreign_keys(db).await.unwrap_or_default();

    let mut out_tables = Vec::new();
    for t in tables.iter().filter(|t| t.kind == "table") {
        let cols = conn.list_columns(db, &t.name).await.unwrap_or_default();
        out_tables.push(ModelTable {
            name: t.name.clone(),
            label: t.name.clone(),
            columns: cols
                .iter()
                .map(|c| ModelColumn {
                    name: c.name.clone(),
                    type_name: c.type_name.clone(),
                    primary: c.key == "PRI",
                    nullable: c.nullable,
                    comment: c.comment.clone().unwrap_or_default(),
                })
                .collect(),
            x: 0.0,
            y: 0.0,
            is_fact: false,
            layer: String::new(),
            comment: String::new(),
        });
    }

    let views: Vec<ModelView> = tables
        .iter()
        .filter(|t| t.kind == "view")
        .map(|t| ModelView {
            name: t.name.clone(),
            sql: String::new(),
            comment: t.comment.clone().unwrap_or_default(),
        })
        .collect();
    let functions: Vec<ModelFunction> = tables
        .iter()
        .filter(|t| t.kind == "function" || t.kind == "procedure")
        .map(|t| ModelFunction {
            name: t.name.clone(),
            kind: t.kind.clone(),
            body: String::new(),
            comment: t.comment.clone().unwrap_or_default(),
        })
        .collect();
    let collections: Vec<ModelCollection> = if conn.kind() == crate::driver::DbKind::Mongo {
        let mut out = Vec::new();
        for t in tables.iter().filter(|t| t.kind == "table") {
            let cols = conn.list_columns(db, &t.name).await.unwrap_or_default();
            out.push(ModelCollection {
                name: t.name.clone(),
                fields: cols
                    .iter()
                    .map(|c| ModelColumn {
                        name: c.name.clone(),
                        type_name: c.type_name.clone(),
                        primary: c.name == "_id",
                        nullable: true,
                        comment: c.comment.clone().unwrap_or_default(),
                    })
                    .collect(),
                comment: t.comment.clone().unwrap_or_default(),
            });
        }
        out
    } else {
        Vec::new()
    };

    let mut relations: Vec<ModelRelation> = fks
        .iter()
        .filter(|f| {
            out_tables.iter().any(|t| t.name == f.table)
                && out_tables.iter().any(|t| t.name == f.ref_table)
        })
        .map(|f| ModelRelation {
            from: f.table.clone(),
            from_column: f.column.clone(),
            to: f.ref_table.clone(),
            to_column: f.ref_column.clone(),
            inferred: false,
            label: f.name.clone(),
        })
        .collect();

    // 补充推断关系（去重：已有真实外键的列不再推断）
    let known: HashSet<(String, String)> = relations
        .iter()
        .map(|r| (r.from.clone(), r.from_column.clone()))
        .collect();
    for r in infer_relations(&out_tables) {
        if !known.contains(&(r.from.clone(), r.from_column.clone())) {
            relations.push(r);
        }
    }

    // 维度模型：自动标记事实表（有最多外键指向别人的）
    if kind == ModelKind::PhysicalDimensional {
        let mut out_degree: HashMap<&str, usize> = HashMap::new();
        for r in &relations {
            *out_degree.entry(r.from.as_str()).or_insert(0) += 1;
        }
        for t in &mut out_tables {
            t.is_fact = out_degree.get(t.name.as_str()).copied().unwrap_or(0) >= 2;
        }
    }

    // 数仓模型：按表名前缀猜分层
    if kind == ModelKind::PhysicalWarehouse {
        for t in &mut out_tables {
            t.layer = guess_layer(&t.name).to_string();
        }
    }

    let mut doc = ModelDoc {
        id: uuid::Uuid::new_v4().to_string(),
        name: format!("{db} 模型"),
        kind,
        conn_id: conn_id.into(),
        db: db.into(),
        tables: out_tables,
        relations,
        views,
        functions,
        collections,
        zoom: 1.0,
        updated_at: now_secs(),
    };
    auto_layout(&mut doc);
    Ok(doc)
}

/// 按命名约定推断外键关系。
///
/// 规则：列名形如 `xxx_id` / `xxxid`，且存在表 `xxx` 或 `xxxs`（复数），
/// 目标表有主键 `id`，则认为是外键。
pub fn infer_relations(tables: &[ModelTable]) -> Vec<ModelRelation> {
    let mut out = Vec::new();
    let by_name: HashMap<&str, &ModelTable> = tables.iter().map(|t| (t.name.as_str(), t)).collect();

    for t in tables {
        for c in &t.columns {
            let lower = c.name.to_lowercase();
            let Some(base) = lower.strip_suffix("_id") else {
                // 也支持 xxxid（无下划线）
                if let Some(b) = lower.strip_suffix("id")
                    && b.len() >= 3
                    && let Some(r) = try_link(t, c, b, &by_name)
                {
                    out.push(r);
                }
                continue;
            };
            if base.is_empty() {
                continue;
            }
            if let Some(r) = try_link(t, c, base, &by_name) {
                out.push(r);
            }
        }
    }
    out
}

fn try_link(
    from: &ModelTable,
    col: &ModelColumn,
    base: &str,
    by_name: &HashMap<&str, &ModelTable>,
) -> Option<ModelRelation> {
    // 候选：base、base+s、base+es、y->ies（category -> categories）
    let mut candidates = vec![base.to_string(), format!("{base}s"), format!("{base}es")];
    if let Some(stem) = base.strip_suffix('y') {
        candidates.push(format!("{stem}ies"));
    }
    // 反向：base 本身是复数（users -> user）
    if let Some(stem) = base.strip_suffix("ies") {
        candidates.push(format!("{stem}y"));
    }
    if let Some(stem) = base.strip_suffix('s') {
        candidates.push(stem.to_string());
    }
    for cand in &candidates {
        if cand == &from.name {
            continue; // 自引用先跳过（避免噪音）
        }
        if let Some(target) = by_name.get(cand.as_str()) {
            // 目标表必须有 id 主键
            let pk = target
                .columns
                .iter()
                .find(|x| x.primary && x.name.eq_ignore_ascii_case("id"))
                .or_else(|| target.columns.iter().find(|x| x.primary));
            if let Some(pk) = pk {
                return Some(ModelRelation {
                    from: from.name.clone(),
                    from_column: col.name.clone(),
                    to: target.name.clone(),
                    to_column: pk.name.clone(),
                    inferred: true,
                    label: String::new(),
                });
            }
        }
    }
    None
}

/// 按表名前缀猜数仓分层
pub fn guess_layer(name: &str) -> &'static str {
    let n = name.to_lowercase();
    if n.starts_with("ods_") || n.starts_with("stg_") || n.starts_with("src_") {
        "ODS"
    } else if n.starts_with("dwd_") || n.starts_with("dw_") || n.starts_with("fact_") {
        "DWD"
    } else if n.starts_with("dws_") || n.starts_with("agg_") || n.starts_with("sum_") {
        "DWS"
    } else if n.starts_with("ads_") || n.starts_with("app_") || n.starts_with("rpt_") {
        "ADS"
    } else if n.starts_with("dim_") {
        "DIM"
    } else {
        ""
    }
}

/// 分层自动布局（Sugiyama 简化版）。
///
/// 1. 按外键依赖做拓扑分层：被引用的表在上层
/// 2. 同层内按名字排序
/// 3. 网格摆放
pub fn auto_layout(doc: &mut ModelDoc) {
    let names: Vec<String> = doc.tables.iter().map(|t| t.name.clone()).collect();
    let idx: HashMap<&str, usize> = names
        .iter()
        .enumerate()
        .map(|(i, n)| (n.as_str(), i))
        .collect();
    let n = names.len();
    if n == 0 {
        return;
    }

    // 邻接：from -> to（from 依赖 to，所以 to 在上层）
    let mut deps: Vec<Vec<usize>> = vec![Vec::new(); n];
    for r in &doc.relations {
        if let (Some(&a), Some(&b)) = (idx.get(r.from.as_str()), idx.get(r.to.as_str()))
            && a != b
        {
            deps[a].push(b);
        }
    }

    // 迭代求层级（最长路径），带环保护
    let mut level = vec![0usize; n];
    for _ in 0..n {
        let mut changed = false;
        for a in 0..n {
            for &b in &deps[a] {
                if level[a] <= level[b] {
                    level[a] = level[b] + 1;
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }

    // 按层分组，层内按名字排序
    let max_level = *level.iter().max().unwrap_or(&0);
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); max_level + 1];
    for i in 0..n {
        buckets[level[i]].push(i);
    }
    for b in &mut buckets {
        b.sort_by(|&x, &y| names[x].cmp(&names[y]));
    }

    const COL_W: f64 = 260.0;
    const ROW_H: f64 = 200.0;
    const MARGIN: f64 = 40.0;

    for (li, bucket) in buckets.iter().enumerate() {
        for (ci, &ti) in bucket.iter().enumerate() {
            doc.tables[ti].x = MARGIN + ci as f64 * COL_W;
            doc.tables[ti].y = MARGIN + li as f64 * ROW_H;
        }
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ---------------------------------------------------------------- 模型比较 / 转换 / 正向工程

#[derive(Debug, Clone, Serialize)]
pub struct ModelDiffColumn {
    pub name: String,
    /// added | removed | changed | same
    pub change: String,
    pub before: Option<ModelColumn>,
    pub after: Option<ModelColumn>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelDiffTable {
    pub name: String,
    /// added | removed | changed | same
    pub change: String,
    pub before: Option<ModelTable>,
    pub after: Option<ModelTable>,
    pub columns: Vec<ModelDiffColumn>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelDiffRelation {
    pub key: String,
    /// added | removed
    pub change: String,
    pub before: Option<ModelRelation>,
    pub after: Option<ModelRelation>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ModelDiffSummary {
    pub tables_added: usize,
    pub tables_removed: usize,
    pub tables_changed: usize,
    pub tables_same: usize,
    pub columns_added: usize,
    pub columns_removed: usize,
    pub columns_changed: usize,
    pub relations_added: usize,
    pub relations_removed: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelDiff {
    pub left: String,
    pub right: String,
    pub tables: Vec<ModelDiffTable>,
    pub relations: Vec<ModelDiffRelation>,
    pub summary: ModelDiffSummary,
}

fn column_eq(a: &ModelColumn, b: &ModelColumn) -> bool {
    a.name == b.name
        && a.type_name == b.type_name
        && a.primary == b.primary
        && a.nullable == b.nullable
        && a.comment == b.comment
}

fn table_eq(a: &ModelTable, b: &ModelTable) -> bool {
    a.name == b.name
        && a.label == b.label
        && a.comment == b.comment
        && a.is_fact == b.is_fact
        && a.layer == b.layer
        && a.columns.len() == b.columns.len()
        && a.columns
            .iter()
            .all(|c| b.columns.iter().any(|d| column_eq(c, d)))
}

fn diff_columns(before: &[ModelColumn], after: &[ModelColumn]) -> Vec<ModelDiffColumn> {
    let mut out = Vec::new();
    for c in before {
        match after.iter().find(|d| d.name == c.name) {
            Some(d) => out.push(ModelDiffColumn {
                name: c.name.clone(),
                change: if column_eq(c, d) { "same" } else { "changed" }.into(),
                before: Some(c.clone()),
                after: Some(d.clone()),
            }),
            None => out.push(ModelDiffColumn {
                name: c.name.clone(),
                change: "removed".into(),
                before: Some(c.clone()),
                after: None,
            }),
        }
    }
    for d in after {
        if !before.iter().any(|c| c.name == d.name) {
            out.push(ModelDiffColumn {
                name: d.name.clone(),
                change: "added".into(),
                before: None,
                after: Some(d.clone()),
            });
        }
    }
    out
}

fn relation_key(r: &ModelRelation) -> String {
    format!("{}.{}->{}.{}", r.from, r.from_column, r.to, r.to_column)
}

/// 比较两个模型（按表名 / 列名 / 关系键匹配，忽略画布坐标）。
pub fn compare(left: &ModelDoc, right: &ModelDoc) -> ModelDiff {
    let mut tables = Vec::new();
    let mut summary = ModelDiffSummary::default();

    for l in &left.tables {
        match right.tables.iter().find(|r| r.name == l.name) {
            Some(r) => {
                let columns = diff_columns(&l.columns, &r.columns);
                let changed = !table_eq(l, r) || columns.iter().any(|c| c.change != "same");
                if changed {
                    summary.tables_changed += 1;
                } else {
                    summary.tables_same += 1;
                }
                for c in &columns {
                    match c.change.as_str() {
                        "added" => summary.columns_added += 1,
                        "removed" => summary.columns_removed += 1,
                        "changed" => summary.columns_changed += 1,
                        _ => {}
                    }
                }
                tables.push(ModelDiffTable {
                    name: l.name.clone(),
                    change: if changed { "changed" } else { "same" }.into(),
                    before: Some(l.clone()),
                    after: Some(r.clone()),
                    columns,
                });
            }
            None => {
                summary.tables_removed += 1;
                tables.push(ModelDiffTable {
                    name: l.name.clone(),
                    change: "removed".into(),
                    before: Some(l.clone()),
                    after: None,
                    columns: diff_columns(&l.columns, &[]),
                });
            }
        }
    }
    for r in &right.tables {
        if !left.tables.iter().any(|l| l.name == r.name) {
            summary.tables_added += 1;
            tables.push(ModelDiffTable {
                name: r.name.clone(),
                change: "added".into(),
                before: None,
                after: Some(r.clone()),
                columns: diff_columns(&[], &r.columns),
            });
        }
    }

    let mut relations = Vec::new();
    for l in &left.relations {
        let key = relation_key(l);
        if !right.relations.iter().any(|r| relation_key(r) == key) {
            summary.relations_removed += 1;
            relations.push(ModelDiffRelation {
                key,
                change: "removed".into(),
                before: Some(l.clone()),
                after: None,
            });
        }
    }
    for r in &right.relations {
        let key = relation_key(r);
        if !left.relations.iter().any(|l| relation_key(l) == key) {
            summary.relations_added += 1;
            relations.push(ModelDiffRelation {
                key,
                change: "added".into(),
                before: None,
                after: Some(r.clone()),
            });
        }
    }

    ModelDiff {
        left: left.name.clone(),
        right: right.name.clone(),
        tables,
        relations,
        summary,
    }
}

fn default_type(name: &str, primary: bool) -> String {
    let n = name.to_lowercase();
    if primary || n == "id" || n.ends_with("_id") {
        "bigint".into()
    } else if n.contains("amount")
        || n.contains("price")
        || n.contains("total")
        || n.contains("cost")
        || n.contains("balance")
    {
        "decimal(12,2)".into()
    } else if n.ends_with("_at") || n.contains("date") || n.contains("time") || n.ends_with("_on") {
        "datetime".into()
    } else if n.contains("count") || n.contains("qty") || n.contains("num") || n.ends_with("_no") {
        "int".into()
    } else if n.contains("is_") || n.starts_with("has_") || n.starts_with("enable") {
        "boolean".into()
    } else {
        "varchar(255)".into()
    }
}

/// 模型转换：概念 / 逻辑 / 物理（关系型 / 维度 / 数仓）。
pub fn convert(doc: &ModelDoc, target: ModelKind) -> ModelDoc {
    let mut out = doc.clone();
    out.kind = target;
    out.updated_at = now_secs();

    match target {
        ModelKind::Conceptual => {
            for t in &mut out.tables {
                t.is_fact = false;
                t.layer.clear();
                for c in &mut t.columns {
                    c.type_name.clear();
                }
            }
        }
        ModelKind::Logical => {
            for t in &mut out.tables {
                t.is_fact = false;
                t.layer.clear();
                for c in &mut t.columns {
                    if c.type_name.trim().is_empty() {
                        c.type_name = default_type(&c.name, c.primary);
                    }
                }
            }
        }
        ModelKind::PhysicalRelational => {
            for t in &mut out.tables {
                t.is_fact = false;
                t.layer.clear();
                for c in &mut t.columns {
                    if c.type_name.trim().is_empty() {
                        c.type_name = default_type(&c.name, c.primary);
                    }
                }
            }
        }
        ModelKind::PhysicalDimensional => {
            let mut out_degree: HashMap<&str, usize> = HashMap::new();
            for r in &out.relations {
                *out_degree.entry(r.from.as_str()).or_insert(0) += 1;
            }
            for t in &mut out.tables {
                t.layer.clear();
                t.is_fact = out_degree.get(t.name.as_str()).copied().unwrap_or(0) >= 2;
                for c in &mut t.columns {
                    if c.type_name.trim().is_empty() {
                        c.type_name = default_type(&c.name, c.primary);
                    }
                }
            }
        }
        ModelKind::PhysicalWarehouse => {
            for t in &mut out.tables {
                t.is_fact = false;
                t.layer = guess_layer(&t.name).to_string();
                for c in &mut t.columns {
                    if c.type_name.trim().is_empty() {
                        c.type_name = default_type(&c.name, c.primary);
                    }
                }
            }
        }
    }
    out
}

fn quote_ident(name: &str, dialect: &str) -> String {
    if dialect == "mysql" {
        format!("`{}`", name.replace('`', "``"))
    } else if dialect == "sqlserver" {
        format!("[{}]", name.replace(']', "]]"))
    } else {
        format!("\"{}\"", name.replace('"', "\"\""))
    }
}

/// 正向工程：把模型导出成 CREATE TABLE / ALTER TABLE 脚本。
pub fn to_sql(doc: &ModelDoc, dialect: &str) -> String {
    let dialect = match dialect {
        "mysql" | "postgres" | "sqlite" | "sqlserver" | "mongodb" | "oracle" => dialect,
        _ => "postgres",
    };
    let q = |s: &str| quote_ident(s, dialect);
    let mut out = String::new();
    out.push_str(&format!(
        "-- 由 DB Studio 模型器生成：{}（{}）\n-- 方言：{}\n\n",
        doc.name,
        doc.kind.label(),
        dialect
    ));

    for t in &doc.tables {
        let mut defs: Vec<String> = Vec::new();
        for c in &t.columns {
            let ty = if c.type_name.trim().is_empty() {
                default_type(&c.name, c.primary)
            } else {
                c.type_name.clone()
            };
            let mut line = format!("  {} {}", q(&c.name), ty);
            if !c.nullable || c.primary {
                line.push_str(" NOT NULL");
            }
            if dialect == "mysql" && !c.comment.trim().is_empty() {
                line.push_str(&format!(" COMMENT '{}'", c.comment.replace('\'', "''")));
            }
            defs.push(line);
        }
        let pk: Vec<&ModelColumn> = t.columns.iter().filter(|c| c.primary).collect();
        if !pk.is_empty() {
            defs.push(format!(
                "  PRIMARY KEY ({})",
                pk.iter().map(|c| q(&c.name)).collect::<Vec<_>>().join(", ")
            ));
        }
        if defs.is_empty() {
            defs.push("  -- 没有字段".into());
        }
        out.push_str(&format!(
            "CREATE TABLE {} (\n{}\n);\n\n",
            q(&t.name),
            defs.join(",\n")
        ));
    }

    if dialect == "sqlite" {
        out.push_str("-- SQLite 不支持 ALTER TABLE ADD CONSTRAINT，外键需在建表时声明。\n");
    } else {
        for r in &doc.relations {
            let name = if r.label.trim().is_empty() {
                format!("fk_{}_{}", r.from, r.from_column)
            } else {
                r.label.clone()
            };
            out.push_str(&format!(
                "ALTER TABLE {} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({});\n",
                q(&r.from),
                q(&name),
                q(&r.from_column),
                q(&r.to),
                q(&r.to_column)
            ));
        }
    }
    out
}

/// 模型文档的存储 key
const STORE_KEY: &str = "models";

/// 读取全部模型
pub fn load_all(store: &crate::store::Store) -> Vec<ModelDoc> {
    store
        .get_ui_state(STORE_KEY)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<ModelDoc>>(&s).ok())
        .unwrap_or_default()
}

/// 保存（新增或覆盖）
pub fn save(store: &crate::store::Store, mut doc: ModelDoc) -> Result<ModelDoc> {
    if doc.name.trim().is_empty() {
        return Err(crate::error::AppError::msg("模型名不能为空"));
    }
    doc.updated_at = now_secs();
    let mut all = load_all(store);
    match all.iter_mut().find(|m| m.id == doc.id) {
        Some(slot) => *slot = doc.clone(),
        None => all.push(doc.clone()),
    }
    let json = serde_json::to_string(&all)
        .map_err(|e| crate::error::AppError::msg(format!("序列化失败：{e}")))?;
    store.set_ui_state(STORE_KEY, &json)?;
    Ok(doc)
}

/// 删除
pub fn delete(store: &crate::store::Store, id: &str) -> Result<()> {
    let mut all = load_all(store);
    all.retain(|m| m.id != id);
    let json = serde_json::to_string(&all)
        .map_err(|e| crate::error::AppError::msg(format!("序列化失败：{e}")))?;
    store.set_ui_state(STORE_KEY, &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(name: &str, primary: bool) -> ModelColumn {
        ModelColumn {
            name: name.into(),
            type_name: "int".into(),
            primary,
            nullable: !primary,
            comment: String::new(),
        }
    }

    fn table(name: &str, cols: Vec<ModelColumn>) -> ModelTable {
        ModelTable {
            name: name.into(),
            label: name.into(),
            columns: cols,
            x: 0.0,
            y: 0.0,
            is_fact: false,
            layer: String::new(),
            comment: String::new(),
        }
    }

    fn doc(tables: Vec<ModelTable>, relations: Vec<ModelRelation>) -> ModelDoc {
        ModelDoc {
            id: "m1".into(),
            name: "t".into(),
            kind: ModelKind::PhysicalRelational,
            conn_id: String::new(),
            db: String::new(),
            tables,
            relations,
            views: Vec::new(),
            functions: Vec::new(),
            collections: Vec::new(),
            zoom: 1.0,
            updated_at: 0,
        }
    }

    #[test]
    fn model_kind_labels() {
        assert_eq!(ModelKind::Conceptual.label(), "概念模型");
        assert_eq!(ModelKind::PhysicalWarehouse.label(), "物理模型（数据仓库）");
    }

    #[test]
    fn model_kind_serializes_snake() {
        assert_eq!(
            serde_json::to_string(&ModelKind::PhysicalDimensional).unwrap(),
            "\"physical_dimensional\""
        );
    }

    #[test]
    fn infer_user_id() {
        let tables = vec![
            table("users", vec![col("id", true), col("name", false)]),
            table("orders", vec![col("id", true), col("user_id", false)]),
        ];
        let rs = infer_relations(&tables);
        assert_eq!(rs.len(), 1);
        assert_eq!(rs[0].from, "orders");
        assert_eq!(rs[0].from_column, "user_id");
        assert_eq!(rs[0].to, "users");
        assert_eq!(rs[0].to_column, "id");
        assert!(rs[0].inferred);
    }

    #[test]
    fn infer_plural_table() {
        let tables = vec![
            table("categories", vec![col("id", true)]),
            table("items", vec![col("id", true), col("category_id", false)]),
        ];
        let rs = infer_relations(&tables);
        assert_eq!(rs.len(), 1);
        assert_eq!(rs[0].to, "categories");
    }

    #[test]
    fn infer_no_such_table() {
        let tables = vec![table(
            "orders",
            vec![col("id", true), col("ghost_id", false)],
        )];
        assert!(infer_relations(&tables).is_empty());
    }

    #[test]
    fn infer_skips_self_reference() {
        let tables = vec![table("users", vec![col("id", true), col("user_id", false)])];
        assert!(infer_relations(&tables).is_empty(), "自引用先跳过");
    }

    #[test]
    fn infer_requires_target_pk() {
        let tables = vec![
            table("users", vec![col("name", false)]), // 没主键
            table("orders", vec![col("id", true), col("user_id", false)]),
        ];
        assert!(infer_relations(&tables).is_empty());
    }

    #[test]
    fn infer_without_underscore() {
        let tables = vec![
            table("users", vec![col("id", true)]),
            table("orders", vec![col("id", true), col("userid", false)]),
        ];
        let rs = infer_relations(&tables);
        assert_eq!(rs.len(), 1);
        assert_eq!(rs[0].from_column, "userid");
    }

    #[test]
    fn infer_ignores_short_base() {
        // "id" 去掉 "id" 后为空，"xid" 去掉后是 "x"（太短）
        let tables = vec![
            table("x", vec![col("id", true)]),
            table("orders", vec![col("id", true), col("xid", false)]),
        ];
        assert!(infer_relations(&tables).is_empty());
    }

    #[test]
    fn infer_case_insensitive() {
        let tables = vec![
            table("users", vec![col("id", true)]),
            table("orders", vec![col("id", true), col("User_ID", false)]),
        ];
        let rs = infer_relations(&tables);
        assert_eq!(rs.len(), 1);
    }

    #[test]
    fn guess_layer_all() {
        assert_eq!(guess_layer("ods_orders"), "ODS");
        assert_eq!(guess_layer("stg_orders"), "ODS");
        assert_eq!(guess_layer("dwd_orders"), "DWD");
        assert_eq!(guess_layer("fact_sales"), "DWD");
        assert_eq!(guess_layer("dws_daily"), "DWS");
        assert_eq!(guess_layer("agg_daily"), "DWS");
        assert_eq!(guess_layer("ads_report"), "ADS");
        assert_eq!(guess_layer("dim_user"), "DIM");
        assert_eq!(guess_layer("orders"), "");
    }

    #[test]
    fn layout_puts_dependency_above() {
        let mut d = doc(
            vec![
                table("orders", vec![col("id", true)]),
                table("users", vec![col("id", true)]),
            ],
            vec![ModelRelation {
                from: "orders".into(),
                from_column: "user_id".into(),
                to: "users".into(),
                to_column: "id".into(),
                inferred: false,
                label: String::new(),
            }],
        );
        auto_layout(&mut d);
        let orders = d.tables.iter().find(|t| t.name == "orders").unwrap();
        let users = d.tables.iter().find(|t| t.name == "users").unwrap();
        assert!(orders.y > users.y, "orders 应排在 users 下面");
    }

    #[test]
    fn layout_handles_empty() {
        let mut d = doc(vec![], vec![]);
        auto_layout(&mut d); // 不 panic
        assert!(d.tables.is_empty());
    }

    #[test]
    fn layout_handles_cycle() {
        let mut d = doc(
            vec![
                table("a", vec![col("id", true)]),
                table("b", vec![col("id", true)]),
            ],
            vec![
                ModelRelation {
                    from: "a".into(),
                    from_column: "b_id".into(),
                    to: "b".into(),
                    to_column: "id".into(),
                    inferred: false,
                    label: String::new(),
                },
                ModelRelation {
                    from: "b".into(),
                    from_column: "a_id".into(),
                    to: "a".into(),
                    to_column: "id".into(),
                    inferred: false,
                    label: String::new(),
                },
            ],
        );
        auto_layout(&mut d); // 有环也不能死循环
        assert_eq!(d.tables.len(), 2);
    }

    #[test]
    fn layout_same_level_sorted_by_name() {
        let mut d = doc(
            vec![
                table("zeta", vec![col("id", true)]),
                table("alpha", vec![col("id", true)]),
            ],
            vec![],
        );
        auto_layout(&mut d);
        let alpha = d.tables.iter().find(|t| t.name == "alpha").unwrap();
        let zeta = d.tables.iter().find(|t| t.name == "zeta").unwrap();
        assert!(alpha.x < zeta.x, "alpha 应在 zeta 左边");
    }

    #[test]
    fn layout_ignores_unknown_relation() {
        let mut d = doc(
            vec![table("a", vec![col("id", true)])],
            vec![ModelRelation {
                from: "a".into(),
                from_column: "x".into(),
                to: "ghost".into(),
                to_column: "id".into(),
                inferred: false,
                label: String::new(),
            }],
        );
        auto_layout(&mut d);
        assert_eq!(d.tables[0].x, 40.0);
    }

    #[test]
    fn doc_roundtrip_json() {
        let d = doc(vec![table("a", vec![col("id", true)])], vec![]);
        let s = serde_json::to_string(&d).unwrap();
        let back: ModelDoc = serde_json::from_str(&s).unwrap();
        assert_eq!(back.tables.len(), 1);
        assert_eq!(back.kind, ModelKind::PhysicalRelational);
    }

    #[test]
    fn doc_zoom_defaults_to_one() {
        let json =
            r#"{"id":"x","name":"n","kind":"logical","tables":[],"relations":[],"updated_at":0}"#;
        let d: ModelDoc = serde_json::from_str(json).unwrap();
        assert!((d.zoom - 1.0).abs() < 1e-9);
    }

    #[test]
    fn compare_detects_added_removed_changed() {
        let left = doc(
            vec![
                table("users", vec![col("id", true), col("name", false)]),
                table("orders", vec![col("id", true)]),
            ],
            vec![],
        );
        let mut right = doc(
            vec![
                table("users", vec![col("id", true), col("email", false)]),
                table("products", vec![col("id", true)]),
            ],
            vec![],
        );
        right.name = "right".into();
        let d = compare(&left, &right);
        assert_eq!(d.summary.tables_added, 1);
        assert_eq!(d.summary.tables_removed, 1);
        assert_eq!(d.summary.tables_changed, 1);
        assert_eq!(d.summary.columns_added, 1);
        assert_eq!(d.summary.columns_removed, 1);
        assert!(
            d.tables
                .iter()
                .any(|t| t.name == "products" && t.change == "added")
        );
        assert!(
            d.tables
                .iter()
                .any(|t| t.name == "orders" && t.change == "removed")
        );
    }

    #[test]
    fn compare_relations() {
        let left = doc(
            vec![
                table("a", vec![col("id", true)]),
                table("b", vec![col("id", true)]),
            ],
            vec![ModelRelation {
                from: "a".into(),
                from_column: "b_id".into(),
                to: "b".into(),
                to_column: "id".into(),
                inferred: false,
                label: String::new(),
            }],
        );
        let right = doc(
            vec![
                table("a", vec![col("id", true)]),
                table("b", vec![col("id", true)]),
            ],
            vec![],
        );
        let d = compare(&left, &right);
        assert_eq!(d.summary.relations_removed, 1);
        assert_eq!(d.relations[0].change, "removed");
    }

    #[test]
    fn convert_conceptual_clears_types() {
        let d = doc(vec![table("a", vec![col("id", true)])], vec![]);
        let c = convert(&d, ModelKind::Conceptual);
        assert_eq!(c.kind, ModelKind::Conceptual);
        assert!(c.tables[0].columns[0].type_name.is_empty());
    }

    #[test]
    fn convert_warehouse_sets_layers() {
        let d = doc(
            vec![
                table("ods_order", vec![col("id", true)]),
                table("dim_user", vec![col("id", true)]),
            ],
            vec![],
        );
        let c = convert(&d, ModelKind::PhysicalWarehouse);
        assert_eq!(c.tables[0].layer, "ODS");
        assert_eq!(c.tables[1].layer, "DIM");
    }

    #[test]
    fn to_sql_mysql_quotes_and_pk() {
        let mut id = col("id", true);
        id.type_name.clear();
        let mut amount = col("amount", false);
        amount.type_name.clear();
        let d = doc(vec![table("orders", vec![id, amount])], vec![]);
        let sql = to_sql(&d, "mysql");
        assert!(sql.contains("CREATE TABLE `orders`"));
        assert!(sql.contains("`id` bigint NOT NULL"));
        assert!(sql.contains("`amount` decimal(12,2)"));
        assert!(sql.contains("PRIMARY KEY (`id`)"));
    }

    #[test]
    fn to_sql_oracle_uses_double_quotes() {
        let d = doc(vec![table("orders", vec![col("id", true)])], vec![]);
        let sql = to_sql(&d, "oracle");
        assert!(sql.contains("CREATE TABLE \"orders\""));
        assert!(sql.contains("PRIMARY KEY (\"id\")"));
    }

    #[test]
    fn to_sql_sqlite_skips_alter_fk() {
        let d = doc(
            vec![
                table("a", vec![col("id", true)]),
                table("b", vec![col("id", true)]),
            ],
            vec![ModelRelation {
                from: "a".into(),
                from_column: "b_id".into(),
                to: "b".into(),
                to_column: "id".into(),
                inferred: false,
                label: String::new(),
            }],
        );
        let sql = to_sql(&d, "sqlite");
        assert!(!sql.contains("ALTER TABLE \""));
        assert!(sql.contains("SQLite 不支持"));
    }
}
