export type DbKind =
  | 'mysql'
  | 'mariadb'
  | 'postgres'
  | 'sqlite'
  | 'sqlserver'
  | 'redis'
  | 'mongodb'
  | 'gauss'
  | 'oracle'
  | 'snowflake'
  | 'dm';

export interface SshInput {
  host: string;
  port: number;
  username: string;
  auth_type: 'password' | 'key';
  password?: string | null;
  key_path?: string | null;
  passphrase?: string | null;
  /** 仅前端使用：密钥库里是否已有密钥（后端忽略该字段） */
  has_secret?: boolean;
}

export interface SshMeta {
  host: string;
  port: number;
  username: string;
  auth_type: string;
  key_path: string | null;
  has_secret: boolean;
}

export interface ConnectionRow {
  id: string;
  name: string;
  kind: DbKind;
  host: string;
  port: number;
  username: string;
  database: string | null;
  ssl: boolean;
  /** disable | prefer | require | verify-ca | verify-full */
  ssl_mode: string;
  ssl_ca: string | null;
  ssl_cert: string | null;
  ssl_key: string | null;
  charset: string | null;
  connect_timeout_secs: number | null;
  color: string | null;
  group_name: string | null;
  file: string | null;
  ssh: SshMeta | null;
  proxy: ProxyMeta | null;
  /** 使用旧版 SQL 语法（MySQL 5.7 / PostgreSQL 9.x） */
  legacy_syntax?: boolean;
  created_at: number;
}

/** SOCKS5 / HTTP CONNECT 代理（含明文密码，仅保存时出现） */
export interface ProxyInput {
  /** socks5 | http */
  kind: string;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
}

/** 返回给前端的代理元信息（不含密码） */
export interface ProxyMeta {
  kind: string;
  host: string;
  port: number;
  username: string | null;
  has_secret: boolean;
}

export interface OracleDataPumpSpec {
  mode: 'export' | 'import';
  directory: string;
  dumpfile: string;
  logfile?: string;
  schemas?: string[];
  tables?: string[];
  jobName?: string;
}

export type DebugLevel = 'none' | 'simulated' | 'serverbreakpoint';
export type CancelLevel = 'none' | 'cooperative' | 'serverkill';

export interface DriverCapabilities {
  debug: DebugLevel;
  cancel: CancelLevel;
  streaming: boolean;
  transactions: boolean;
}

export interface ConnectionInput {
  id?: string | null;
  name: string;
  kind: DbKind;
  host: string;
  port?: number | null;
  username: string;
  password?: string | null;
  database?: string | null;
  ssl: boolean;
  ssl_mode?: string | null;
  ssl_ca?: string | null;
  ssl_cert?: string | null;
  ssl_key?: string | null;
  charset?: string | null;
  connect_timeout_secs?: number | null;
  color?: string | null;
  group_name?: string | null;
  file?: string | null;
  ssh?: SshInput | null;
  proxy?: ProxyInput | null;
  /** 使用旧版 SQL 语法（MySQL 5.7 / PostgreSQL 9.x） */
  legacy_syntax?: boolean | null;
}

export interface SessionInfo {
  session_id: string;
  kind: DbKind;
  version: string;
  database: string | null;
}

export interface ColumnBrief {
  name: string;
  type: string;
  pk: boolean;
}

export interface TableSchema {
  name: string;
  /** 列名（SQL 补全用） */
  columns: string[];
  /** 列详情（ER 图用：名称 + 类型 + 是否主键） */
  details: ColumnBrief[];
}

export interface ColumnMeta {
  name: string;
  type_name: string;
  nullable: boolean;
}

export type CellValue =
  | { t: 'Null' }
  | { t: 'Int'; v: number | string }
  | { t: 'UInt'; v: number | string }
  | { t: 'Float'; v: number }
  | { t: 'Text'; v: string }
  | { t: 'Bytes'; v: { len: number; preview: string } }
  | { t: 'Date'; v: string }
  | { t: 'Time'; v: string };

