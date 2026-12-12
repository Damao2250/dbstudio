//! MongoDB 驱动（mongodb crate，异步）。
//!
//! 查询语言：
//! - `{ "find": "users", "filter": { "age": { "$gt": 18 } }, "limit": 50 }` 之类的数据库命令
//! - `db.users.find({ "age": { "$gt": 18 } })`
//! - `db.users.aggregate([{ "$match": { "age": { "$gt": 18 } } }])`
//! - 数据浏览器生成的 `SELECT * FROM users` / `SELECT COUNT(*) FROM users`
//!
//! 文档在网格里按「字段并集」展开；嵌套对象 / 数组以 JSON 文本展示。

use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use futures_util::TryStreamExt;
use mongodb::bson::{Bson, Document, doc};
use mongodb::options::{AggregateOptions, ClientOptions, CountOptions, FindOptions};
use mongodb::{Client, Collection, Database};

use super::dialect::{Dialect, MONGO_DIALECT};
use super::{
    CellValue, ColumnInfo, ColumnMeta, ConnConfig, Connection, DbKind, Driver, ExecSummary,
    ForeignKeyInfo, IndexInfo, PageSink, ProcessRow, TableInfo,
};
use crate::error::{AppError, Result};

pub struct MongoDriver;

/// 单条查询 / 聚合的执行上限。连接超时是另一个值。
const QUERY_TIMEOUT: Duration = Duration::from_secs(300);

