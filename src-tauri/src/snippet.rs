//! 代码段（Snippet）与收藏夹 / 虚拟组。
//!
//! 两者都是**纯本地数据**，不涉及数据库连接，所以直接存在元数据库的
//! `ui_state` 表里（JSON 数组），避免为了两个小功能加两张表 + 迁移逻辑。
//!
//! 取舍：数据量小（几百条以内），整存整取最简单；如果将来要上千条再拆表。

use serde::{Deserialize, Serialize};

use crate::error::{AppError, Result};
use crate::store::Store;

const KEY_SNIPPETS: &str = "snippets";
const KEY_FAVORITES: &str = "favorites";

// ---------------------------------------------------------------- 代码段

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct SnippetInput {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub sql: String,
    /// 分组名，空串表示不分组
    #[serde(default)]
    pub group_name: String,
    /// 触发词（输入后按 Tab 展开），可空
    #[serde(default)]
    pub shortcut: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub sql: String,
    pub group_name: String,
    pub shortcut: String,
    pub created_at: i64,
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let n = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("sn-{n:x}")
}

fn load<T: for<'de> Deserialize<'de>>(store: &Store, key: &str) -> Result<Vec<T>> {
    match store.get_ui_state(key)? {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str(&raw)
            .map_err(|e| AppError::BadInput(format!("{key} 数据损坏：{e}"))),
        _ => Ok(Vec::new()),
    }
}

fn save<T: Serialize>(store: &Store, key: &str, items: &[T]) -> Result<()> {
    let raw = serde_json::to_string(items)
        .map_err(|e| AppError::BadInput(format!("{key} 序列化失败：{e}")))?;
    store.set_ui_state(key, &raw)
}

pub fn list_snippets(store: &Store) -> Result<Vec<Snippet>> {
    let mut v: Vec<Snippet> = load(store, KEY_SNIPPETS)?;
    v.sort_by(|a, b| a.group_name.cmp(&b.group_name).then(a.name.cmp(&b.name)));
    Ok(v)
}

pub fn save_snippet(store: &Store, input: SnippetInput) -> Result<Snippet> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadInput("代码段名称不能为空".into()));
    }
    if input.sql.trim().is_empty() {
        return Err(AppError::BadInput("代码段内容不能为空".into()));
    }
    let mut all: Vec<Snippet> = load(store, KEY_SNIPPETS)?;
    let id = if input.id.trim().is_empty() {
        new_id()
    } else {
        input.id.trim().to_string()
    };
    let item = Snippet {
        id: id.clone(),
        name,
        sql: input.sql,
        group_name: input.group_name.trim().to_string(),
        shortcut: input.shortcut.trim().to_string(),
        created_at: now_secs(),
    };
    match all.iter_mut().find(|x| x.id == id) {
        Some(slot) => {
            // 保留原创建时间
            let created = slot.created_at;
            *slot = Snippet {
                created_at: created,
                ..item.clone()
            };
        }
        None => all.push(item.clone()),
    }
    save(store, KEY_SNIPPETS, &all)?;
    Ok(all.into_iter().find(|x| x.id == id).unwrap_or(item))
}

pub fn delete_snippet(store: &Store, id: &str) -> Result<()> {
    let mut all: Vec<Snippet> = load(store, KEY_SNIPPETS)?;
    all.retain(|x| x.id != id);
    save(store, KEY_SNIPPETS, &all)
}

// ---------------------------------------------------------------- 收藏夹

/// 收藏项：可以指向表、查询、代码段、或任意对象
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct FavoriteInput {
    #[serde(default)]
    pub id: String,
    /// 虚拟组名（空串 = 未分组）
    #[serde(default)]
    pub group_name: String,
    /// 显示名
    pub name: String,
    /// 类型：table | view | query | snippet | database | function | procedure | trigger | event
    pub kind: String,
    /// 连接 id
    #[serde(default)]
    pub conn_id: String,
    #[serde(default)]
    pub db: String,
    #[serde(default)]
    pub table: String,
    /// 查询标签用：直接存 SQL
    #[serde(default)]
    pub sql: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Favorite {
    pub id: String,
    pub group_name: String,
    pub name: String,
    pub kind: String,
    pub conn_id: String,
    pub db: String,
    pub table: String,
    pub sql: String,
    pub created_at: i64,
}

pub fn list_favorites(store: &Store) -> Result<Vec<Favorite>> {
    let mut v: Vec<Favorite> = load(store, KEY_FAVORITES)?;
    v.sort_by(|a, b| a.group_name.cmp(&b.group_name).then(a.name.cmp(&b.name)));
    Ok(v)
}

pub fn save_favorite(store: &Store, input: FavoriteInput) -> Result<Favorite> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadInput("收藏名称不能为空".into()));
    }
    let mut all: Vec<Favorite> = load(store, KEY_FAVORITES)?;
    let id = if input.id.trim().is_empty() {
        new_id()
    } else {
        input.id.trim().to_string()
    };
    let item = Favorite {
        id: id.clone(),
        group_name: input.group_name.trim().to_string(),
        name,
        kind: input.kind,
        conn_id: input.conn_id,
        db: input.db,
        table: input.table,
        sql: input.sql,
        created_at: now_secs(),
    };
    match all.iter_mut().find(|x| x.id == id) {
        Some(slot) => {
            let created = slot.created_at;
            *slot = Favorite {
                created_at: created,
                ..item.clone()
            };
        }
        None => all.push(item.clone()),
    }
    save(store, KEY_FAVORITES, &all)?;
    Ok(all.into_iter().find(|x| x.id == id).unwrap_or(item))
}