export interface ExecSummary {
  rows: number;
  affected: number;
  last_insert_id: number;
  elapsed_ms: number;
  truncated: boolean;
}

export interface TableInfo {
  name: string;
  kind: string;
  rows: number | null;
  comment: string | null;
  /** 存储引擎 / 访问方法（MySQL ENGINE、PG amname、SQLite 固定 sqlite）；非表对象为 null */
  engine?: string | null;
}

export interface DistinctValues {
  values: (string | null)[];
  truncated: boolean;
}

export interface ColumnInfo {
  name: string;
  type_name: string;
  nullable: boolean;
  key: string;
  default: string | null;
  extra: string;
  comment: string | null;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}

export interface ForeignKeyInfo {
  name: string;
  table: string;
  column: string;
  ref_table: string;
  ref_column: string;
}

export type QueryEvent =
  | { event: 'started'; query_id: string; stmt_index: number; sql: string; columns: ColumnMeta[] }
  | { event: 'page'; stmt_index: number; rows: CellValue[][] }
  | { event: 'finished'; stmt_index: number; summary: ExecSummary }
  | { event: 'done'; summary: ExecSummary }
  | { event: 'error'; message: string };

export interface HistoryRow {
  id: number;
  connection_id: string;
  sql: string;
  started_at: number;
  duration_ms: number;
  row_count: number;
  success: boolean;
  error: string | null;
}

/** 数据字典向导选项 */
export interface DictOptions {
  /** 只导出这些对象；null / 不传 = 全部 */
  tables?: string[] | null;
  include_views?: boolean;
  include_indexes?: boolean;
  include_foreign_keys?: boolean;
  include_row_counts?: boolean;
  include_toc?: boolean;
  /** standard | compact | detailed */
  template?: string;
  title?: string | null;
}

/** 命令监控里的一条执行记录（内存环形缓冲，不落盘） */
export interface PubSubEvent {
  event: 'subscribed' | 'message' | 'error' | 'closed';
  channel?: string;
  payload?: string;
  message?: string;
}

/** Redis 键类型 */
export type RedisKind = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream' | 'unknown';

/** SCAN 返回的一个键 */
export interface RedisKeyMeta {
  name: string;
  kind: RedisKind;
}

export interface RedisScanPage {
  /** "0" 表示扫完了 */
  cursor: string;
  keys: RedisKeyMeta[];
  /** 当前库的键总数（DBSIZE），只在第一页返回 */
  total: number;
}

/** 单个 key 的完整内容 */
export interface RedisKeyDetail {
  key: string;
  kind: RedisKind;
  /** 剩余存活秒数：-1 永久，-2 不存在 */
  ttl: number;
  encoding: string;
  /** 元素个数（string 为字节长度） */
  size: number;
  /** 统一成 [field, value]：string→[value, 内容]，hash→[field, value]，
   *  list→[下标, 值]，set→[member, ""]，zset→[member, score]，stream→[id, "f=v"] */
  entries: [string, string][];
  truncated: boolean;
}

export interface CommandEntry {
  id: number;
  connection_id: string;
  sql: string;
  /** Unix 毫秒 */
  started_at: number;
  duration_ms: number;
  rows: number;
  affected: number;
  success: boolean;
  error: string | null;
  /** query | exec | file */
  source: string;
}

export interface DataPage {
  columns: ColumnMeta[];
  rows: CellValue[][];
  total: number | null;
  sql: string;
}

export interface RowOpResult {
  sql: string;
  affected: number;
}

export interface ColumnSpec {
  name: string;
  type_name: string;
  nullable: boolean;
  default: string | null;
  auto_increment: boolean;
  primary: boolean;
  comment: string | null;
  original_name: string | null;
  dropped: boolean;
}

export interface IndexSpec {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  dropped: boolean;
}