fn mongo_uri(cfg: &ConnConfig) -> String {
    let raw_host = if cfg.host.trim().is_empty() {
        "127.0.0.1"
    } else {
        cfg.host.trim()
    };
    // IPv6 字面量在 URI 里必须加方括号。
    let host = if raw_host.contains(':') && !raw_host.starts_with('[') {
        format!("[{raw_host}]")
    } else {
        raw_host.to_string()
    };
    let port = if cfg.port == 0 { 27017 } else { cfg.port };
    let db = cfg
        .database
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .unwrap_or("admin");
    let auth = if !cfg.username.is_empty() {
        format!("{}:{}@", enc(&cfg.username), enc(&cfg.password))
    } else if !cfg.password.is_empty() {
        format!(":{}@", enc(&cfg.password))
    } else {
        String::new()
    };
    let mut uri = format!("mongodb://{auth}{host}:{port}/{db}");
    if cfg.ssl {
        uri.push_str("?tls=true");
        if cfg.ssl_ca.as_deref().is_some_and(|p| !p.trim().is_empty()) {
            uri.push_str(&format!(
                "&tlsCAFile={}",
                enc(cfg.ssl_ca.as_deref().unwrap())
            ));
        } else {
            uri.push_str("&tlsAllowInvalidCertificates=true");
        }
    }
    uri
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

async fn connect_client(cfg: &ConnConfig) -> Result<(Client, String)> {
    crate::init_crypto_provider();
    let uri = mongo_uri(cfg);
    let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
    let mut options = tokio::time::timeout(timeout, ClientOptions::parse(&uri))
        .await
        .map_err(|_| AppError::msg("MongoDB 连接串解析超时"))?
        .map_err(|e| AppError::msg(format!("MongoDB 连接串无效：{e}")))?;
    options.app_name = Some("DB Studio".into());
    options.connect_timeout = Some(timeout);
    options.server_selection_timeout = Some(timeout);
    let client = Client::with_options(options)
        .map_err(|e| AppError::msg(format!("MongoDB 客户端创建失败：{e}")))?;
    let info = tokio::time::timeout(
        timeout,
        client
            .database("admin")
            .run_command(doc! { "buildInfo": 1 }),
    )
    .await
    .map_err(|_| AppError::msg("MongoDB 连接超时"))?
    .map_err(|e| AppError::msg(format!("MongoDB 连接失败：{e}")))?;
    let version = info
        .get_str("version")
        .map(|v| format!("MongoDB {v}"))
        .unwrap_or_else(|_| "MongoDB".into());
    Ok((client, version))
}

#[async_trait]
impl Driver for MongoDriver {
    fn kind(&self) -> DbKind {
        DbKind::Mongo
    }

    async fn test(&self, cfg: &ConnConfig) -> Result<String> {
        let (client, version) = connect_client(cfg).await?;
        let timeout = Duration::from_secs(cfg.connect_timeout_secs.unwrap_or(10).max(1));
        tokio::time::timeout(
            timeout,
            client.database("admin").run_command(doc! { "ping": 1 }),
        )
        .await
        .map_err(|_| AppError::msg("MongoDB ping 超时"))?
        .map_err(|e| AppError::msg(format!("MongoDB ping 失败：{e}")))?;
        Ok(version)
    }

    async fn connect(&self, cfg: &ConnConfig) -> Result<Arc<dyn Connection>> {
        let (client, version) = connect_client(cfg).await?;
        let default_db = cfg
            .database
            .clone()
            .filter(|d| !d.trim().is_empty())
            .unwrap_or_else(|| "admin".into());
        Ok(Arc::new(MongoConnection {
            client,
            version,
            current_db: std::sync::RwLock::new(default_db.clone()),
            default_db,
            query_timeout: QUERY_TIMEOUT,
        }))
    }
}

pub struct MongoConnection {
    client: Client,
    version: String,
    default_db: String,
    /// 当前对象树选中的库；数据浏览器生成的 SELECT 不带库名，靠它定位。
    current_db: std::sync::RwLock<String>,
    query_timeout: Duration,
}

impl MongoConnection {
    fn db(&self, db: &str) -> Database {
        let name = if db.trim().is_empty() {
            self.default_db.as_str()
        } else {
            db
        };
        self.client.database(name)
    }

    fn coll(&self, db: &str, name: &str) -> Collection<Document> {
        self.db(db).collection::<Document>(name)
    }

    fn current_db(&self) -> String {
        self.current_db
            .read()
            .map(|s| s.clone())
            .unwrap_or_else(|_| self.default_db.clone())
    }
}

#[async_trait]
impl Connection for MongoConnection {
    fn kind(&self) -> DbKind {
        DbKind::Mongo
    }

    fn dialect(&self) -> &'static dyn Dialect {
        &MONGO_DIALECT
    }

    fn server_version(&self) -> String {
        self.version.clone()
    }

    async fn execute(
        &self,
        query_id: &str,
        sql: &str,
        // MongoDB 的库由命令自己指定（db.collection），不需要会话上下文
        _database: Option<&str>,
        page_size: usize,
        max_rows: u64,
        sink: &mut dyn PageSink,
    ) -> Result<ExecSummary> {
        let started = Instant::now();
        let mut total = ExecSummary::default();
        let (cols, rows, affected) =
            match tokio::time::timeout(self.query_timeout, self.run_query(query_id, sql, max_rows))
                .await
            {
                Ok(r) => r?,
                Err(_) => {
                    let e = AppError::msg("MongoDB 查询超时（5 分钟）");
                    sink.failed(&e.to_string());
                    return Err(e);
                }
            };
        sink.started(query_id, 0, sql, &cols);
        let mut buf = Vec::with_capacity(page_size.max(1));
        let mut n = 0u64;
        let mut truncated = false;
        for row in rows {
            if n >= max_rows {
                truncated = true;
                break;
            }
            buf.push(row);
            n += 1;
            if buf.len() >= page_size.max(1) {
                sink.page(0, std::mem::take(&mut buf));
            }
        }
        if !buf.is_empty() {
            sink.page(0, buf);
        }
        let summary = ExecSummary {
            rows: n,
            affected,
            last_insert_id: 0,
            elapsed_ms: started.elapsed().as_millis() as u64,
            truncated,
        };
        total.rows = n;
        total.affected = affected;
        total.truncated = truncated;
        total.elapsed_ms = summary.elapsed_ms;
        sink.finished(0, &summary);
        Ok(total)
    }

    async fn query_rows(
        &self,
        sql: &str,
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>)> {
        let (cols, rows, _) =
            tokio::time::timeout(self.query_timeout, self.run_query("", sql, max_rows))
                .await
                .map_err(|_| AppError::msg("MongoDB 查询超时（5 分钟）"))??;
        Ok((cols, rows))
    }

    async fn exec(&self, sql: &str) -> Result<u64> {
        let (_, _, affected) = tokio::time::timeout(self.query_timeout, self.run_query("", sql, 1))
            .await
            .map_err(|_| AppError::msg("MongoDB 查询超时（5 分钟）"))??;
        Ok(affected)
    }

    async fn cancel(&self, query_id: &str) -> Result<()> {
        if query_id.trim().is_empty() {
            return Ok(());
        }
        // MongoDB 没有「取消当前语句」的 SQL 命令，只能按 comment 找到 opid 再 killOp。
        // comment 由 run_query 注入到 find / aggregate / count / 原生命令里。
        let admin = self.client.database("admin");
        let current = admin
            .run_command(doc! { "currentOp": 1, "$all": true })
            .await
            .map_err(|e| AppError::msg(format!("MongoDB currentOp 失败：{e}")))?;
        let Some(inprog) = current.get_array("inprog").ok() else {
            return Ok(());
        };
        for op in inprog {
            let Some(d) = op.as_document() else { continue };
            let comment = d
                .get_document("command")
                .ok()
                .and_then(|c| c.get_str("comment").ok());
            if comment != Some(query_id) {
                continue;
            }
            let opid = d
                .get("opid")
                .and_then(|b| b.as_i64().or_else(|| b.as_i32().map(i64::from)));
            if let Some(opid) = opid {
                // opid 在 BSON 里可能是 int32 或 int64，按能放下的最小类型回传。
                let op = match i32::try_from(opid) {
                    Ok(v) => Bson::Int32(v),
                    Err(_) => Bson::Int64(opid),
                };
                admin
                    .run_command(doc! { "killOp": 1, "op": op })
                    .await
                    .map_err(|e| AppError::msg(format!("MongoDB killOp 失败：{e}")))?;
            }
        }
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>> {
        let mut names = self
            .client
            .list_database_names()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        names.sort();
        Ok(names)
    }

    async fn list_tables(&self, db: &str) -> Result<Vec<TableInfo>> {
        let name = if db.trim().is_empty() {
            self.default_db.clone()
        } else {
            db.to_string()
        };
        if let Ok(mut cur) = self.current_db.write() {
            *cur = name.clone();
        }
        let database = self.db(&name);
        let mut cursor = database
            .list_collections()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        let mut out = Vec::new();
        while let Some(spec) = cursor
            .try_next()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?
        {
            let kind = match spec.collection_type {
                mongodb::results::CollectionType::View => "view",
                mongodb::results::CollectionType::Timeseries => "timeseries",
                _ => "table",
            };
            out.push(TableInfo {
                name: spec.name,
                kind: kind.into(),
                rows: None,
                comment: None,
                engine: None,
            });
        }
        Ok(out)
    }

    async fn list_columns(&self, db: &str, table: &str) -> Result<Vec<ColumnInfo>> {
        let coll = self.coll(db, table);
        let mut cursor = coll
            .find(doc! {})
            .limit(100)
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        let mut seen: Vec<(String, String)> = Vec::new();
        while let Some(d) = cursor
            .try_next()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?
        {
            for (k, v) in d.iter() {
                if !seen.iter().any(|(name, _)| name == k) {
                    seen.push((k.clone(), bson_type_name(v)));
                }
            }
        }
        if seen.is_empty() {
            seen.push(("_id".into(), "objectId".into()));
        }
        Ok(seen
            .into_iter()
            .map(|(name, type_name)| ColumnInfo {
                name,
                type_name,
                nullable: true,
                key: String::new(),
                default: None,
                extra: String::new(),
                comment: None,
            })
            .collect())
    }

    async fn list_indexes(&self, db: &str, table: &str) -> Result<Vec<IndexInfo>> {
        let coll = self.coll(db, table);
        let mut cursor = coll
            .list_indexes()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        let mut out = Vec::new();
        while let Some(idx) = cursor
            .try_next()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?
        {
            let name = idx
                .options
                .as_ref()
                .and_then(|o| o.name.clone())
                .unwrap_or_else(|| "_id_".into());
            let columns: Vec<String> = idx.keys.keys().cloned().collect();
            let unique = idx.options.as_ref().and_then(|o| o.unique).unwrap_or(false);
            out.push(IndexInfo {
                primary: name == "_id_",
                name,
                columns,
                unique,
            });
        }
        Ok(out)
    }

    async fn list_foreign_keys(&self, _db: &str) -> Result<Vec<ForeignKeyInfo>> {
        Ok(Vec::new())
    }

    async fn table_ddl(&self, db: &str, table: &str) -> Result<String> {
        let database = self.db(db);
        let mut out = format!(
            "// MongoDB collection: {}.{}\ndb.createCollection(\"{}\");\n",
            database.name(),
            table,
            table.replace('"', "\\\"")
        );
        let coll = self.coll(db, table);
        let mut cursor = coll
            .list_indexes()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        while let Some(idx) = cursor
            .try_next()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?
        {
            let name = idx
                .options
                .as_ref()
                .and_then(|o| o.name.clone())
                .unwrap_or_else(|| "_id_".into());
            if name == "_id_" {
                continue;
            }
            let keys = serde_json::to_string(&idx.keys).unwrap_or_else(|_| "{}".into());
            let unique = idx.options.as_ref().and_then(|o| o.unique).unwrap_or(false);
            out.push_str(&format!(
                "db.{}.createIndex({}, {{ name: \"{}\", unique: {} }});\n",
                table, keys, name, unique
            ));
        }
        Ok(out)
    }

    async fn object_ddl(&self, db: &str, name: &str, _kind: &str) -> Result<String> {
        self.table_ddl(db, name).await
    }

    async fn drop_object(&self, db: &str, name: &str, kind: &str) -> Result<()> {
        if kind == "table" || kind == "collection" || kind == "view" || kind == "timeseries" {
            self.coll(db, name)
                .drop()
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            Ok(())
        } else {
            Err(AppError::msg("MongoDB 只支持删除集合 / 视图"))
        }
    }

    async fn server_processes(&self) -> Result<Vec<ProcessRow>> {
        let admin = self.client.database("admin");
        let pipeline = vec![doc! { "$currentOp": { "allUsers": true } }];
        let mut cursor = admin
            .aggregate(pipeline)
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        let mut out = Vec::new();
        while let Some(d) = cursor
            .try_next()
            .await
            .map_err(|e| AppError::msg(e.to_string()))?
        {
            let id = d.get("opid").map(bson_text).unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            out.push(ProcessRow {
                id,
                user: d.get_str("user").unwrap_or("").to_string(),
                host: d
                    .get_document("client")
                    .ok()
                    .and_then(|c| c.get_str("host").ok())
                    .unwrap_or("")
                    .to_string(),
                database: d.get_str("ns").unwrap_or("").to_string(),
                command: d.get_str("op").unwrap_or("").to_string(),
                time: d.get("secs_running").map(bson_text).unwrap_or_default(),
                state: d.get_str("desc").unwrap_or("").to_string(),
                info: d
                    .get_document("command")
                    .map(|c| format!("{c:?}"))
                    .unwrap_or_default(),
            });
        }
        Ok(out)
    }

    async fn server_kill(&self, id: &str) -> Result<()> {
        let opid: i64 = id
            .trim()
            .parse()
            .map_err(|_| AppError::msg(format!("非法的 opid：{id}")))?;
        self.client
            .database("admin")
            .run_command(doc! { "killOp": 1, "op": opid })
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(())
    }

    async fn server_status(&self) -> Result<Vec<(String, String)>> {
        let info = self
            .client
            .database("admin")
            .run_command(doc! { "serverStatus": 1 })
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        let mut out = Vec::new();
        for (k, v) in info.iter() {
            if matches!(v, Bson::Document(_) | Bson::Array(_)) {
                continue;
            }
            out.push((k.clone(), bson_text(v)));
        }
        Ok(out)
    }

    async fn server_variables(&self) -> Result<Vec<(String, String)>> {
        let info = self
            .client
            .database("admin")
            .run_command(doc! { "getParameter": "*" })
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        let mut out = Vec::new();
        for (k, v) in info.iter() {
            if matches!(v, Bson::Document(_) | Bson::Array(_)) {
                continue;
            }
            out.push((k.clone(), bson_text(v)));
        }
        Ok(out)
    }

    async fn primary_key(&self, _db: &str, _table: &str) -> Result<Vec<String>> {
        Ok(vec!["_id".into()])
    }

    async fn close(&self) {}

    fn mongo_client(&self) -> Option<Client> {
        Some(self.client.clone())
    }

    fn mongo_current_db(&self) -> Option<String> {
        Some(self.current_db())
    }
}

impl MongoConnection {
    async fn run_query(
        &self,
        query_id: &str,
        sql: &str,
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>, u64)> {
        let s = sql.trim().trim_end_matches(';').trim();
        if s.is_empty() {
            return Err(AppError::msg("MongoDB 查询为空"));
        }
        let db_name = self.current_db();
        let db = self.client.database(&db_name);

        // 1. 数据浏览器：SELECT * / COUNT(*)
        if let Some(rest) = strip_prefix_ci(s, "SELECT COUNT(*) FROM ") {
            let name = unquote_ident(rest.split_whitespace().next().unwrap_or(""));
            let n = self
                .coll(&db_name, &name)
                .count_documents(doc! {})
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            return Ok((
                vec![col_meta("count", "int64")],
                vec![vec![CellValue::Int(n as i64)]],
                0,
            ));
        }
        if let Some(rest) = strip_prefix_ci(s, "SELECT * FROM ") {
            let name = unquote_ident(rest.split_whitespace().next().unwrap_or(""));
            let limit = parse_limit(s).unwrap_or(max_rows.max(1));
            let offset = parse_offset(s).unwrap_or(0);
            let coll = self.coll(&db_name, &name);
            let mut find = coll
                .find(doc! {})
                .skip(offset)
                .limit(limit.min(i64::MAX as u64) as i64);
            if !query_id.is_empty() {
                find = find.with_options(
                    FindOptions::builder()
                        .comment(Bson::String(query_id.to_string()))
                        .build(),
                );
            }
            let mut cursor = find.await.map_err(|e| AppError::msg(e.to_string()))?;
            let mut docs = Vec::new();
            while let Some(d) = cursor
                .try_next()
                .await
                .map_err(|e| AppError::msg(e.to_string()))?
            {
                docs.push(d);
                if docs.len() as u64 >= max_rows {
                    break;
                }
            }
            return Ok(docs_to_table(&docs));
        }

        // 2. db.collection.find(...) / aggregate(...) / countDocuments(...)
        if let Some((coll, method, args)) = parse_db_call(s) {
            return self
                .run_db_call(&db, &coll, &method, &args, query_id, max_rows)
                .await;
        }

        // 3. 原生数据库命令：{ "find": "users", ... }
        if s.starts_with('{') {
            let mut cmd: Document = serde_json::from_str(s)
                .map_err(|e| AppError::msg(format!("MongoDB 命令 JSON 解析失败：{e}")))?;
            if !query_id.is_empty() {
                cmd.insert("comment", query_id);
            }
            let out = db
                .run_command(cmd)
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
            let docs = command_result_docs(&out);
            return Ok(docs_to_table(&docs));
        }

        // 4. 聚合管道：[{...}, {...}]，默认对 default_db 的集合执行不了，必须带集合名
        if s.starts_with('[') {
            return Err(AppError::msg(
                "聚合管道请写成 db.<集合>.aggregate([...]) 或 { \"aggregate\": \"<集合>\", \"pipeline\": [...] }",
            ));
        }

        Err(AppError::msg(
            "无法识别的 MongoDB 查询。支持：SELECT * FROM <集合>、db.<集合>.find({...})、db.<集合>.aggregate([...])、{ \"find\": ... }",
        ))
    }

    async fn run_db_call(
        &self,
        db: &Database,
        coll_name: &str,
        method: &str,
        args: &str,
        query_id: &str,
        max_rows: u64,
    ) -> Result<(Vec<ColumnMeta>, Vec<Vec<CellValue>>, u64)> {
        let coll = db.collection::<Document>(coll_name);
        match method {
            "find" => {
                let filter = parse_json_doc(args).unwrap_or_else(|| doc! {});
                let mut find = coll
                    .find(filter)
                    .limit(max_rows.min(i64::MAX as u64) as i64);
                if !query_id.is_empty() {
                    find = find.with_options(
                        FindOptions::builder()
                            .comment(Bson::String(query_id.to_string()))
                            .build(),
                    );
                }
                let mut cursor = find.await.map_err(|e| AppError::msg(e.to_string()))?;
                let mut docs = Vec::new();
                while let Some(d) = cursor
                    .try_next()
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))?
                {
                    docs.push(d);
                }
                Ok(docs_to_table(&docs))
            }
            "aggregate" => {
                let pipeline = parse_json_array(args)?;
                let mut agg = coll.aggregate(pipeline);
                if !query_id.is_empty() {
                    agg = agg.with_options(
                        AggregateOptions::builder()
                            .comment(Bson::String(query_id.to_string()))
                            .build(),
                    );
                }
                let mut cursor = agg.await.map_err(|e| AppError::msg(e.to_string()))?;
                let mut docs = Vec::new();
                while let Some(d) = cursor
                    .try_next()
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))?
                {
                    docs.push(d);
                    if docs.len() as u64 >= max_rows {
                        break;
                    }
                }
                Ok(docs_to_table(&docs))
            }
            "countDocuments" | "count" => {
                let filter = parse_json_doc(args).unwrap_or_else(|| doc! {});
                let mut count = coll.count_documents(filter);
                if !query_id.is_empty() {
                    count = count.with_options(
                        CountOptions::builder()
                            .comment(Bson::String(query_id.to_string()))
                            .build(),
                    );
                }
                let n = count.await.map_err(|e| AppError::msg(e.to_string()))?;
                Ok((
                    vec![col_meta("count", "int64")],
                    vec![vec![CellValue::Int(n as i64)]],
                    0,
                ))
            }
            "insertOne" => {
                let d = parse_json_doc(args)
                    .ok_or_else(|| AppError::msg("insertOne 需要一个 JSON 文档"))?;
                coll.insert_one(d)
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))?;
                Ok((
                    vec![col_meta("ok", "bool")],
                    vec![vec![CellValue::Int(1)]],
                    1,
                ))
            }
            "updateOne" => {
                let (filter, update) = parse_two_docs(args)?;
                let r = coll
                    .update_one(filter, update)
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))?;
                Ok((
                    vec![col_meta("modified", "int64")],
                    vec![vec![CellValue::Int(r.modified_count as i64)]],
                    r.modified_count,
                ))
            }
            "deleteOne" => {
                let filter = parse_json_doc(args).unwrap_or_else(|| doc! {});
                let r = coll
                    .delete_one(filter)
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))?;
                Ok((
                    vec![col_meta("deleted", "int64")],
                    vec![vec![CellValue::Int(r.deleted_count as i64)]],
                    r.deleted_count,
                ))
            }
            _ => Err(AppError::msg(format!(
                "不支持的 MongoDB 方法：{method}（支持 find / aggregate / countDocuments / insertOne / updateOne / deleteOne）"
            ))),
        }
    }
}

