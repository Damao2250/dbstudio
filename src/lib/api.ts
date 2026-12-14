import { Channel, invoke } from '@tauri-apps/api/core';
import type {
  QueryParamSpec,
  QueryParamValue,
} from './ui';
import type {
  BackupEvent,
  BackupOptions,
  ImportEvent,
  ImportOptions,
  ImportPreview,
  ImportSpec,
  ProcessRow,
  PubSubEvent,
  RedisKeyDetail,
  RedisScanPage,
  DataSyncOptions,
  PluginDef,
  PluginResult,
  DataSyncPlanResult,
  DataSyncResult,
  GrantSpec,
  RestoreOptions,
  UserRow,
  UserSpec,
  Task,
  TaskOutcome,
  CellValue,
  ColumnInfo,
  DistinctValues,
  ConnectionInput,
  ConnectionRow,
  DbKind,
  DriverCapabilities,
  OracleDataPumpSpec,
  DataPage,
  ExecSummary,
  ExportFormat,
  Favorite,
  FavoriteInput,
  ImportSummary,
  ForeignKeyInfo,
  HistoryRow,
  CommandEntry,
  DictOptions,
  IndexInfo,
  QueryEvent,
  RowOpResult,
  RunFileResult,
  SearchOptions,
  SearchResult,
  SessionInfo,
  Snippet,
  SnippetInput,
  GenSpec,
  ProfileOptions,
  ProfileResult,
  AnalysisOptions,
  AnalysisResult,
  RoleRow,
  RoleSpec,
  ModelDoc,
  ModelKind,
  ModelDiff,
  Dashboard,
  Routine,
  DebugResult,
  PgDebugResult,
  DebugOptions,
  TableInfo,
  TableSpec,
  TransferEvent,
  TransferPreview,
  TransferSpec,
  CompareOptions,
  CompareResult,
  ExplainResult,
  TableSchema,
  AiConfig,
  AiConfigInput,
  AiChatMessage,
  AiContext,
  AiReply,
  AiProviderPreset,
} from './types';