pub fn delete_favorite(store: &Store, id: &str) -> Result<()> {
    let mut all: Vec<Favorite> = load(store, KEY_FAVORITES)?;
    all.retain(|x| x.id != id);
    save(store, KEY_FAVORITES, &all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmp_store(tag: &str) -> (Store, PathBuf) {
        let p = std::env::temp_dir().join(format!("dbstudio_snip_{tag}_{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        (Store::open(&p).expect("open"), p)
    }

    fn snip(name: &str, sql: &str) -> SnippetInput {
        SnippetInput {
            id: String::new(),
            name: name.into(),
            sql: sql.into(),
            group_name: String::new(),
            shortcut: String::new(),
        }
    }

    #[test]
    fn snippet_crud() {
        let (s, p) = tmp_store("crud");
        assert!(list_snippets(&s).unwrap().is_empty());

        let a = save_snippet(
            &s,
            snip("查最近", "SELECT * FROM t ORDER BY id DESC LIMIT 10"),
        )
        .unwrap();
        assert_eq!(a.name, "查最近");
        assert!(!a.id.is_empty());
        assert_eq!(list_snippets(&s).unwrap().len(), 1);

        // 更新
        let mut upd = snip("查最近", "SELECT 1");
        upd.id = a.id.clone();
        let b = save_snippet(&s, upd).unwrap();
        assert_eq!(b.id, a.id);
        assert_eq!(b.created_at, a.created_at, "更新应保留创建时间");
        assert_eq!(list_snippets(&s).unwrap()[0].sql, "SELECT 1");

        delete_snippet(&s, &a.id).unwrap();
        assert!(list_snippets(&s).unwrap().is_empty());
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn snippet_rejects_blank_name() {
        let (s, p) = tmp_store("blank_name");
        let e = save_snippet(&s, snip("   ", "SELECT 1")).unwrap_err();
        assert!(String::from_utf8_lossy(&format!("{e:?}").into_bytes()).contains("名称"));
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn snippet_rejects_blank_sql() {
        let (s, p) = tmp_store("blank_sql");
        let e = save_snippet(&s, snip("x", "  \n ")).unwrap_err();
        assert!(String::from_utf8_lossy(&format!("{e:?}").into_bytes()).contains("内容"));
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn snippet_sorted_by_group_then_name() {
        let (s, p) = tmp_store("sort");
        let mut a = snip("b", "SELECT 1");
        a.group_name = "g2".into();
        let mut b = snip("a", "SELECT 2");
        b.group_name = "g1".into();
        let mut c = snip("c", "SELECT 3");
        c.group_name = "g1".into();
        save_snippet(&s, a).unwrap();
        save_snippet(&s, b).unwrap();
        save_snippet(&s, c).unwrap();
        let names: Vec<_> = list_snippets(&s)
            .unwrap()
            .into_iter()
            .map(|x| x.name)
            .collect();
        assert_eq!(names, vec!["a", "c", "b"]);
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn snippet_delete_missing_is_ok() {
        let (s, p) = tmp_store("del_missing");
        assert!(delete_snippet(&s, "nope").is_ok());
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn snippet_corrupt_json_reports_error() {
        let (s, p) = tmp_store("corrupt");
        s.set_ui_state(KEY_SNIPPETS, "{{{bad").unwrap();
        assert!(list_snippets(&s).is_err());
        let _ = std::fs::remove_file(p);
    }

    fn fav(name: &str, kind: &str) -> FavoriteInput {
        FavoriteInput {
            id: String::new(),
            group_name: String::new(),
            name: name.into(),
            kind: kind.into(),
            conn_id: "c1".into(),
            db: "shop".into(),
            table: "orders".into(),
            sql: String::new(),
        }
    }

    #[test]
    fn favorite_crud() {
        let (s, p) = tmp_store("fav");
        assert!(list_favorites(&s).unwrap().is_empty());
        let a = save_favorite(&s, fav("订单", "table")).unwrap();
        assert_eq!(a.kind, "table");
        assert_eq!(list_favorites(&s).unwrap().len(), 1);

        let mut upd = fav("订单表", "table");
        upd.id = a.id.clone();
        let b = save_favorite(&s, upd).unwrap();
        assert_eq!(b.id, a.id);
        assert_eq!(b.name, "订单表");

        delete_favorite(&s, &a.id).unwrap();
        assert!(list_favorites(&s).unwrap().is_empty());
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn favorite_rejects_blank_name() {
        let (s, p) = tmp_store("fav_blank");
        assert!(save_favorite(&s, fav("  ", "table")).is_err());
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn favorite_grouped_and_sorted() {
        let (s, p) = tmp_store("fav_sort");
        let mut a = fav("z", "table");
        a.group_name = "生产".into();
        let mut b = fav("a", "table");
        b.group_name = "测试".into();
        save_favorite(&s, a).unwrap();
        save_favorite(&s, b).unwrap();
        let groups: Vec<_> = list_favorites(&s)
            .unwrap()
            .into_iter()
            .map(|x| x.group_name)
            .collect();
        // 按 group_name 排序（中文按 UTF-8 字节序）
        assert_eq!(groups.len(), 2);
        assert!(groups[0] <= groups[1]);
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn snippets_and_favorites_are_independent() {
        let (s, p) = tmp_store("indep");
        save_snippet(&s, snip("s1", "SELECT 1")).unwrap();
        save_favorite(&s, fav("f1", "table")).unwrap();
        assert_eq!(list_snippets(&s).unwrap().len(), 1);
        assert_eq!(list_favorites(&s).unwrap().len(), 1);
        delete_snippet(&s, &list_snippets(&s).unwrap()[0].id).unwrap();
        assert_eq!(list_favorites(&s).unwrap().len(), 1, "删代码段不该影响收藏");
        let _ = std::fs::remove_file(p);
    }
}