fn col_meta(name: &str, ty: &str) -> ColumnMeta {
    ColumnMeta {
        name: name.into(),
        type_name: ty.into(),
        nullable: true,
    }
}

fn docs_to_table(docs: &[Document]) -> (Vec<ColumnMeta>, Vec<Vec<CellValue>>, u64) {
    let mut names: Vec<String> = Vec::new();
    for d in docs {
        for k in d.keys() {
            if !names.iter().any(|n| n == k) {
                names.push(k.clone());
            }
        }
    }
    let cols = names
        .iter()
        .map(|n| col_meta(n, "bson"))
        .collect::<Vec<_>>();
    let rows = docs
        .iter()
        .map(|d| {
            names
                .iter()
                .map(|n| d.get(n).map(bson_cell).unwrap_or(CellValue::Null))
                .collect()
        })
        .collect::<Vec<_>>();
    (cols, rows, 0)
}

fn command_result_docs(d: &Document) -> Vec<Document> {
    if let Ok(cursor) = d.get_document("cursor")
        && let Ok(batch) = cursor.get_array("firstBatch")
    {
        return batch
            .iter()
            .filter_map(|b| b.as_document().cloned())
            .collect();
    }
    vec![d.clone()]
}

fn bson_type_name(v: &Bson) -> String {
    match v {
        Bson::Double(_) => "double",
        Bson::String(_) => "string",
        Bson::Array(_) => "array",
        Bson::Document(_) => "object",
        Bson::Boolean(_) => "bool",
        Bson::Null => "null",
        Bson::RegularExpression(_) => "regex",
        Bson::JavaScriptCode(_) => "javascript",
        Bson::JavaScriptCodeWithScope(_) => "javascriptWithScope",
        Bson::Int32(_) => "int32",
        Bson::Int64(_) => "int64",
        Bson::Timestamp(_) => "timestamp",
        Bson::Binary(_) => "binData",
        Bson::ObjectId(_) => "objectId",
        Bson::DateTime(_) => "date",
        Bson::Symbol(_) => "symbol",
        Bson::Decimal128(_) => "decimal",
        Bson::Undefined => "undefined",
        Bson::MaxKey => "maxKey",
        Bson::MinKey => "minKey",
        Bson::DbPointer(_) => "dbPointer",
    }
    .into()
}

