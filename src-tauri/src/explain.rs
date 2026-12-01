//! 执行计划解析：把三种数据库的 EXPLAIN 输出统一成「带层级的行列表」。
//!
//! - MySQL：`EXPLAIN FORMAT=JSON` → 递归遍历 query_block / nested_loop / table
//! - PostgreSQL：`EXPLAIN (FORMAT JSON)` → 遍历 Plan.Plans
//! - SQLite：`EXPLAIN QUERY PLAN` → 按 (id, parent) 还原层级
//!
//! 输出统一为扁平列表 + depth，前端按缩进渲染成树，避免三套树结构。

use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::driver::{Connection, DbKind};
use crate::error::{AppError, Result};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanRow {
    pub depth: usize,
    /// 主标签（表名 / 节点类型）
    pub label: String,
    /// 细节（访问方式、索引、成本…）
    pub detail: String,
    pub cost: Option<f64>,
    pub rows: Option<u64>,
    /// 性能告警（如全表扫描）
    pub warn: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExplainResult {
    pub kind: String,
    pub rows: Vec<PlanRow>,
    /// 原始输出，便于排查
    pub raw: String,
    pub warnings: Vec<String>,
    /// 是否实际执行了查询（EXPLAIN ANALYZE）
    pub analyzed: bool,
}

/// 只有 SELECT / WITH 才允许 ANALYZE（避免真的改数据）
fn is_read_only(sql: &str) -> bool {
    let s = sql.trim_start().to_lowercase();
    s.starts_with("select") || s.starts_with("with")
}

pub async fn explain(
    conn: &Arc<dyn Connection>,
    sql: &str,
    analyze: bool,
) -> Result<ExplainResult> {
    let stmt = sql.trim().trim_end_matches(';').trim();
    if stmt.is_empty() {
        return Err(AppError::msg("SQL 为空"));
    }
    let analyze = analyze && is_read_only(stmt);

    match conn.kind() {
        DbKind::Mysql | DbKind::Mariadb => explain_mysql(conn, stmt).await,
        DbKind::Postgres | DbKind::Gauss => explain_postgres(conn, stmt, analyze).await,
        DbKind::SqlServer => explain_sqlserver(conn, stmt).await,
        DbKind::Redis => Err(AppError::msg("Redis 不支持 SQL 执行计划")),
        DbKind::Mongo => Err(AppError::msg("MongoDB 不支持 SQL 执行计划")),
        DbKind::Sqlite => explain_sqlite(conn, stmt).await,
        DbKind::Oracle => explain_oracle(conn, stmt).await,
        DbKind::Snowflake => explain_snowflake(conn, stmt).await,
        DbKind::Dm => explain_dm(conn, stmt).await,
    }
}

// ---------------------------------------------------------------- MySQL

async fn explain_mysql(conn: &Arc<dyn Connection>, sql: &str) -> Result<ExplainResult> {
    let q = format!("EXPLAIN FORMAT=JSON {sql}");
    let (_, rows) = conn.query_rows(&q, 1).await?;
    let raw = rows
        .first()
        .and_then(|r| r.first())
        .and_then(|c| c.as_text())
        .ok_or_else(|| AppError::msg("EXPLAIN 没有返回结果"))?;

    let json: Value = serde_json::from_str(&raw)
        .map_err(|e| AppError::msg(format!("解析 EXPLAIN JSON 失败：{e}")))?;

    let mut out = Vec::new();
    walk_mysql(&json, 0, &mut out);

    let warnings = out
        .iter()
        .filter_map(|r| r.warn.clone())
        .collect::<Vec<_>>();

    Ok(ExplainResult {
        kind: "mysql".into(),
        rows: out,
        raw,
        warnings,
        analyzed: false,
    })
}

fn walk_mysql(v: &Value, depth: usize, out: &mut Vec<PlanRow>) {
    match v {
        Value::Object(map) => {
            // 表节点
            if let Some(tbl) = map.get("table_name").and_then(|x| x.as_str()) {
                let access = map
                    .get("access_type")
                    .and_then(|x| x.as_str())
                    .unwrap_or("");
                let key = map.get("key").and_then(|x| x.as_str());
                let rows = map
                    .get("rows_examined_per_scan")
                    .and_then(|x| x.as_u64())
                    .or_else(|| map.get("rows_produced_per_join").and_then(|x| x.as_u64()));
                let cost = map
                    .get("cost_info")
                    .and_then(|c| c.get("read_cost").or_else(|| c.get("query_cost")))
                    .and_then(|x| x.as_str())
                    .and_then(|s| s.parse::<f64>().ok());

                let mut detail = format!("access: {access}");
                if let Some(k) = key {
                    detail.push_str(&format!(" · key: {k}"));
                }
                if let Some(r) = rows {
                    detail.push_str(&format!(" · rows: {r}"));
                }

                let warn = if access == "ALL" {
                    Some(format!("{tbl}：全表扫描（access_type=ALL）"))
                } else {
                    None
                };

                out.push(PlanRow {
                    depth,
                    label: tbl.to_string(),
                    detail,
                    cost,
                    rows,
                    warn,
                });

                // 子查询挂在表节点下面
                if let Some(sub) = map.get("materialized_from_subquery") {
                    walk_mysql(sub, depth + 1, out);
                }
                return;
            }

            // 容器节点：先记一行说明，再递归
            for (k, child) in map {
                match k.as_str() {
                    "query_block" => {
                        let id = child.get("select_id").and_then(|x| x.as_u64());
                        let cost = child
                            .get("cost_info")
                            .and_then(|c| c.get("query_cost"))
                            .and_then(|x| x.as_str())
                            .and_then(|s| s.parse::<f64>().ok());
                        out.push(PlanRow {
                            depth,
                            label: match id {
                                Some(i) => format!("Query block #{i}"),
                                None => "Query block".into(),
                            },
                            detail: cost.map(|c| format!("query_cost: {c}")).unwrap_or_default(),
                            cost,
                            rows: None,
                            warn: None,
                        });
                        walk_mysql(child, depth + 1, out);
                    }
                    "nested_loop" => walk_mysql(child, depth, out),
                    "table" => walk_mysql(child, depth, out),
                    "ordering_operation" => {
                        let using = child.get("using_filesort").and_then(|x| x.as_bool());
                        out.push(PlanRow {
                            depth,
                            label: "排序".into(),
                            detail: if using == Some(true) {
                                "using filesort".into()
                            } else {
                                "using index".into()
                            },
                            cost: None,
                            rows: None,
                            warn: if using == Some(true) {
                                Some("使用 filesort，建议加索引避免额外排序".into())
                            } else {
                                None
                            },
                        });
                        walk_mysql(child, depth + 1, out);
                    }
                    "grouping_operation" => {
                        let tmp = child.get("using_temporary_table").and_then(|x| x.as_bool());
                        out.push(PlanRow {
                            depth,
                            label: "分组".into(),
                            detail: if tmp == Some(true) {
                                "using temporary table".into()
                            } else {
                                String::new()
                            },
                            cost: None,
                            rows: None,
                            warn: if tmp == Some(true) {
                                Some("使用临时表，可能影响性能".into())
                            } else {
                                None
                            },
                        });
                        walk_mysql(child, depth + 1, out);
                    }
                    "duplicates_removal" => {
                        out.push(PlanRow {
                            depth,
                            label: "去重".into(),
                            detail: String::new(),
                            cost: None,
                            rows: None,
                            warn: None,
                        });
                        walk_mysql(child, depth + 1, out);
                    }
                    "union_result" => {
                        out.push(PlanRow {
                            depth,
                            label: "UNION".into(),
                            detail: String::new(),
                            cost: None,
                            rows: None,
                            warn: None,
                        });
                        walk_mysql(child, depth + 1, out);
                    }
                    "materialized_from_subquery" => walk_mysql(child, depth + 1, out),
                    _ => {}
                }
            }
        }
        Value::Array(arr) => {
            for c in arr {
                walk_mysql(c, depth, out);
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------- PostgreSQL

async fn explain_postgres(
    conn: &Arc<dyn Connection>,
    sql: &str,
    analyze: bool,
) -> Result<ExplainResult> {
    let q = if analyze {
        format!("EXPLAIN (ANALYZE true, FORMAT JSON) {sql}")
    } else {
        format!("EXPLAIN (FORMAT JSON) {sql}")
    };
    let (_, rows) = conn.query_rows(&q, 1).await?;
    let raw = rows
        .first()
        .and_then(|r| r.first())
        .and_then(|c| c.as_text())
        .ok_or_else(|| AppError::msg("EXPLAIN 没有返回结果"))?;

    let json: Value = serde_json::from_str(&raw)
        .map_err(|e| AppError::msg(format!("解析 EXPLAIN JSON 失败：{e}")))?;

    let mut out = Vec::new();
    if let Some(plan) = json.get(0).and_then(|x| x.get("Plan")) {
        walk_pg(plan, 0, &mut out);
    }

    let warnings = out.iter().filter_map(|r| r.warn.clone()).collect();
    Ok(ExplainResult {
        kind: "postgres".into(),
        rows: out,
        raw,
        warnings,
        analyzed: analyze,
    })
}

fn walk_pg(node: &Value, depth: usize, out: &mut Vec<PlanRow>) {
    let node_type = node
        .get("Node Type")
        .and_then(|x| x.as_str())
        .unwrap_or("Node");
    let relation = node.get("Relation Name").and_then(|x| x.as_str());
    let index = node.get("Index Name").and_then(|x| x.as_str());

    let label = match (relation, index) {
        (Some(r), Some(i)) => format!("{node_type} · {r} ({i})"),
        (Some(r), None) => format!("{node_type} · {r}"),
        _ => node_type.to_string(),
    };

    let cost = node.get("Total Cost").and_then(|x| x.as_f64());
    let rows = node.get("Plan Rows").and_then(|x| x.as_u64());
    let actual = node.get("Actual Total Time").and_then(|x| x.as_f64());

    let mut detail = Vec::new();
    if let Some(c) = cost {
        detail.push(format!("cost: {c}"));
    }
    if let Some(r) = rows {
        detail.push(format!("rows: {r}"));
    }
    if let Some(a) = actual {
        detail.push(format!("actual: {a:.3} ms"));
    }
    if let Some(f) = node.get("Filter").and_then(|x| x.as_str()) {
        detail.push(format!("filter: {f}"));
    }

    let warn = if node_type == "Seq Scan" {
        Some(format!(
            "{}：全表扫描（Seq Scan）",
            relation.unwrap_or("表")
        ))
    } else {
        None
    };

    out.push(PlanRow {
        depth,
        label,
        detail: detail.join(" · "),
        cost,
        rows,
        warn,
    });

    if let Some(children) = node.get("Plans").and_then(|x| x.as_array()) {
        for c in children {
            walk_pg(c, depth + 1, out);
        }
    }
}

// ---------------------------------------------------------------- SQLite

async fn explain_dm(conn: &Arc<dyn Connection>, sql: &str) -> Result<ExplainResult> {
    let (_, rows) = conn.query_rows(&format!("EXPLAIN {sql}"), 500).await?;
    let raw = rows
        .iter()
        .filter_map(|r| r.first().and_then(|c| c.as_text()))
        .collect::<Vec<_>>()
        .join("\n");
    let mut out = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let depth = line.len().saturating_sub(line.trim_start().len()) / 2;
        out.push(PlanRow {
            depth,
            label: t.to_string(),
            detail: String::new(),
            cost: None,
            rows: None,
            warn: None,
        });
    }
    Ok(ExplainResult {
        kind: "dm".into(),
        rows: out,
        raw,
        warnings: Vec::new(),
        analyzed: false,
    })
}

async fn explain_snowflake(conn: &Arc<dyn Connection>, sql: &str) -> Result<ExplainResult> {
    let (_, rows) = conn.query_rows(&format!("EXPLAIN {sql}"), 500).await?;
    let raw = rows
        .iter()
        .filter_map(|r| r.first().and_then(|c| c.as_text()))
        .collect::<Vec<_>>()
        .join("\n");
    let mut out = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let depth = line.len().saturating_sub(line.trim_start().len()) / 2;
        out.push(PlanRow {
            depth,
            label: t.to_string(),
            detail: String::new(),
            cost: None,
            rows: None,
            warn: None,
        });
    }
    Ok(ExplainResult {
        kind: "snowflake".into(),
        rows: out,
        raw,
        warnings: Vec::new(),
        analyzed: false,
    })
}

async fn explain_oracle(conn: &Arc<dyn Connection>, sql: &str) -> Result<ExplainResult> {
    conn.query_rows(&format!("EXPLAIN PLAN FOR {sql}"), 0)
        .await?;
    let (_, rows) = conn
        .query_rows(
            "SELECT PLAN_TABLE_OUTPUT FROM TABLE(DBMS_XPLAN.DISPLAY())",
            500,
        )
        .await?;
    let raw = rows
        .iter()
        .filter_map(|r| r.first().and_then(|c| c.as_text()))
        .collect::<Vec<_>>()
        .join(
            "
",
        );
    let mut out = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("---") || t.starts_with("Plan hash") {
            continue;
        }
        let depth = line.len().saturating_sub(line.trim_start().len()) / 2;
        out.push(PlanRow {
            depth,
            label: t.to_string(),
            detail: String::new(),
            cost: None,
            rows: None,
            warn: None,
        });
    }
    Ok(ExplainResult {
        kind: "oracle".into(),
        rows: out,
        raw,
        warnings: Vec::new(),
        analyzed: false,
    })
}

async fn explain_sqlserver(conn: &Arc<dyn Connection>, sql: &str) -> Result<ExplainResult> {
    // SHOWPLAN_ALL 必须是批处理里的唯一语句，所以分三次执行。
    conn.query_rows("SET SHOWPLAN_ALL ON", 0).await?;
    let result = conn.query_rows(sql, 500).await;
    let _ = conn.query_rows("SET SHOWPLAN_ALL OFF", 0).await;
    let (cols, rows) = result?;

    let idx = |name: &str| cols.iter().position(|c| c.name.eq_ignore_ascii_case(name));
    let i_id = idx("NodeId").unwrap_or(0);
    let i_parent = idx("Parent").unwrap_or(1);
    let i_physical = idx("PhysicalOp");
    let i_logical = idx("LogicalOp");
    let i_rows = idx("EstimateRows");
    let i_cost = idx("TotalSubtreeCost");
    let i_arg = idx("Argument");
    let i_text = idx("StmtText");

    let mut nodes: HashMap<i64, (i64, PlanRow)> = HashMap::new();
    let mut order: Vec<i64> = Vec::new();
    for r in &rows {
        let id = r
            .get(i_id)
            .and_then(|c| c.as_text())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let parent = r
            .get(i_parent)
            .and_then(|c| c.as_text())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let physical = i_physical
            .and_then(|i| r.get(i))
            .and_then(|c| c.as_text())
            .unwrap_or_default();
        let logical = i_logical
            .and_then(|i| r.get(i))
            .and_then(|c| c.as_text())
            .unwrap_or_default();
        let label = if physical.is_empty() {
            i_text
                .and_then(|i| r.get(i))
                .and_then(|c| c.as_text())
                .unwrap_or_else(|| "Plan".into())
        } else if logical.is_empty() || logical == physical {
            physical.clone()
        } else {
            format!("{physical} ({logical})")
        };
        let detail = i_arg
            .and_then(|i| r.get(i))
            .and_then(|c| c.as_text())
            .unwrap_or_default();
        let cost = i_cost
            .and_then(|i| r.get(i))
            .and_then(|c| c.as_text())
            .and_then(|s| s.parse::<f64>().ok());
        let est = i_rows
            .and_then(|i| r.get(i))
            .and_then(|c| c.as_text())
            .and_then(|s| s.parse::<f64>().ok())
            .map(|v| v.max(0.0) as u64);
        let upper = label.to_uppercase();
        let warn = if upper.contains("TABLE SCAN")
            || upper.contains("CLUSTERED INDEX SCAN")
            || (upper.contains("INDEX SCAN") && !upper.contains("SEEK"))
        {
            Some(format!("{label}：扫描整表/索引，建议检查过滤条件或索引"))
        } else {
            None
        };
        nodes.insert(
            id,
            (
                parent,
                PlanRow {
                    depth: 0,
                    label,
                    detail,
                    cost,
                    rows: est,
                    warn,
                },
            ),
        );
        order.push(id);
    }

    let depth_of = |id: i64| -> usize {
        let mut d = 0;
        let mut cur = id;
        let mut guard = 0;
        while let Some((p, _)) = nodes.get(&cur) {
            if *p == 0 || *p == cur || guard > 64 {
                break;
            }
            cur = *p;
            d += 1;
            guard += 1;
        }
        d
    };

    let mut out = Vec::new();
    for id in order {
        if let Some((_, row)) = nodes.get(&id) {
            let mut row = row.clone();
            row.depth = depth_of(id);
            out.push(row);
        }
    }
    let warnings = out.iter().filter_map(|r| r.warn.clone()).collect();
    Ok(ExplainResult {
        kind: "sqlserver".into(),
        rows: out,
        raw: rows
            .iter()
            .map(|r| {
                r.iter()
                    .filter_map(|c| c.as_text())
                    .collect::<Vec<_>>()
                    .join(" | ")
            })
            .collect::<Vec<_>>()
            .join(
                "
",
            ),
        warnings,
        analyzed: false,
    })
}

async fn explain_sqlite(conn: &Arc<dyn Connection>, sql: &str) -> Result<ExplainResult> {
    let q = format!("EXPLAIN QUERY PLAN {sql}");
    let (cols, rows) = conn.query_rows(&q, 500).await?;

    // 列顺序：id, parent, notused, detail
    let idx = |name: &str| cols.iter().position(|c| c.name.eq_ignore_ascii_case(name));
    let i_id = idx("id").unwrap_or(0);
    let i_parent = idx("parent").unwrap_or(1);
    let i_detail = idx("detail").unwrap_or(3);

    // 先收集 (id, parent, detail)
    let mut items: Vec<(i64, i64, String)> = Vec::new();
    for r in &rows {
        let id = r
            .get(i_id)
            .and_then(|c| c.as_text())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let parent = r
            .get(i_parent)
            .and_then(|c| c.as_text())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let detail = r
            .get(i_detail)
            .and_then(|c| c.as_text())
            .unwrap_or_default();
        items.push((id, parent, detail));
    }

    // 计算每个节点的深度
    let depth_of = |id: i64| -> usize {
        let mut d = 0;
        let mut cur = id;
        let mut guard = 0;
        while let Some((_, p, _)) = items.iter().find(|(i, _, _)| *i == cur) {
            if *p == 0 || *p == cur || guard > 32 {
                break;
            }
            cur = *p;
            d += 1;
            guard += 1;
        }
        d
    };

    let mut out = Vec::new();
    let mut warnings = Vec::new();
    for (id, _parent, detail) in &items {
        let upper = detail.to_uppercase();
        let warn = if upper.starts_with("SCAN") && !upper.contains("USING") {
            Some(format!("全表扫描：{detail}"))
        } else if upper.contains("TEMP B-TREE") {
            Some("使用临时 B 树排序，建议加索引".to_string())
        } else {
            None
        };
        if let Some(w) = &warn {
            warnings.push(w.clone());
        }
        out.push(PlanRow {
            depth: depth_of(*id),
            label: detail.clone(),
            detail: String::new(),
            cost: None,
            rows: None,
            warn,
        });
    }

    Ok(ExplainResult {
        kind: "sqlite".into(),
        rows: out,
        raw: items
            .iter()
            .map(|(_, _, d)| d.clone())
            .collect::<Vec<_>>()
            .join("\n"),
        warnings,
        analyzed: false,
    })
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_detection() {
        assert!(is_read_only("SELECT 1"));
        assert!(is_read_only("  with x as (select 1) select * from x"));
        assert!(!is_read_only("UPDATE t SET a=1"));
        assert!(!is_read_only("DELETE FROM t"));
    }

    #[test]
    fn mysql_plan_flattens_nested_loop() {
        let json: Value = serde_json::from_str(
            r#"{
              "query_block": {
                "select_id": 1,
                "cost_info": {"query_cost": "12.50"},
                "nested_loop": [
                  {"table": {"table_name": "a", "access_type": "ALL",
                             "rows_examined_per_scan": 100,
                             "cost_info": {"read_cost": "3.00"}}},
                  {"table": {"table_name": "b", "access_type": "ref", "key": "idx_b",
                             "rows_examined_per_scan": 1}}
                ]
              }
            }"#,
        )
        .unwrap();

        let mut out = Vec::new();
        walk_mysql(&json, 0, &mut out);

        assert_eq!(out[0].label, "Query block #1");
        assert_eq!(out[0].depth, 0);
        assert!(out.iter().any(|r| r.label == "a" && r.warn.is_some()));
        assert!(
            out.iter()
                .any(|r| r.label == "b" && r.detail.contains("idx_b"))
        );
        assert!(out.iter().any(|r| r.label == "b" && r.warn.is_none()));
    }

    #[test]
    fn pg_plan_walks_children() {
        let json: Value = serde_json::from_str(
            r#"[{"Plan": {
                 "Node Type": "Hash Join", "Total Cost": 35.5, "Plan Rows": 100,
                 "Plans": [
                   {"Node Type": "Seq Scan", "Relation Name": "t1",
                    "Total Cost": 10.0, "Plan Rows": 50},
                   {"Node Type": "Index Scan", "Relation Name": "t2", "Index Name": "idx_t2",
                    "Total Cost": 5.0, "Plan Rows": 10}
                 ]}}]"#,
        )
        .unwrap();

        let mut out = Vec::new();
        walk_pg(json.get(0).unwrap().get("Plan").unwrap(), 0, &mut out);

        assert_eq!(out.len(), 3);
        assert_eq!(out[0].label, "Hash Join");
        assert_eq!(out[0].depth, 0);
        assert_eq!(out[1].depth, 1);
        assert!(out[1].warn.is_some(), "Seq Scan 应告警");
        assert!(out[2].label.contains("idx_t2"));
        assert!(out[2].warn.is_none());
    }
}