export const api = {
  connectionsList: () => invoke<ConnectionRow[]>('connections_list'),
  connectionSave: (input: ConnectionInput) => invoke<ConnectionRow>('connection_save', { input }),
  connectionDelete: (id: string) => invoke<void>('connection_delete', { id }),
  connectionExport: (ids?: string[]) =>
    invoke<string>('connection_export', { ids: ids ?? null }),
  connectionImport: (json: string) =>
    invoke<ImportSummary>('connection_import', { json }),
  connectionTest: (input: ConnectionInput) => invoke<string>('connection_test', { input }),

  sessionOpen: (connectionId: string) => invoke<SessionInfo>('session_open', { connectionId }),
  sessionClose: (sessionId: string) => invoke<void>('session_close', { sessionId }),
  /** 后端还活着的会话 id（页面重载后认领会话用） */
  sessionList: () => invoke<string[]>('session_list'),

  queryExecute: (args: {
    sessionId: string;
    sql: string;
    /** 当前库上下文：写裸表名（不带库名）时要靠它，否则 MySQL 报 No database selected */
    database?: string;
    /** 前端生成的查询 id；取消时用它命中后端正在跑的查询 */
    queryId?: string;
    pageSize?: number;
    maxRows?: number;
    onEvent: (e: QueryEvent) => void;
  }) => {
    const ch = new Channel<QueryEvent>();
    ch.onmessage = args.onEvent;
    return invoke<ExecSummary>('query_execute', {
      onEvent: ch,
      database: args.database,
      sessionId: args.sessionId,
      sql: args.sql,
      queryId: args.queryId ?? null,
      pageSize: args.pageSize ?? 500,
      maxRows: args.maxRows ?? 200_000,
    });
  },

  queryCancel: (sessionId: string, queryId: string) =>
    invoke<void>('query_cancel', { sessionId, queryId }),

  sqlExec: (sessionId: string, sql: string) => invoke<number>('sql_exec', { sessionId, sql }),

  metaDatabases: (sessionId: string) => invoke<string[]>('meta_databases', { sessionId }),
  metaTables: (sessionId: string, database: string) =>
    invoke<TableInfo[]>('meta_tables', { sessionId, database }),
  /** 表空间（懒加载，MySQL 大库上单次查询可能十几秒） */
  metaTablespaces: (sessionId: string, database: string) =>
    invoke<TableInfo[]>('meta_tablespaces', { sessionId, database }),
  columnDistinctValues: (
    sessionId: string,
    database: string,
    table: string,
    column: string,
    limit?: number,
  ) =>
    invoke<DistinctValues>('column_distinct_values', {
      sessionId,
      database,
      table,
      column,
      limit,
    }),

  metaColumns: (sessionId: string, database: string, table: string) =>
    invoke<ColumnInfo[]>('meta_columns', { sessionId, database, table }),
  metaIndexes: (sessionId: string, database: string, table: string) =>
    invoke<IndexInfo[]>('meta_indexes', { sessionId, database, table }),
  metaForeignKeys: (sessionId: string, database: string) =>
    invoke<ForeignKeyInfo[]>('meta_foreign_keys', { sessionId, database }),
  objectDrop: (sessionId: string, database: string, name: string, kind: string) =>
    invoke<void>('object_drop', { sessionId, database, name, kind }),
  metaObjectDdl: (sessionId: string, database: string, name: string, kind: string) =>
    invoke<string>('meta_object_ddl', { sessionId, database, name, kind }),
  metaDdl: (sessionId: string, database: string, table: string) =>
    invoke<string>('meta_ddl', { sessionId, database, table }),
  metaPrimaryKey: (sessionId: string, database: string, table: string) =>
    invoke<string[]>('meta_primary_key', { sessionId, database, table }),

  dataPage: (args: {
    sessionId: string;
    database: string;
    table: string;
    limit?: number;
    offset?: number;
    orderBy?: string;
    filter?: string;
    /** 是否统计总行数；翻页 / 排序时传 false 复用已有 total */
    withTotal?: boolean;
  }) =>
    invoke<DataPage>('data_page', {
      sessionId: args.sessionId,
      database: args.database,
      table: args.table,
      limit: args.limit ?? 200,
      offset: args.offset ?? 0,
      orderBy: args.orderBy ?? null,
      filter: args.filter ?? null,
      withTotal: args.withTotal ?? true,
    }),

  rowInsert: (sessionId: string, database: string, table: string, values: [string, CellValue][]) =>
    invoke<RowOpResult>('row_insert', { sessionId, database, table, values }),
  rowUpdate: (
    sessionId: string,
    database: string,
    table: string,
    set: [string, CellValue][],
    pk: [string, CellValue][],
    original: [string, CellValue][],
  ) => invoke<RowOpResult>('row_update', { sessionId, database, table, set, pk, original }),
  rowDelete: (sessionId: string, database: string, table: string, pk: [string, CellValue][]) =>
    invoke<RowOpResult>('row_delete', { sessionId, database, table, pk }),
  rowBatch: (
    sessionId: string, database: string, table: string,
    changes: (
      | { op: 'delete'; pk: [string, CellValue][] }
      | { op: 'update'; pk: [string, CellValue][]; set: [string, CellValue][]; original: [string, CellValue][] }
    )[],
  ) => invoke<number>('row_batch', { sessionId, database, table, changes }),

  tablePreviewCreate: (sessionId: string, database: string, spec: TableSpec) =>
    invoke<string[]>('table_preview_create', { sessionId, database, spec }),
  tablePreviewAlter: (
    sessionId: string,
    database: string,
    table: string,
    desired: TableSpec,
    original: TableSpec,
  ) => invoke<string[]>('table_preview_alter', { sessionId, database, table, desired, original }),
  tableDrop: (sessionId: string, database: string, table: string) =>
    invoke<number>('table_drop', { sessionId, database, table }),
  tableTruncate: (sessionId: string, database: string, table: string) =>
    invoke<number>('table_truncate', { sessionId, database, table }),

  exportQuery: (args: {
    sessionId: string;
    sql: string;
    path: string;
    format: ExportFormat;
    table?: string;
  }) =>
    invoke<number>('export_query', {
      sessionId: args.sessionId,
      sql: args.sql,
      path: args.path,
      format: args.format,
      table: args.table ?? null,
    }),

  historyList: (limit = 200) => invoke<HistoryRow[]>('history_list', { limit }),

  commandMonitorList: (limit = 300) =>
    invoke<CommandEntry[]>('command_monitor_list', { limit }),
  commandMonitorClear: () => invoke<void>('command_monitor_clear'),

  redisSubscribe: (args: {
    sessionId: string;
    channel: string;
    onEvent: (e: PubSubEvent) => void;
  }) => {
    const ch = new Channel<PubSubEvent>();
    ch.onmessage = args.onEvent;
    return invoke<string>('redis_subscribe', {
      sessionId: args.sessionId,
      channel: args.channel,
      ch,
    });
  },

  redisUnsubscribe: (subscriptionId: string) =>
    invoke<void>('redis_unsubscribe', { subscriptionId }),

  redisPublish: (sessionId: string, channel: string, message: string) =>
    invoke<number>('redis_publish', { sessionId, channel, message }),

  redisScan: (args: {
    sessionId: string;
    database: string;
    pattern?: string;
    cursor?: string;
    count?: number;
    kind?: string | null;
  }) =>
    invoke<RedisScanPage>('redis_scan', {
      sessionId: args.sessionId,
      database: args.database,
      pattern: args.pattern ?? '*',
      cursor: args.cursor ?? '0',
      count: args.count ?? 500,
      kind: args.kind ?? null,
    }),

  redisKeyDetail: (sessionId: string, database: string, key: string) =>
    invoke<RedisKeyDetail>('redis_key_detail', { sessionId, database, key }),

  mongoExport: (sessionId: string, database: string, collection: string, path: string) =>
    invoke<number>('mongo_export', { sessionId, database, collection, path }),

  mongoImport: (sessionId: string, database: string, collection: string, path: string) =>
    invoke<number>('mongo_import', { sessionId, database, collection, path }),

  mongoDump: (sessionId: string, database: string, path: string) =>
    invoke<number>('mongo_dump', { sessionId, database, path }),

  mongoRestore: (sessionId: string, database: string, path: string, drop: boolean) =>
    invoke<number>('mongo_restore', { sessionId, database, path, drop }),

  sqlserverBackup: (sessionId: string, database: string, path: string) =>
    invoke<void>('sqlserver_backup', { sessionId, database, path }),

  sqlserverRestore: (sessionId: string, database: string, path: string) =>
    invoke<void>('sqlserver_restore', { sessionId, database, path }),

  oracleDatapump: (sessionId: string, spec: OracleDataPumpSpec) =>
    invoke<string>('oracle_datapump', { sessionId, spec }),

  oracleDatapumpStatus: (sessionId: string, jobName: string) =>
    invoke<[string, string][]>('oracle_datapump_status', { sessionId, jobName }),

  transferPreview: (sessionId: string, sql: string, limit = 20) =>
    invoke<TransferPreview>('transfer_preview', { sessionId, sql, limit }),

  transferStart: (args: {
    transferId: string;
    spec: TransferSpec;
    onEvent: (e: TransferEvent) => void;
  }) => {
    const ch = new Channel<TransferEvent>();
    ch.onmessage = args.onEvent;
    return invoke<number>('transfer_start', { onEvent: ch, spec: args.spec, transferId: args.transferId });
  },

  transferCancel: (transferId: string) => invoke<boolean>('transfer_cancel', { transferId }),

  schemaCompare: (args: {
    sourceSession: string;
    sourceDb: string;
    targetSession: string;
    targetDb: string;
    options?: CompareOptions;
  }) =>
    invoke<CompareResult>('schema_compare', {
      sourceSession: args.sourceSession,
      sourceDb: args.sourceDb,
      targetSession: args.targetSession,
      targetDb: args.targetDb,
      options: args.options ?? null,
    }),

  schemaApply: (targetSession: string, statements: string[]) =>
    invoke<number>('schema_apply', { targetSession, statements }),

  explainSql: (sessionId: string, sql: string, analyze = false) =>
    invoke<ExplainResult>('explain_sql', { sessionId, sql, analyze }),

  schemaSnapshot: (sessionId: string, database: string) =>
    invoke<TableSchema[]>('schema_snapshot', { sessionId, database }),
};