fn bson_text(v: &Bson) -> String {
    match v {
        Bson::String(s) => s.clone(),
        Bson::ObjectId(o) => o.to_hex(),
        Bson::DateTime(d) => d.try_to_rfc3339_string().unwrap_or_default(),
        Bson::Decimal128(d) => d.to_string(),
        Bson::Double(f) => f.to_string(),
        Bson::Int32(i) => i.to_string(),
        Bson::Int64(i) => i.to_string(),
        Bson::Boolean(b) => b.to_string(),
        Bson::Null => String::new(),
        other => serde_json::to_string(other).unwrap_or_else(|_| format!("{other:?}")),
    }
}

fn bson_cell(v: &Bson) -> CellValue {
    match v {
        Bson::Null | Bson::Undefined => CellValue::Null,
        Bson::Double(f) => CellValue::Float(*f),
        Bson::Int32(i) => CellValue::Int(*i as i64),
        Bson::Int64(i) => CellValue::Int(*i),
        Bson::Boolean(b) => CellValue::Text(if *b { "true" } else { "false" }.into()),
        Bson::String(s) => CellValue::Text(s.clone()),
        Bson::ObjectId(o) => CellValue::Text(o.to_hex()),
        Bson::DateTime(d) => CellValue::Date(d.try_to_rfc3339_string().unwrap_or_default()),
        Bson::Decimal128(d) => CellValue::Text(d.to_string()),
        Bson::Binary(b) => CellValue::Bytes {
            len: b.bytes.len(),
            preview: base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                &b.bytes[..b.bytes.len().min(48)],
            ),
            raw: b.bytes.clone(),
        },
        Bson::Array(_) | Bson::Document(_) => {
            CellValue::Text(serde_json::to_string(v).unwrap_or_else(|_| format!("{v:?}")))
        }
        other => CellValue::Text(bson_text(other)),
    }
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        s.get(prefix.len()..)
    } else {
        None
    }
}