/** 外键定义（表设计器编辑用） */
export interface ForeignKeySpec {
  name: string;
  column: string;
  ref_table: string;
  ref_column: string;
  on_delete: string | null;
  on_update: string | null;
  dropped: boolean;
}

export interface TableSpec {
  name: string;
  columns: ColumnSpec[];
  indexes: IndexSpec[];
  foreign_keys: ForeignKeySpec[];
  comment: string | null;
  engine: string | null;
  charset: string | null;
}

export type ExportFormat = 'csv' | 'json' | 'sql' | 'markdown';

/** 单元格显示文本 */
export function cellText(c: CellValue | undefined): string {
  if (!c) return '';
  switch (c.t) {
    case 'Null':
      return 'NULL';
    case 'Int':
    case 'UInt':
    case 'Float':
      return String(c.v);
    case 'Text':
    case 'Date':
    case 'Time':
      return c.v;
    case 'Bytes':
      return `<BLOB ${c.v.len} B>`;
  }
}

/** 把用户输入的文本转成 CellValue（用于行编辑） */
export function textToCell(text: string, original: CellValue | undefined): CellValue {
  if (text === 'NULL' || text === '') {
    if (text === '' && original && original.t === 'Text') return { t: 'Text', v: '' };
    return { t: 'Null' };
  }
  if (original && (original.t === 'Int' || original.t === 'UInt' || original.t === 'Float')) {
    // 必须先 trim 再判断：Number('   ') === 0，
    // 用户只是敲了几个空格就会被静默写成 0，属于数据损坏
    const t = text.trim();
    if (t !== '') {
      if (original.t !== 'Float' && /^[+-]?\d+$/.test(t)) {
        const exact = BigInt(t);
        if (exact > Number.MAX_SAFE_INTEGER || exact < Number.MIN_SAFE_INTEGER) {
          return { t: original.t, v: exact.toString() };
        }
      }
      const n = Number(t);
      // Infinity / NaN 都不能写进 SQL 字面量；否则后端会静默变成 NULL 或序列化失败。
      if (Number.isFinite(n)) {
        if (original.t === 'Float') return { t: 'Float', v: n };
        if (Number.isSafeInteger(n)) return { t: 'Int', v: n };
      }
    }
  }
  return { t: 'Text', v: text };
}

// ---------------------------------------------------------------- 数据传输

export interface ColumnMap {
  source: string;
  target: string;
}

export type TransferMode = 'append' | 'truncate' | 'ignore';

export interface TransferSpec {
  source_session: string;
  source_sql: string;
  target_session: string;
  target_db: string;
  target_table: string;
  columns: ColumnMap[];
  mode: TransferMode;
  batch_size: number;
  page_size: number;
}

export interface TransferPreview {
  source_columns: ColumnMeta[];
  sample: CellValue[][];
  sql: string;
}

export type TransferEvent =
  | { event: 'started'; source_columns: string[]; target_columns: string[] }
  | { event: 'progress'; rows: number; elapsed_ms: number }
  | { event: 'log'; message: string }
  | { event: 'done'; rows: number; elapsed_ms: number }
  | { event: 'error'; message: string };

// ---------------------------------------------------------------- 结构同步

export interface ColumnDiff {
  action: 'add' | 'drop' | 'modify' | string;
  name: string;
  detail: string;
}

export interface TableDiff {
  name: string;
  action: 'create' | 'alter' | 'drop' | 'same';
  column_diffs: ColumnDiff[];
  index_added: string[];
  index_dropped: string[];
  fk_added: string[];
  fk_dropped: string[];
}

export interface DiffSummary {
  create: number;
  alter: number;
  drop: number;
  same: number;
  column_changes: number;
}

export interface CompareResult {
  tables: TableDiff[];
  summary: DiffSummary;
  statements: string[];
  warnings: string[];
}

export interface CompareOptions {
  include_tables?: string[] | null;
  drop_extra_tables: boolean;
  with_foreign_keys: boolean;
}