// ---------------------------------------------------------------- 备份 / 还原

export async function backupStart(
  sessionId: string,
  database: string,
  path: string,
  options: BackupOptions,
  onEvent: (e: BackupEvent) => void,
): Promise<number> {
  const ch = new Channel<BackupEvent>();
  ch.onmessage = onEvent;
  return invoke<number>('backup_start', {
    onEvent: ch,
    sessionId,
    database,
    path,
    options,
  });
}

export async function restoreStart(
  sessionId: string,
  path: string,
  options: RestoreOptions,
  onEvent: (e: BackupEvent) => void,
): Promise<number> {
  const ch = new Channel<BackupEvent>();
  ch.onmessage = onEvent;
  return invoke<number>('restore_start', { onEvent: ch, sessionId, path, options });
}

export async function backupCancel(): Promise<number> {
  return invoke<number>('backup_cancel');
}

// ---------------------------------------------------------------- 计划任务

export async function taskList(): Promise<Task[]> {
  return invoke<Task[]>('task_list');
}

export async function taskSave(task: Task): Promise<Task> {
  return invoke<Task>('task_save', { task });
}

export async function taskDelete(id: string): Promise<void> {
  return invoke<void>('task_delete', { id });
}

export async function taskRunNow(id: string): Promise<TaskOutcome> {
  return invoke<TaskOutcome>('task_run_now', { id });
}