fn unquote_ident(s: &str) -> String {
    let t = s.trim();
    // 单个引号字符（如 "`"）也满足 starts/ends 条件，必须排除长度 < 2 的情况，
    // 否则 t[1..0] 会 panic。
    if t.len() >= 2
        && ((t.starts_with('`') && t.ends_with('`'))
            || (t.starts_with('"') && t.ends_with('"'))
            || (t.starts_with('[') && t.ends_with(']')))
    {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

fn parse_limit(s: &str) -> Option<u64> {
    let upper = s.to_ascii_uppercase();
    let idx = upper.rfind(" LIMIT ")?;
    upper[idx + 7..]
        .split_whitespace()
        .next()
        .and_then(|s| s.parse().ok())
}

fn parse_offset(s: &str) -> Option<u64> {
    let upper = s.to_ascii_uppercase();
    let idx = upper.rfind(" OFFSET ")?;
    upper[idx + 8..]
        .split_whitespace()
        .next()
        .and_then(|s| s.parse().ok())
}

/// 解析 `db.users.find({...})`，返回 (集合, 方法, 参数文本)
fn parse_db_call(s: &str) -> Option<(String, String, String)> {
    let rest = strip_prefix_ci(s, "db.")?;
    let open = rest.find('(')?;
    let before = &rest[..open];
    // 集合名本身可以带点（如 `logs.2026`），所以从右往左找方法名前的最后一个点。
    let dot = before.rfind('.')?;
    let coll = unquote_ident(&before[..dot]);
    let method = before[dot + 1..].trim().to_string();
    let close = rest.rfind(')')?;
    let args = rest[open + 1..close].trim().to_string();
    Some((coll, method, args))
}

fn parse_json_doc(s: &str) -> Option<Document> {
    let t = s.trim();
    if t.is_empty() {
        return Some(doc! {});
    }
    serde_json::from_str::<Document>(t).ok()
}

fn parse_json_array(s: &str) -> Result<Vec<Document>> {
    let t = s.trim();
    if t.is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<Document>>(t)
        .map_err(|e| AppError::msg(format!("聚合管道 JSON 解析失败：{e}")))
}

fn parse_two_docs(s: &str) -> Result<(Document, Document)> {
    let t = s.trim();
    let mut depth = 0i32;
    let mut split = None;
    let mut quote: Option<char> = None;
    let mut escape = false;
    for (i, ch) in t.char_indices() {
        if escape {
            escape = false;
            continue;
        }
        if let Some(q) = quote {
            if ch == '\\' {
                escape = true;
            } else if ch == q {
                quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = Some(ch),
            '{' => depth += 1,
            '}' => depth -= 1,
            ',' if depth == 0 => {
                split = Some(i);
                break;
            }
            _ => {}
        }
    }
    let Some(i) = split else {
        return Err(AppError::msg(
            "updateOne 需要两个 JSON 参数：filter, update",
        ));
    };
    let filter = parse_json_doc(&t[..i])
        .ok_or_else(|| AppError::msg("updateOne 的 filter 不是合法 JSON"))?;
    let update = parse_json_doc(&t[i + 1..])
        .ok_or_else(|| AppError::msg("updateOne 的 update 不是合法 JSON"))?;
    Ok((filter, update))
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn parses_db_calls() {
        let (coll, method, args) =
            parse_db_call("db.users.find({ \"age\": { \"$gt\": 18 } })").unwrap();
        assert_eq!(coll, "users");
        assert_eq!(method, "find");
        assert!(args.contains("$gt"));
    }

    #[test]
    fn parses_dotted_collection_name() {
        let (coll, method, _) = parse_db_call("db.logs.2026.find({})").unwrap();
        assert_eq!(coll, "logs.2026");
        assert_eq!(method, "find");
    }

    #[test]
    fn unquote_ident_does_not_panic_on_single_quote() {
        assert_eq!(unquote_ident("`"), "`");
        assert_eq!(unquote_ident("\""), "\"");
        assert_eq!(unquote_ident("`users`"), "users");
    }

    #[test]
    fn parses_two_documents() {
        let (f, u) = parse_two_docs("{ \"_id\": 1 }, { \"$set\": { \"name\": \"x\" } }").unwrap();
        assert_eq!(f.get_i32("_id").unwrap(), 1);
        assert!(u.contains_key("$set"));
    }

    #[test]
    fn parses_two_documents_with_braces_in_strings() {
        let (f, u) =
            parse_two_docs("{ \"name\": \"a,b}c\" }, { \"$set\": { \"note\": \"x{y}\" } }")
                .unwrap();
        assert_eq!(f.get_str("name").unwrap(), "a,b}c");
        assert!(u.contains_key("$set"));
    }

    #[test]
    fn bson_cells_are_typed() {
        assert!(matches!(bson_cell(&Bson::Int32(1)), CellValue::Int(1)));
        assert!(matches!(bson_cell(&Bson::Double(1.5)), CellValue::Float(_)));
        assert!(matches!(bson_cell(&Bson::Null), CellValue::Null));
    }

    #[test]
    fn builds_uri() {
        let cfg = ConnConfig {
            kind: DbKind::Mongo,
            host: "127.0.0.1".into(),
            port: 27017,
            username: "u".into(),
            password: "p@ss".into(),
            database: Some("shop".into()),
            ssl: false,
            ssl_mode: String::new(),
            ssl_ca: None,
            ssl_cert: None,
            ssl_key: None,
            charset: None,
            connect_timeout_secs: None,
            file: None,
            ssh: None,
            proxy: None,
            legacy_syntax: false,
        };
        assert_eq!(mongo_uri(&cfg), "mongodb://u:p%40ss@127.0.0.1:27017/shop");
    }

    proptest! {
        #[test]
        fn parse_db_call_never_panics(s in ".*") {
            let _ = parse_db_call(&s);
        }

        #[test]
        fn parse_two_docs_never_panics(s in ".*") {
            let _ = parse_two_docs(&s);
        }
    }
}