// ---------------------------------------------------------------- 执行计划

export interface PlanRow {
  depth: number;
  label: string;
  detail: string;
  cost: number | null;
  rows: number | null;
  warn: string | null;
}

export interface ExplainResult {
  kind: string;
  rows: PlanRow[];
  raw: string;
  warnings: string[];
  analyzed: boolean;
}

// ---------------------------------------------------------------- 备份 / 还原

export interface BackupOptions {
  includeStructure: boolean;
  includeData: boolean;
  batchSize: number;
  compress: boolean;
  tables: string[] | null;
}

export interface RestoreOptions {
  continueOnError: boolean;
  batchSize: number;
}

export type BackupEvent =
  | { event: 'log'; message: string }
  | { event: 'progress'; table: string; rows: number; bytes: number }
  | { event: 'done'; rows: number; bytes: number; path: string }
  | { event: 'error'; message: string };

// ---------------------------------------------------------------- 计划任务

export type TaskKind = 'backup' | 'query';

export interface Task {
  id: string;
  name: string;
  kind: TaskKind;
  connection_id: string;
  database: string;
  cron: string;
  enabled: boolean;
  output_path: string;
  include_structure: boolean;
  include_data: boolean;
  compress: boolean;
  tables: string[];
  sql: string;
  last_run: string | null;
  last_status: string | null;
  last_message: string | null;
}

export interface TaskOutcome {
  ok: boolean;
  message: string;
}

// ---------------------------------------------------------------- 导入

export interface ImportOptions {
  format: 'csv' | 'json' | 'excel';
  delimiter: string;
  hasHeader: boolean;
  skipRows: number;
  emptyAsNull: boolean;
  batchSize: number;
  truncateFirst: boolean;
  sheet?: string | null;
}

export interface ImportPreview {
  source_columns: string[];
  rows: string[][];
  total_rows: number;
  target_columns: string[];
}

export interface ImportSpec {
  sessionId: string;
  database: string;
  table: string;
  path: string;
  mapping: (string | null)[];
  options: ImportOptions;
}

export type ImportEvent =
  | { event: 'log'; message: string }
  | { event: 'progress'; rows: number; total: number }
  | { event: 'done'; rows: number }
  | { event: 'error'; message: string };

// ---------------------------------------------------------------- 服务器监控

export interface ProcessRow {
  id: string;
  user: string;
  host: string;
  database: string;
  command: string;
  time: string;
  state: string;
  info: string;
}

// ---------------------------------------------------------------- 用户 / 权限

export interface UserRow {
  name: string;
  host: string;
  is_super: boolean;
  can_login: boolean;
}

export interface UserSpec {
  name: string;
  host: string;
  password: string;
  superuser: boolean;
  canLogin: boolean;
}

export interface GrantSpec {
  name: string;
  host: string;
  privileges: string[];
  scope: string;
  withGrant: boolean;
}

// ---------------------------------------------------------------- 数据同步

export interface DataSyncOptions {
  keyColumns: string[];
  doInsert: boolean;
  doUpdate: boolean;
  doDelete: boolean;
  batchSize: number;
}

export interface SyncSample {
  key: string;
  detail: string;
}

export interface DataSyncPlan {
  source_columns: string[];
  target_columns: string[];
  common_columns: string[];
  key_columns: string[];
  inserts: number;
  updates: number;
  deletes: number;
  unchanged: number;
  source_rows: number;
  target_rows: number;
  insert_samples: SyncSample[];
  update_samples: SyncSample[];
  delete_samples: SyncSample[];
  warnings: string[];
}

export interface DataSyncPlanResult {
  plan_id: string;
  plan: DataSyncPlan;
}

export interface DataSyncResult {
  inserted: number;
  updated: number;
  deleted: number;
}

// ---------------------------------------------------------------- 插件