// ---------------------------------------------------------------- SQL 格式化

export async function formatSql(sql: string): Promise<string> {
  return invoke<string>('format_sql', { sql });
}

// ---------------------------------------------------------------- 导入

export async function importSheets(path: string): Promise<string[]> {
  return invoke<string[]>('import_sheets', { path });
}

export async function importPreview(
  sessionId: string,
  database: string,
  table: string,
  path: string,
  options: ImportOptions,
): Promise<ImportPreview> {
  return invoke<ImportPreview>('import_preview', {
    sessionId,
    database,
    table,
    path,
    options,
  });
}

export async function importRun(spec: ImportSpec, ch: Channel<ImportEvent>): Promise<number> {
  return invoke<number>('import_run', { onEvent: ch, spec });
}

export async function importCancel(sessionId: string): Promise<void> {
  return invoke<void>('import_cancel', { sessionId });
}

// ---------------------------------------------------------------- 服务器监控

export async function serverProcesses(sessionId: string): Promise<ProcessRow[]> {
  return invoke<ProcessRow[]>('server_processes', { sessionId });
}

export async function serverKill(sessionId: string, id: string): Promise<void> {
  return invoke<void>('server_kill', { sessionId, id });
}

export async function serverStatus(sessionId: string): Promise<[string, string][]> {
  return invoke<[string, string][]>('server_status', { sessionId });
}

export async function serverVariables(sessionId: string): Promise<[string, string][]> {
  return invoke<[string, string][]>('server_variables', { sessionId });
}

// ---------------------------------------------------------------- 数据字典

export async function dataDictionary(
  sessionId: string,
  database: string,
  format: 'html' | 'markdown',
  options?: DictOptions | null,
): Promise<string> {
  const args: Record<string, unknown> = { sessionId, database, format };
  if (options) args.options = options;
  return invoke<string>('data_dictionary', args);
}

/** 数据字典向导：生成预览文本（HTML / Markdown） */
export async function dictionaryPreview(
  sessionId: string,
  database: string,
  format: 'html' | 'markdown',
  options?: DictOptions | null,
): Promise<string> {
  return dataDictionary(sessionId, database, format, options);
}

// ---------------------------------------------------------------- AI 助手

export async function aiConfigGet(): Promise<AiConfig> {
  return invoke<AiConfig>('ai_config_get');
}

export async function aiConfigSave(input: AiConfigInput): Promise<AiConfig> {
  return invoke<AiConfig>('ai_config_save', { input });
}

export async function aiProviderPresets(): Promise<AiProviderPreset[]> {
  return invoke<AiProviderPreset[]>('ai_provider_presets');
}

export async function aiChat(
  messages: AiChatMessage[],
  context: AiContext,
): Promise<AiReply> {
  return invoke<AiReply>('ai_chat', { messages, context });
}

/** 传 input 就测当前表单（含未保存的 key），否则测已保存配置 */
export async function aiTest(input?: AiConfigInput): Promise<string> {
  return invoke<string>('ai_test', { input: input ?? null });
}

