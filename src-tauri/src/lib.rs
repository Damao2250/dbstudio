pub mod ai;
pub mod backup;
pub mod bi;
pub mod cli;
pub mod command_monitor;
pub mod commands;
pub mod connprofile;
pub mod crypto;
pub mod data_sync;
pub mod datagen;
pub mod debugger;
pub mod dictionary;
pub mod driver;
pub mod error;
pub mod explain;
pub mod export;
pub mod import;
pub mod introspect;
pub mod logging;
pub mod model;
pub mod params;
pub mod plugin;
pub mod profiling;
pub mod proxy;
pub mod schedule;
pub mod schema_analysis;
pub mod schema_sync;
pub mod search;
pub mod session;
pub mod snippet;
pub mod sql_format;
pub mod ssh;
pub mod store;
pub mod transfer;
pub mod users;

use std::sync::Arc;

use tauri::Manager;

/// 应用标识符。必须和 `tauri.conf.json` 的 `identifier` 一致 ——
/// GUI 用它算 `app_data_dir()`，CLI 也用它找同一个元数据库。
pub const APP_IDENTIFIER: &str = "com.damao2250.dbstudio";

/// 安装 rustls 的加密后端。
///
/// `reqwest` 用的是 `rustls-no-provider`（避免把 aws-lc 的 cmake/nasm 依赖拖进来），
/// 所以必须由应用显式安装 ring 后端，否则第一次 HTTPS 请求会 panic。
pub fn init_crypto_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

pub struct AppState {
    pub store: Arc<store::Store>,
    pub sessions: Arc<session::SessionManager>,
    /// 进行中的数据传输入口：transfer_id -> 取消标志
    pub transfers: Arc<
        std::sync::Mutex<std::collections::HashMap<String, Arc<std::sync::atomic::AtomicBool>>>,
    >,
    /// 进行中的备份/还原：job_id -> 取消标志
    pub jobs: Arc<
        std::sync::Mutex<std::collections::HashMap<String, Arc<std::sync::atomic::AtomicBool>>>,
    >,
    /// 进行中的 Redis Pub/Sub 订阅：subscription_id -> 取消标志
    pub pubsubs: Arc<
        std::sync::Mutex<std::collections::HashMap<String, Arc<std::sync::atomic::AtomicBool>>>,
    >,
    /// 进行中的 PostgreSQL pldbgapi 调试会话：debug_id -> 会话
    pub pg_debugs:
        Arc<std::sync::Mutex<std::collections::HashMap<String, crate::debugger::PgDebugSession>>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_crypto_provider();