export interface PluginDef {
  id: string;
  name: string;
  command: string;
  test_command?: string | null;
  output: 'json' | 'csv';
  timeout_secs: number;
  csv_header: boolean;
}

export interface PluginResult {
  columns: ColumnMeta[];
  rows: CellValue[][];
  elapsed_ms: number;
  stderr: string;
}

// ---------------------------------------------------------------- 库内查找

export interface SearchHit {
  /** object | column | data | ddl | view | function | procedure | trigger | event */
  kind: string;
  db: string;
  table: string;
  column?: string;
  snippet: string;
}

export interface SearchOptions {
  keyword: string;
  inNames: boolean;
  inData: boolean;
  inDdl: boolean;
  limit: number;
  perTableLimit: number;
}

export interface SearchResult {
  hits: SearchHit[];
  truncated: boolean;
  skipped: string[];
}

// ---------------------------------------------------------------- 运行命令文件

export interface RunFileStep {
  index: number;
  sql: string;
  ok: boolean;
  affected: number;
  error: string | null;
}

export interface RunFileResult {
  total: number;
  succeeded: number;
  failed: number;
  steps: RunFileStep[];
}

// ---------------------------------------------------------------- 代码段

export interface Snippet {
  id: string;
  name: string;
  sql: string;
  group_name: string;
  shortcut: string;
  created_at: number;
}

export interface SnippetInput {
  id?: string;
  name: string;
  sql: string;
  groupName?: string;
  shortcut?: string;
}

// ---------------------------------------------------------------- 收藏夹

export interface Favorite {
  id: string;
  group_name: string;
  name: string;
  kind: string;
  conn_id: string;
  db: string;
  table: string;
  sql: string;
  created_at: number;
}

export interface FavoriteInput {
  id?: string;
  groupName?: string;
  name: string;
  kind: string;
  connId?: string;
  db?: string;
  table?: string;
  sql?: string;
}

// ---------------------------------------------------------------- 连接配置文件

/** 导入连接配置的结果摘要 */
export interface ImportSummary {
  /** 新建的连接数 */
  created: number;
  /** 因重名被自动改名的数量 */
  renamed: number;
  /** 需要用户补密码的连接名 */
  needsPassword: string[];
}

// ---------------------------------------------------------------- 数据生成器

export type GenKind =
  | 'sequence'
  | 'integer'
  | 'decimal'
  | 'date_time'
  | 'boolean'
  | 'enum'
  | 'text'
  | 'uuid'
  | 'regex'
  | 'person_name'
  | 'gender'
  | 'title'
  | 'marital_status'
  | 'phone'
  | 'email'
  | 'job_title'
  | 'social_id'
  | 'payment_method'
  | 'card_type'
  | 'card_number'
  | 'card_expiry'
  | 'company'
  | 'department'
  | 'industry'
  | 'address'
  | 'city'
  | 'region'
  | 'product_name'
  | 'product_category'
  | 'color'
  | 'size'
  | 'weight_unit'
  | 'barcode'
  | 'sku'
  | 'ip_address'
  | 'mac_address'
  | 'file_path'
  | 'file_name'
  | 'file_ext'
  | 'url'
  | 'hostname'
  | 'foreign_key'
  | 'fixed'
  | 'null';

export interface ColumnGen {
  column: string;
  kind: GenKind;
  args?: string[];
  min?: number | null;
  max?: number | null;
  nullRatio?: number;
  textLen?: number | null;
}

export interface GenSpec {
  rows: number;
  columns: ColumnGen[];
  seed?: number;
}

// ---------------------------------------------------------------- 数据分析

export interface ValueBucket {
  value: string;
  count: number;
}

export interface ColumnProfile {
  column: string;
  type_name: string;
  total: number;
  non_null: number;
  nulls: number;
  empty_strings: number;
  distinct: number;
  unique: number;
  min: string | null;
  max: string | null;
  avg: number | null;
  buckets: ValueBucket[];
  buckets_truncated: boolean;
  quality: number;
  issues: string[];
}