/** 应用信息（版本、驱动、编译时间） */
export async function driverCapabilities(kind: DbKind): Promise<DriverCapabilities> {
  return invoke<DriverCapabilities>('driver_capabilities', { kind });
}

export async function appInfo(): Promise<{
  name: string;
  version: string;
  author: string;
  drivers: string[];
  /** 编译时间（Unix 秒）。后端命令报 not found 时先看这个对不对 */
  build_time: number;
}> {
  return invoke('app_info');
}

/** 日志目录（应用数据目录下） */
export async function logDir(): Promise<string> {
  return invoke<string>('log_dir');
}

/** 当前日志文件路径 */
export async function logFile(): Promise<string> {
  return invoke<string>('log_file');
}

/** 前端调试日志：只在「选项 → 高级 → 输出调试日志」开启时调用 */
export async function logClient(level: 'info' | 'warn' | 'error' | 'debug', message: string) {
  return invoke<void>('log_client', { level, message });
}

/** 启动命令行里带的 dbstudio:// URI（没有则 null） */
export async function startupUri(): Promise<string | null> {
  return invoke<string | null>('startup_uri');
}

/** 把文本写到指定路径（Ctrl+S 保存 SQL） */
export async function saveTextFile(path: string, text: string): Promise<number> {
  return invoke<number>('save_text_file', { path, text });
}

export async function queryParamsScan(sql: string): Promise<QueryParamSpec[]> {
  return invoke<QueryParamSpec[]>('query_params_scan', { sql });
}

export async function queryParamsApply(
  sessionId: string,
  sql: string,
  values: QueryParamValue[],
): Promise<string> {
  return invoke<string>('query_params_apply', { sessionId, sql, values });
}

export async function readTextFile(path: string): Promise<string> {
  return invoke<string>('read_text_file', { path });
}

export async function dictionaryExport(
  sessionId: string,
  database: string,
  format: 'html' | 'markdown',
  path: string,
  options?: DictOptions | null,
): Promise<number> {
  const args: Record<string, unknown> = { sessionId, database, format, path };
  if (options) args.options = options;
  return invoke<number>('dictionary_export', args);
}

// ---------------------------------------------------------------- 用户 / 权限

export async function usersList(sessionId: string): Promise<UserRow[]> {
  return invoke<UserRow[]>('users_list', { sessionId });
}

export async function userGrants(
  sessionId: string,
  name: string,
  host: string,
): Promise<string[]> {
  return invoke<string[]>('user_grants', { sessionId, name, host });
}

export async function userCreate(sessionId: string, spec: UserSpec): Promise<void> {
  return invoke<void>('user_create', { sessionId, spec });
}

export async function userDrop(
  sessionId: string,
  name: string,
  host: string,
): Promise<void> {
  return invoke<void>('user_drop', { sessionId, name, host });
}

export async function userSetPassword(
  sessionId: string,
  name: string,
  host: string,
  password: string,
): Promise<void> {
  return invoke<void>('user_set_password', { sessionId, name, host, password });
}

export async function userGrant(sessionId: string, spec: GrantSpec): Promise<void> {
  return invoke<void>('user_grant', { sessionId, spec });
}

export async function userRevoke(sessionId: string, spec: GrantSpec): Promise<void> {
  return invoke<void>('user_revoke', { sessionId, spec });
}

export async function userPrivileges(): Promise<string[]> {
  return invoke<string[]>('user_privileges');
}

// ---------------------------------------------------------------- 数据同步

export async function dataSyncKeyCandidates(
  sessionId: string,
  database: string,
  table: string,
): Promise<string[]> {
  return invoke<string[]>('data_sync_key_candidates', { sessionId, database, table });
}

export async function dataSyncPlan(args: {
  srcSessionId: string;
  srcDatabase: string;
  srcTable: string;
  tgtSessionId: string;
  tgtDatabase: string;
  tgtTable: string;
  options: DataSyncOptions;
}): Promise<DataSyncPlanResult> {
  return invoke<DataSyncPlanResult>('data_sync_plan', args);
}