    tauri::Builder::default()
        // 单实例必须最先注册：重复启动时聚焦已有窗口
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            // 第二个实例带 dbstudio:// URI 启动时，把它转给已运行的窗口
            if let Some(uri) = argv.iter().find(|a| a.starts_with("dbstudio://")) {
                let _ = tauri::Emitter::emit(app, "deep-link", uri.clone());
            }
        }))
        // 记住窗口位置/大小（三平台一致）
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            logging::init(dir.clone());
            let db_path = dir.join("dbstudio.db");
            tracing::info!("metadata db: {}", db_path.display());
            // 计划任务文件与应用数据目录保持一致
            schedule::set_tasks_dir(dir.clone());
            plugin::set_plugin_dir(dir.clone());

            let store = Arc::new(store::Store::open(&db_path)?);
            app.manage(AppState {
                store: store.clone(),
                sessions: Arc::new(session::SessionManager::new()),
                transfers: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
                jobs: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
                pubsubs: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
                pg_debugs: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            });

            // 计划任务调度器：每 20 秒扫一次
            let sched_store = store.clone();
            tauri::async_runtime::spawn(async move {
                // 启动后先等 5 秒，避免和 UI 初始化抢资源
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                loop {
                    // 单次 tick 内即使 panic 也不能让调度器整体死掉
                    let tick = std::panic::AssertUnwindSafe(schedule_tick(sched_store.clone()));
                    if futures_util::FutureExt::catch_unwind(tick).await.is_err() {
                        tracing::error!("计划任务调度器 tick 发生 panic，已跳过本轮");
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::connections_list,
            commands::connection_save,
            commands::connection_delete,
            commands::connection_export,
            commands::connection_import,
            commands::connection_test,
            commands::session_open,
            commands::session_close,
            commands::session_list,
            commands::query_params_scan,
            commands::query_params_apply,
            commands::query_execute,
            commands::query_cancel,
            commands::sql_exec,
            commands::meta_databases,
            commands::meta_tables,
            commands::meta_tablespaces,
            commands::meta_columns,
            commands::column_distinct_values,
            commands::meta_indexes,
            commands::meta_foreign_keys,
            commands::meta_ddl,
            commands::meta_object_ddl,
            commands::object_drop,
            commands::meta_primary_key,
            commands::data_page,
            commands::row_insert,
            commands::row_update,
            commands::row_delete,
            commands::row_batch,
            commands::table_preview_create,
            commands::table_preview_alter,
            commands::table_drop,
            commands::table_truncate,
            commands::export_query,
            commands::transfer_preview,
            commands::transfer_start,
            commands::transfer_cancel,
            commands::schema_compare,
            commands::schema_apply,
            commands::explain_sql,
            commands::schema_snapshot,
            commands::sqlserver_backup,
            commands::sqlserver_restore,
            commands::oracle_datapump,
            commands::oracle_datapump_status,
            commands::backup_start,
            commands::restore_start,
            commands::backup_cancel,
            commands::task_list,
            commands::task_save,
            commands::task_delete,
            commands::task_run_now,
            commands::format_sql,
            commands::import_preview,
            commands::import_sheets,
            commands::import_run,
            commands::import_cancel,
            commands::server_processes,
            commands::server_kill,
            commands::server_status,
            commands::server_variables,
            commands::data_dictionary,
            commands::dictionary_export,
            commands::save_text_file,
            commands::read_text_file,
            commands::users_list,
            commands::user_grants,
            commands::user_create,
            commands::user_drop,
            commands::user_set_password,
            commands::user_grant,
            commands::user_revoke,
            commands::user_privileges,
            commands::data_sync_plan,
            commands::data_sync_apply,
            commands::data_sync_key_candidates,
            commands::plugin_list,
            commands::plugin_save,
            commands::plugin_delete,
            commands::plugin_test,
            commands::plugin_query,
            commands::datagen_kinds,
            commands::datagen_suggest,
            commands::datagen_preview,
            commands::datagen_insert,
            commands::db_profile,
            commands::db_analyze,
            commands::role_list,
            commands::role_members,
            commands::role_create,
            commands::role_drop,
            commands::role_grant,
            commands::role_revoke,
            commands::model_list,
            commands::model_save,
            commands::model_delete,
            commands::model_build,
            commands::model_auto_layout,
            commands::model_compare,
            commands::model_convert,
            commands::model_to_sql,
            commands::model_kinds,
            commands::dashboard_list,
            commands::dashboard_save,
            commands::dashboard_delete,
            commands::dashboard_duplicate,
            commands::dashboard_widget_kinds,
            commands::dashboard_palettes,
            commands::dashboard_auto_arrange,
            commands::dashboard_run_widget,
            commands::debug_routines,
            commands::debug_run,
            commands::debug_pg_start,
            commands::debug_pg_step,
            commands::debug_pg_stop,
            commands::debug_script,
            commands::history_list,
            commands::command_monitor_list,
            commands::command_monitor_clear,
            commands::redis_subscribe,
            commands::redis_unsubscribe,
            commands::redis_publish,
            commands::redis_scan,
            commands::redis_key_detail,
            commands::mongo_export,
            commands::mongo_import,
            commands::mongo_dump,
            commands::mongo_restore,
            commands::log_dir,
            commands::log_file,
            commands::log_client,
            commands::app_info,
            commands::driver_capabilities,
            commands::startup_uri,
            commands::ai_config_get,
            commands::ai_config_save,
            commands::ai_provider_presets,
            commands::ai_chat,
            commands::ai_test,
            commands::run_sql_file,
            commands::db_search,
            commands::snippet_list,
            commands::snippet_save,
            commands::snippet_delete,
            commands::favorite_list,
            commands::favorite_save,
            commands::favorite_delete,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
/// 扫描一次计划任务。
///
/// 每个到期任务单独 spawn，避免一个长任务（比如全库备份）把后面的任务全堵住；
/// 结果回写到任务文件时用锁串行化，防止并发覆盖。
async fn schedule_tick(store: std::sync::Arc<crate::store::Store>) {
    use std::sync::atomic::{AtomicBool, Ordering};

    static RUNNING: AtomicBool = AtomicBool::new(false);
    // 上一轮还没跑完就跳过本轮，避免任务堆积
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    // 无论正常返回还是 panic，都要把 RUNNING 复位，否则调度器会永久停摆。
    struct RunningGuard;
    impl Drop for RunningGuard {
        fn drop(&mut self) {
            RUNNING.store(false, Ordering::SeqCst);
        }
    }
    let _running = RunningGuard;

    let now = chrono::Local::now();
    let mut tasks = schedule::load_tasks();
    let mut fired: Vec<(String, String)> = Vec::new();

    for task in tasks.iter_mut() {
        if !schedule::is_due(task, now) {
            continue;
        }
        task.last_run = Some(now.format("%Y-%m-%d %H:%M:%S").to_string());
        task.last_status = Some("running".into());
        fired.push((task.id.clone(), task.name.clone()));
    }

    if fired.is_empty() {
        return;
    }
    // 先把「已触发」写盘，防止同一分钟内重复触发
    let _ = schedule::save_tasks(&tasks);

    let mut handles = Vec::new();
    for (id, name) in fired {
        let Some(task) = tasks.iter().find(|t| t.id == id).cloned() else {
            continue;
        };
        let st = store.clone();
        tracing::info!("计划任务触发：{name}");
        handles.push(tauri::async_runtime::spawn(async move {
            let (status, message) = match schedule::run_task(&st, &task).await {
                Ok(o) => (
                    if o.ok {
                        "ok".to_string()
                    } else {
                        "error".to_string()
                    },
                    o.message,
                ),
                Err(e) => ("error".to_string(), e.to_string()),
            };
            (id, status, message)
        }));
    }

    // 收集结果并回写。按 id 定位，避免用户在执行期间增删任务导致错位。
    let mut results = Vec::new();
    for h in handles {
        if let Ok(r) = h.await {
            results.push(r);
        }
    }
    if !results.is_empty() {
        let mut latest = schedule::load_tasks();
        for (id, status, message) in results {
            if let Some(t) = latest.iter_mut().find(|t| t.id == id) {
                t.last_status = Some(status);
                t.last_message = Some(message);
            }
        }
        let _ = schedule::save_tasks(&latest);
    }
}