export interface ProfileResult {
  db: string;
  table: string;
  rows: number;
  columns: ColumnProfile[];
  quality: number;
  warnings: string[];
}

export interface ProfileOptions {
  maxBuckets?: number;
  skipDistributionAbove?: number;
}

// ---------------------------------------------------------------- 模式分析

export type Severity = 'error' | 'warning' | 'info';

export interface AnalysisIssue {
  severity: Severity;
  rule: string;
  table: string;
  target: string;
  message: string;
  suggestion: string;
}

export interface TableSummary {
  table: string;
  columns: number;
  indexes: number;
  has_pk: boolean;
  nullable_columns: number;
}

export interface AnalysisResult {
  db: string;
  tables: TableSummary[];
  issues: AnalysisIssue[];
  score: number;
  errors: number;
  warnings: number;
  infos: number;
}

export interface AnalysisOptions {
  bigTableRows?: number;
  nullableRatio?: number;
  checkNaming?: boolean;
}

// ---------------------------------------------------------------- 角色

export interface RoleRow {
  name: string;
  builtin: boolean;
  members: string[];
}

export interface RoleSpec {
  name: string;
  canLogin?: boolean;
  password?: string;
}

// ---------------------------------------------------------------- 数据模型器

export type ModelKind =
  | 'conceptual'
  | 'logical'
  | 'physical_relational'
  | 'physical_dimensional'
  | 'physical_warehouse';

export interface ModelColumn {
  name: string;
  type_name?: string;
  primary?: boolean;
  nullable?: boolean;
  comment?: string;
}

export interface ModelTable {
  name: string;
  label?: string;
  columns?: ModelColumn[];
  x?: number;
  y?: number;
  is_fact?: boolean;
  layer?: string;
  comment?: string;
}

export interface ModelRelation {
  from: string;
  from_column: string;
  to: string;
  to_column: string;
  inferred?: boolean;
  label?: string;
}

export interface ModelView {
  name: string;
  sql?: string;
  comment?: string;
}

export interface ModelFunction {
  name: string;
  kind?: string;
  body?: string;
  comment?: string;
}

export interface ModelCollection {
  name: string;
  fields?: ModelColumn[];
  comment?: string;
}

export interface ModelDoc {
  id: string;
  name: string;
  kind: ModelKind;
  conn_id?: string;
  db?: string;
  tables: ModelTable[];
  relations: ModelRelation[];
  views?: ModelView[];
  functions?: ModelFunction[];
  collections?: ModelCollection[];
  zoom?: number;
  updated_at: number;
}

export type ModelChange = 'added' | 'removed' | 'changed' | 'same';

export interface ModelDiffColumn {
  name: string;
  change: ModelChange;
  before: ModelColumn | null;
  after: ModelColumn | null;
}

export interface ModelDiffTable {
  name: string;
  change: ModelChange;
  before: ModelTable | null;
  after: ModelTable | null;
  columns: ModelDiffColumn[];
}

export interface ModelDiffRelation {
  key: string;
  change: 'added' | 'removed';
  before: ModelRelation | null;
  after: ModelRelation | null;
}

export interface ModelDiffSummary {
  tables_added: number;
  tables_removed: number;
  tables_changed: number;
  tables_same: number;
  columns_added: number;
  columns_removed: number;
  columns_changed: number;
  relations_added: number;
  relations_removed: number;
}

export interface ModelDiff {
  left: string;
  right: string;
  tables: ModelDiffTable[];
  relations: ModelDiffRelation[];
  summary: ModelDiffSummary;
}

// ---------------------------------------------------------------- BI 工作区

export type WidgetKind =
  | 'bar'
  | 'stacked_bar'
  | 'horizontal_bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'donut'
  | 'scatter'
  | 'radar'
  | 'funnel'
  | 'gauge'
  | 'table'
  | 'kpi'
  | 'text'
  | 'waterfall'
  | 'hurricane'
  | 'combo'
  | 'heatmap'
  | 'treemap'
  | 'pivot'
  | 'image'
  | 'shape';