export async function dataSyncApply(
  args: {
    planId: string;
    tgtSessionId: string;
    tgtDatabase: string;
    tgtTable: string;
    options: DataSyncOptions;
  },
  ch: Channel<DataSyncResult>,
): Promise<DataSyncResult> {
  return invoke<DataSyncResult>('data_sync_apply', { onEvent: ch, ...args });
}

// ---------------------------------------------------------------- 插件

export async function pluginList(): Promise<PluginDef[]> {
  return invoke<PluginDef[]>('plugin_list');
}

export async function pluginSave(def: PluginDef): Promise<PluginDef> {
  return invoke<PluginDef>('plugin_save', { def });
}

export async function pluginDelete(id: string): Promise<void> {
  return invoke<void>('plugin_delete', { id });
}

export async function pluginTest(id: string): Promise<string> {
  return invoke<string>('plugin_test', { id });
}

export async function pluginQuery(id: string, sql: string): Promise<PluginResult> {
  return invoke<PluginResult>('plugin_query', { id, sql });
}

// ---------------------------------------------------------------- 库内查找

export async function dbSearch(
  sessionId: string,
  database: string,
  options: SearchOptions,
): Promise<SearchResult> {
  return invoke<SearchResult>('db_search', { sessionId, database, options });
}

// ---------------------------------------------------------------- 运行命令文件

export async function runSqlFile(
  sessionId: string,
  path: string,
  continueOnError: boolean,
  maxSteps?: number | null,
): Promise<RunFileResult> {
  return invoke<RunFileResult>('run_sql_file', {
    sessionId,
    path,
    continueOnError,
    maxSteps: maxSteps ?? null,
  });
}

// ---------------------------------------------------------------- 代码段

export async function snippetList(): Promise<Snippet[]> {
  return invoke<Snippet[]>('snippet_list');
}

export async function snippetSave(input: SnippetInput): Promise<Snippet> {
  return invoke<Snippet>('snippet_save', { input });
}

export async function snippetDelete(id: string): Promise<void> {
  return invoke<void>('snippet_delete', { id });
}

// ---------------------------------------------------------------- 收藏夹

export async function favoriteList(): Promise<Favorite[]> {
  return invoke<Favorite[]>('favorite_list');
}

export async function favoriteSave(input: FavoriteInput): Promise<Favorite> {
  return invoke<Favorite>('favorite_save', { input });
}

export async function favoriteDelete(id: string): Promise<void> {
  return invoke<void>('favorite_delete', { id });
}

// ---------------------------------------------------------------- 数据生成器

export async function datagenKinds(): Promise<[string, string][]> {
  return invoke<[string, string][]>('datagen_kinds');
}

export async function datagenSuggest(
  sessionId: string,
  db: string,
  table: string,
): Promise<[string, string][]> {
  return invoke<[string, string][]>('datagen_suggest', { sessionId, db, table });
}

export async function datagenPreview(spec: GenSpec): Promise<string[][]> {
  return invoke<string[][]>('datagen_preview', { spec });
}

export async function datagenInsert(
  sessionId: string,
  db: string,
  table: string,
  spec: GenSpec,
): Promise<number> {
  return invoke<number>('datagen_insert', { sessionId, db, table, spec });
}

// ---------------------------------------------------------------- 数据分析

export async function dbProfile(
  sessionId: string,
  db: string,
  table: string,
  options?: ProfileOptions,
): Promise<ProfileResult> {
  return invoke<ProfileResult>('db_profile', { sessionId, db, table, options });
}

// ---------------------------------------------------------------- 模式分析

export async function dbAnalyze(
  sessionId: string,
  db: string,
  options?: AnalysisOptions,
): Promise<AnalysisResult> {
  return invoke<AnalysisResult>('db_analyze', { sessionId, db, options });
}

// ---------------------------------------------------------------- 角色

export async function roleList(sessionId: string): Promise<RoleRow[]> {
  return invoke<RoleRow[]>('role_list', { sessionId });
}

export async function roleMembers(sessionId: string, role: string): Promise<string[]> {
  return invoke<string[]>('role_members', { sessionId, role });
}

export async function roleCreate(sessionId: string, spec: RoleSpec): Promise<void> {
  return invoke<void>('role_create', { sessionId, spec });
}

export async function roleDrop(sessionId: string, name: string): Promise<void> {
  return invoke<void>('role_drop', { sessionId, name });
}

export async function roleGrant(sessionId: string, role: string, user: string): Promise<void> {
  return invoke<void>('role_grant', { sessionId, role, user });
}

export async function roleRevoke(sessionId: string, role: string, user: string): Promise<void> {
  return invoke<void>('role_revoke', { sessionId, role, user });
}

// ---------------------------------------------------------------- 数据模型器

export async function modelList(): Promise<ModelDoc[]> {
  return invoke<ModelDoc[]>('model_list');
}

export async function modelSave(doc: ModelDoc): Promise<ModelDoc> {
  return invoke<ModelDoc>('model_save', { doc });
}

export async function modelDelete(id: string): Promise<void> {
  return invoke<void>('model_delete', { id });
}

export async function modelBuild(
  sessionId: string,
  db: string,
  kind: ModelKind,
  connId: string,
): Promise<ModelDoc> {
  return invoke<ModelDoc>('model_build', { sessionId, db, kind, connId });
}

export async function modelAutoLayout(doc: ModelDoc): Promise<ModelDoc> {
  return invoke<ModelDoc>('model_auto_layout', { doc });
}

export async function modelCompare(left: ModelDoc, right: ModelDoc): Promise<ModelDiff> {
  return invoke<ModelDiff>('model_compare', { left, right });
}

export async function modelConvert(doc: ModelDoc, target: ModelKind): Promise<ModelDoc> {
  return invoke<ModelDoc>('model_convert', { doc, target });
}

export async function modelToSql(doc: ModelDoc, dialect: string): Promise<string> {
  return invoke<string>('model_to_sql', { doc, dialect });
}

export async function modelKinds(): Promise<[string, string][]> {
  return invoke<[string, string][]>('model_kinds');
}

// ---------------------------------------------------------------- BI 工作区

export async function dashboardList(): Promise<Dashboard[]> {
  return invoke<Dashboard[]>('dashboard_list');
}

export async function dashboardSave(doc: Dashboard): Promise<Dashboard> {
  return invoke<Dashboard>('dashboard_save', { doc });
}

export async function dashboardDelete(id: string): Promise<void> {
  return invoke<void>('dashboard_delete', { id });
}

export async function dashboardDuplicate(id: string): Promise<Dashboard> {
  return invoke<Dashboard>('dashboard_duplicate', { id });
}

export async function dashboardWidgetKinds(): Promise<[string, string][]> {
  return invoke<[string, string][]>('dashboard_widget_kinds');
}

export async function dashboardPalettes(): Promise<[string, string[]][]> {
  return invoke<[string, string[]][]>('dashboard_palettes');
}

export async function dashboardAutoArrange(doc: Dashboard): Promise<Dashboard> {
  return invoke<Dashboard>('dashboard_auto_arrange', { doc });
}

export async function dashboardRunWidget(
  sessionId: string,
  sql: string,
  limit?: number,
): Promise<[string[], CellValue[][]]> {
  return invoke<[string[], CellValue[][]]>('dashboard_run_widget', { sessionId, sql, limit });
}

// ---------------------------------------------------------------- 调试器

export async function debugRoutines(sessionId: string, db: string): Promise<Routine[]> {
  return invoke<Routine[]>('debug_routines', { sessionId, db });
}

export async function debugRun(
  sessionId: string,
  db: string,
  routine: Routine,
  options?: DebugOptions,
): Promise<DebugResult> {
  return invoke<DebugResult>('debug_run', { sessionId, db, routine, options });
}

export async function debugPgStart(
  sessionId: string,
  db: string,
  routine: Routine,
  args: string[],
): Promise<PgDebugResult> {
  return invoke<PgDebugResult>('debug_pg_start', { sessionId, db, routine, args });
}

export async function debugPgStep(
  debugId: string,
  action: 'into' | 'over' | 'continue',
): Promise<PgDebugResult> {
  return invoke<PgDebugResult>('debug_pg_step', { debugId, action });
}

export async function debugPgStop(debugId: string): Promise<void> {
  return invoke<void>('debug_pg_stop', { debugId });
}

export async function debugScript(
  sessionId: string,
  db: string,
  routine: Routine,
  args: string[],
): Promise<string> {
  return invoke<string>('debug_script', { sessionId, db, routine, args });
}