export type RefreshMode = 'manual' | 'on_open' | 'interval';

export interface Widget {
  id: string;
  title: string;
  kind: WidgetKind;
  sql?: string;
  conn_id?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  palette?: string;
  text?: string;
  prefix?: string;
  suffix?: string;
  date_format?: string;
  show_legend?: boolean;
  show_grid?: boolean;
  image?: string;
  shape?: string;
  page?: number;
}

export interface DashboardControl {
  name: string;
  label?: string;
  kind?: 'text' | 'number' | 'date' | 'select';
  default?: string;
  options?: string[];
}

export interface Dashboard {
  id: string;
  name: string;
  description?: string;
  widgets: Widget[];
  refresh?: RefreshMode;
  interval_secs?: number;
  theme?: string;
  pages?: string[];
  controls?: DashboardControl[];
  updated_at: number;
}

// ---------------------------------------------------------------- 调试器

export interface RoutineParam {
  name: string;
  type_name: string;
  mode?: string;
  ordinal?: number;
}

export interface Routine {
  name: string;
  /** 所属 schema（MySQL 是库名，PG/SQL Server 是 schema 名） */
  schema?: string;
  kind: string;
  params?: RoutineParam[];
  returns?: string;
  body?: string;
  comment?: string;
}

export interface DebugStep {
  index: number;
  sql: string;
  ok: boolean;
  error?: string;
  affected?: number;
  rows?: CellValue[][];
  columns?: string[];
  elapsed_ms?: number;
}

export interface DebugResult {
  routine: string;
  call_sql: string;
  steps: DebugStep[];
  rolled_back: boolean;
  /** 是否真的在事务里执行（false = 没有回滚保护） */
  in_transaction?: boolean;
  /** 是否是「模拟执行过程体」（没发 CALL，参数未绑定） */
  simulated?: boolean;
  error?: string;
}

export interface DebugOptions {
  args?: string[];
  execute?: boolean;
  rollback?: boolean;
  /** 模拟执行过程体（不发 CALL）。和 CALL 互斥，否则过程体会跑两遍 */
  stepBody?: boolean;
}

export interface PgDebugFrame {
  level: number;
  target: string;
  func: string;
  line: number;
  args: string;
}

export interface PgDebugVar {
  name: string;
  class: string;
  value: string;
  type_name: string;
  is_const: boolean;
}

export interface PgDebugResult {
  debug_id: string;
  available: boolean;
  session_id: number;
  function_oid: string;
  frames: PgDebugFrame[];
  variables: PgDebugVar[];
  source: string;
  finished: boolean;
  aborted: boolean;
  error: string;
  /** 函数正常结束时的返回值 */
  result?: string | null;
}

// ---------------------------------------------------------------- AI 助手

export interface AiConfig {
  /** openai | anthropic | ollama（其余服务商都走 openai 兼容协议） */
  provider: string;
  base_url: string;
  model: string;
  max_tokens: number;
  temperature: number;
  /** 只读：密钥库里有没有 key（后端不返回 key 本身） */
  has_key: boolean;
}

export interface AiConfigInput {
  provider: string;
  base_url: string;
  model: string;
  max_tokens?: number | null;
  temperature?: number | null;
  /** 明文 key；空串 = 保留原 key */
  api_key?: string | null;
  /** 显式清除已保存的 key */
  clear_key?: boolean;
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiContext {
  kind?: string;
  database?: string;
  /** [表名, 列名数组] */
  schema?: [string, string[]][];
  sql?: string;
  error?: string;
}

export interface AiReply {
  text: string;
  model: string;
  elapsed_ms: number;
  usage: [number, number] | null;
}

/** [id, 显示名, 默认地址] */
export type AiProviderPreset = [string, string, string];
