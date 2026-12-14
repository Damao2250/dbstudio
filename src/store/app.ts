import { create } from 'zustand';
import {
  api,
  favoriteDelete,
  favoriteList,
  favoriteSave,
  logClient,
  queryParamsApply,
  queryParamsScan,
} from '../lib/api';
import { cellText, textToCell } from '../lib/types';
import { mergeFilter } from '../lib/filter';
import { confirmDialog, queryParamsDialog } from '../lib/ui';
import { compileFilters } from '../lib/colFilter';
import type { ColFilter } from '../lib/colFilter';
import { compileAdv } from '../lib/advFilter';
import type { AdvGroup } from '../lib/advFilter';
import {
  applySettings,
  loadSettings,
  normalizeSettings,
  saveSettings,
  type Settings,
} from '../lib/settings';
import type {
  CellValue,
  ColumnInfo,
  ColumnMeta,
  ConnectionRow,
  ExecSummary,
  ExportFormat,
  Favorite,
  FavoriteInput,
  ForeignKeyInfo,
  SessionInfo,
  TableInfo,
} from '../lib/types';

export type TabKind = 'query' | 'data' | 'ddl' | 'er' | 'plan' | 'redis';

export interface ResultSet {
  stmtIndex: number;
  sql: string;
  columns: ColumnMeta[];
  /** 原地追加，避免每页复制整个数组 */
  rows: CellValue[][];
  summary?: ExecSummary;
  done: boolean;
}

export interface DataState {
  columns: ColumnMeta[];
  rows: CellValue[][];
  total: number | null;
  sql: string;
  limit: number;
  offset: number;
  orderBy: string;
  filter: string;
  /** 列头筛选行：列名 -> 条件文本（旧格式，保留兼容） */
  colFilters: Record<string, string>;
  /** 结构化列筛选（列头漏斗菜单产出） */
  filters: ColFilter[];
  /** 高级筛选（AND/OR 嵌套） */
  advFilter?: AdvGroup | null;
  pk: string[];
  loading: boolean;
}

export interface ErNode {
  name: string;
  x: number;
  y: number;
  /** 列详情（名称 + 类型 + 是否主键），ER 图渲染用 */
  columns: { name: string; type: string; pk: boolean }[];
}
export interface ErEdge {
  from: string;
  to: string;
  label: string;
}

export interface Tab {
  id: string;
  kind: TabKind;
  title: string;
  /** 这个标签属于哪个连接（多连接并行时用来定位会话） */
  connId?: string;
  sql: string;
  resultSets: ResultSet[];
  activeSet: number;
  db?: string;
  table?: string;
  data?: DataState;
  ddl?: string;
  er?: { nodes: ErNode[]; edges: ErEdge[] };
  plan?: import('../lib/types').ExplainResult;
  running: boolean;
  queryId: string | null;
  preparingQuery?: boolean;
  status: string;
  error: string | null;
  /** 上次保存到文件时的 SQL；与 sql 不同即视为「未保存」 */
  savedSql?: string;
  /** 上次操作耗时（ms），状态栏展示 */
  elapsedMs?: number;
}

/** 一个连接的对象树状态（多连接并行时各自独立） */
export interface TreeState {
  databases: string[];
  tablesByDb: Record<string, TableInfo[]>;
  columnsByTable: Record<string, ColumnInfo[]>;
  expandedDbs: string[];
  expandedTables: string[];
}

export const EMPTY_TREE: TreeState = {
  databases: [],
  tablesByDb: {},
  columnsByTable: {},
  expandedDbs: [],
  expandedTables: [],
};

interface AppStore {
  connections: ConnectionRow[];

  /** 已建立的会话：连接 id -> 会话。多连接可同时保持 */
  sessions: Record<string, SessionInfo>;
  /** 当前活动连接 id（侧栏树、状态栏、新标签都跟着它） */
  activeConnId: string | null;
  /** 正在连接中的连接 id（支持并行连接多个） */
  connectingIds: string[];

  /** 活动连接的会话（= sessions[activeConnId]，保留给大量调用点用） */
  session: SessionInfo | null;
  connecting: boolean;

  /** 活动连接的树状态（= treeByConn[activeConnId] 的镜像，给 UI 直接读） */
  databases: string[];
  tablesByDb: Record<string, TableInfo[]>;
  columnsByTable: Record<string, ColumnInfo[]>;
  expandedDbs: string[];
  expandedTables: string[];

  /** 每个连接独立的树状态，切换连接时用来恢复 */
  treeByConn: Record<string, TreeState>;

  /** 信息窗格当前显示的对象（null = 隐藏） */
  infoTarget: { db: string; table: string } | null;
  setInfoTarget: (t: { db: string; table: string } | null) => void;
  /** 信息窗格是否展开 */
  infoOpen: boolean;
  setInfoOpen: (v: boolean) => void;

  /** 库内查找对话框 */
  findOpen: boolean;
  setFindOpen: (v: boolean) => void;
  /** 代码段对话框 */
  snippetOpen: boolean;
  setSnippetOpen: (v: boolean) => void;
  /** 运行 SQL 文件对话框 */
  runFileOpen: boolean;
  setRunFileOpen: (v: boolean) => void;

  /** 数据生成器：目标表 */
  datagenTarget: { db: string; table: string } | null;
  setDatagenTarget: (t: { db: string; table: string } | null) => void;
  /** 数据分析：目标表 */
  profileTarget: { db: string; table: string } | null;
  setProfileTarget: (t: { db: string; table: string } | null) => void;
  /** 模式分析：目标库 */
  analyzeDb: string | null;
  setAnalyzeDb: (db: string | null) => void;
  /** 角色管理对话框 */
  roleOpen: boolean;
  setRoleOpen: (v: boolean) => void;

  /** 数据模型器 */
  modelOpen: boolean;
  setModelOpen: (v: boolean) => void;
  /** BI 工作区 */
  dashboardOpen: boolean;
  setDashboardOpen: (v: boolean) => void;
  /** 调试器：目标库 */
  debugDb: string | null;
  setDebugDb: (db: string | null) => void;

  tabs: Tab[];
  activeTabId: string | null;
  version: number;

  /** SQL 补全用的 schema 缓存：连接 id -> db -> { 表名 -> 列名[] } */
  schemaCacheByConn: Record<string, Record<string, Record<string, string[]>>>;
  /** 活动连接的 schema 缓存（镜像） */
  schemaCache: Record<string, Record<string, string[]>>;
  loadSchema: (db: string, connId?: string | null) => Promise<void>;

  backupOpen: boolean;
  setBackupOpen: (v: boolean) => void;

  scheduleOpen: boolean;
  setScheduleOpen: (v: boolean) => void;

  shortcutsOpen: boolean;
  setShortcutsOpen: (v: boolean) => void;

  /** 工具 → 选项 */
  optionsOpen: boolean;
  setOptionsOpen: (v: boolean) => void;

  /** 追踪日志查看器 */
  logOpen: boolean;
  setLogOpen: (v: boolean) => void;

  /** AI 助手 */
  aiOpen: boolean;
  /** 打开 AI 助手时带上的上下文（当前 SQL / 报错 / 库） */
  aiContext: import('../lib/types').AiContext | null;
  setAiOpen: (v: boolean, ctx?: import('../lib/types').AiContext | null) => void;

  pluginOpen: boolean;
  setPluginOpen: (v: boolean) => void;

  qbOpen: boolean;
  setQbOpen: (v: boolean) => void;

  /** MongoDB 可视化查询 / 聚合构建器 */
  mongoQbOpen: boolean;
  setMongoQbOpen: (v: boolean) => void;

  dataSyncOpen: boolean;
  setDataSyncOpen: (v: boolean) => void;

  usersOpen: boolean;
  setUsersOpen: (v: boolean) => void;

  dictOpen: boolean;
  setDictOpen: (v: boolean) => void;

  monitorOpen: boolean;
  setMonitorOpen: (v: boolean) => void;

  /** 命令监控（实时 SQL 执行记录） */
  commandMonitorOpen: boolean;
  /** Redis Pub/Sub 订阅面板 */
  pubsubOpen: boolean;
  /** MongoDB 导入 / 导出对话框 */
  mongoTransferOpen: 'import' | 'export' | 'dump' | 'restore' | null;
  setCommandMonitorOpen: (v: boolean) => void;
  setPubsubOpen: (v: boolean) => void;
  setMongoTransferOpen: (v: 'import' | 'export' | 'dump' | 'restore' | null) => void;

  importOpen: boolean;
  importTarget: { db: string; table: string } | null;
  setImportOpen: (v: boolean, target?: { db: string; table: string } | null) => void;

  /** 用户设置（工具 → 选项），持久化到 localStorage */
  settings: Settings;
  setSettings: (patch: Partial<Settings>) => void;
  /** 专注模式开关（= settings.focusMode，单独给一个动作方便绑快捷键） */
  toggleFocusMode: () => void;

  /** 主题：dark | light | system */
  theme: 'dark' | 'light' | 'system';
  /** system 解析后的实际主题，供 CodeMirror 等需要布尔值的地方用 */
  resolvedTheme: 'dark' | 'light';
  setTheme: (t: 'dark' | 'light' | 'system') => void;
  setResolvedTheme: (t: 'dark' | 'light') => void;

  newConnectionOpen: boolean;
  /** 从 URI 解析出来的连接草稿（打开新建连接对话框并预填） */
  connDraft: import('../lib/types').ConnectionInput | null;
  setConnDraft: (v: import('../lib/types').ConnectionInput | null) => void;
  historyOpen: boolean;
  transferOpen: boolean;
  transferSource: { db: string; table: string } | null;
  schemaSyncOpen: boolean;
  setSchemaSyncOpen: (v: boolean) => void;
  setNewConnectionOpen: (v: boolean) => void;
  setHistoryOpen: (v: boolean) => void;
  setTransferOpen: (v: boolean, src?: { db: string; table: string } | null) => void;

  // 收藏夹 / 虚拟组（对应 Navicat 的「收藏夹」+「虚拟组」）
  favorites: Favorite[];
  loadFavorites: () => Promise<void>;
  addFavorite: (input: FavoriteInput) => Promise<void>;
  removeFavorite: (id: string) => Promise<void>;
  /** 重命名 / 移动到别的虚拟组 */
  updateFavorite: (fav: Favorite, patch: { name?: string; groupName?: string }) => Promise<void>;

  status: string;
  error: string | null;

  // 连接
  loadConnections: () => Promise<void>;
  /** 页面重载后把后端还活着的会话认领回来（避免「界面未连接、点连接又报已存在」） */
  adoptSessions: () => Promise<void>;
  connect: (id: string) => Promise<void>;
  /** 断开某个连接；不传则断开当前活动连接 */
  disconnect: (id?: string) => Promise<void>;
  /** 切换活动连接（不重新连接，树状态原样恢复） */
  setActiveConn: (id: string) => void;
  /** 某个连接是否已连上 */
  isConnected: (id: string) => boolean;
  loadDatabases: () => Promise<void>;
  toggleDb: (db: string) => Promise<void>;
  /** 幂等展开（已展开时什么也不做），供自动展开等场景使用 */
  expandDb: (db: string) => Promise<void>;
  refreshTables: (db: string) => Promise<void>;
  /**
   * 懒加载表空间（MySQL 的 INNODB_TABLESPACES 在大库上要十几秒，
   * 所以不随对象树首屏加载，只在用户点「表空间」筛选时调）。
   */
  loadTablespaces: (db: string) => Promise<void>;
  toggleTable: (db: string, table: string) => Promise<void>;
  /** 折叠当前连接的所有节点（必须走 store，否则 treeByConn 不同步） */
  collapseAll: () => void;

  // tab
  openQueryTab: (sql?: string, title?: string) => void;
  openDataTab: (db: string, table: string) => Promise<void>;
  openDdlTab: (db: string, table: string) => Promise<void>;
  openObjectDdlTab: (db: string, name: string, kind: string) => Promise<void>;
  openErTab: (db: string, connId?: string | null) => Promise<void>;
  /** Redis 工作台：键列表 + 键详情。同一连接同一库只开一个，key 为选中项 */
  openRedisTab: (db: string, key?: string) => void;
  openPlanTab: (sql: string, analyze?: boolean, connId?: string | null) => Promise<void>;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeTabsToRight: (id: string) => void;
  closeAllTabs: () => void;
  moveTab: (from: number, to: number) => void;
  /** 当前网格选中的行数（状态栏展示） */
  gridSelCount: number;
  setGridSelCount: (n: number) => void;

  /** 最近关闭的标签（Ctrl+Shift+T 重开） */
  closedTabs: Tab[];
  reopenTab: (t: Tab) => void;
  setActiveTab: (id: string) => void;
  patchTab: (id: string, patch: Partial<Tab>) => void;
  setTabSql: (id: string, sql: string) => void;
  /** 标记标签已保存（Ctrl+S 成功后调用） */
  markTabSaved: (id: string) => void;
  setActiveSet: (id: string, i: number) => void;

  // 查询
  runTab: (id: string, sqlOverride?: string) => Promise<void>;
  cancelTab: (id: string) => Promise<void>;

  // 数据浏览
  loadData: (id: string, patch?: Partial<DataState> & { withTotal?: boolean }) => Promise<void>;
  setColFilter: (id: string, column: string, value: string) => void;
  /** 应用/清除某列的结构化筛选（filter=null 表示清除该列） */
  setColumnFilter: (id: string, column: string, filter: ColFilter | null) => void;
  /** 按列名移除结构化筛选 */
  removeColumnFilter: (id: string, column: string) => void;
  /** 清除全部结构化筛选 */
  clearColumnFilters: (id: string) => void;
  /** 设置高级筛选（null = 清除） */
  setAdvFilter: (id: string, g: AdvGroup | null) => void;
  updateCell: (id: string, rowIdx: number, colIdx: number, text: string) => Promise<void>;
  pasteCells: (id: string, cells: { row: number; col: number; text: string }[]) => Promise<void>;
  deleteRow: (id: string, rowIdx: number) => Promise<void>;
  deleteRows: (id: string, rowIdxs: number[]) => Promise<void>;
  insertRow: (id: string, values: Record<string, string>) => Promise<void>;

  // 导出
  exportTab: (id: string, path: string, format: ExportFormat) => Promise<void>;

  clearError: () => void;
}

/**
 * 把新标签插到「同连接最后一个标签」后面。
 *
 * Navicat 的习惯是同一连接的标签聚在一起，切连接时不用在标签栏里来回找。
 * 没有同连接标签、或标签本身不属于任何连接时，追加到末尾。
 */
export function insertGrouped(tabs: Tab[], tab: Tab): Tab[] {
  if (!tab.connId) return [...tabs, tab];
  let last = -1;
  for (let i = 0; i < tabs.length; i++) {
    if (tabs[i].connId === tab.connId) last = i;
  }
  if (last < 0) return [...tabs, tab];
  const next = tabs.slice();
  next.splice(last + 1, 0, tab);
  return next;
}

/** 有未保存改动的查询标签 */
export function dirtyQueryTabs(tabs: Tab[]): Tab[] {
  return tabs.filter(
    (t) => t.kind === 'query' && t.sql.trim() !== '' && t.sql !== (t.savedSql ?? ''),
  );
}

let seq = 0;
const newId = () => `tab-${++seq}-${Date.now().toString(36)}`;

/** 每个数据标签的请求序号，用于丢弃过期响应（避免快速翻页/排序时结果错乱） */
const dataSeq = new Map<string, number>();
const pastePending = new Set<string>();

function editedValue(text: string, original: CellValue): CellValue {
  if (original.t === 'Bytes') throw new Error('二进制预览不可直接写回');
  const value = textToCell(text, original);
  if ((original.t === 'Int' || original.t === 'UInt') && value.t !== 'Null') {
    if (!/^[+-]?\d+$/.test(text.trim())) throw new Error('请输入完整的十进制整数');
    const n = BigInt(text.trim());
    if (original.t === 'UInt' ? n < 0n || n >= (1n << 64n) : n < -(1n << 63n) || n >= (1n << 63n)) {
      throw new Error('整数超出字段范围');
    }
  }
  return value;
}

function rowKey(data: DataState, rowIdx: number): [string, CellValue][] {
  const row = data.rows[rowIdx];
  if (!data.pk.length || new Set(data.pk).size !== data.pk.length) {
    throw new Error('该表没有主键或主键定义不完整');
  }
  return data.pk.map((name) => {
    const i = data.columns.findIndex((c) => c.name === name);
    const v = row?.[i];
    if (!v || v.t === 'Null' || v.t === 'Bytes' ||
        ((v.t === 'Int' || v.t === 'UInt') && typeof v.v === 'number' && !Number.isSafeInteger(v.v))) {
      throw new Error(`第 ${rowIdx + 1} 行主键 ${name} 无法精确定位，请刷新后重试`);
    }
    return [name, v];
  });
}

const errStr = (e: unknown) => (typeof e === 'string' ? e : String(e));

/** 选项 → 高级 → 输出调试日志：只在前端开关打开时写后端 tracing 文件 */
const debugLog = (
  get: () => AppStore,
  level: 'info' | 'warn' | 'error' | 'debug',
  message: string,
) => {
  if (!get().settings.debugLog) return;
  void logClient(level, message).catch(() => {});
};

/** 取某个连接的会话；不传 connId 就用当前活动连接 */
const sessionOf = (st: { sessions: Record<string, SessionInfo>; activeConnId: string | null }, connId?: string | null) => {
  const id = connId ?? st.activeConnId;
  return id ? (st.sessions[id] ?? null) : null;
};

/** 顶层树字段就是活动连接的镜像，这里把它们打包成一份 */
const treeOf = (st: TreeState): TreeState => ({
  databases: st.databases,
  tablesByDb: st.tablesByDb,
  columnsByTable: st.columnsByTable,
  expandedDbs: st.expandedDbs,
  expandedTables: st.expandedTables,
});

/**
 * 更新指定连接的树状态。
 *
 * 异步请求回来时用户可能已经切到别的连接：这时只写 treeByConn，
 * 绝不能把旧连接的数据盖到当前活动连接的顶层字段上。
 */
const withTreeFor = (
  st: { activeConnId: string | null; treeByConn: Record<string, TreeState> } & TreeState,
  connId: string | null,
  patch: Partial<TreeState>,
) => {
  const prev = connId ? (st.treeByConn[connId] ?? EMPTY_TREE) : treeOf(st);
  const next = { ...prev, ...patch };
  const treeByConn = connId ? { ...st.treeByConn, [connId]: next } : st.treeByConn;
  return st.activeConnId === connId
    ? { ...next, treeByConn }
    : { treeByConn };
};

/**
 * 更新当前活动连接的树状态：同时写顶层（UI 直接读）和 treeByConn（切换连接时恢复）。
 * 所有改树的动作都必须走这里，否则切回来状态就丢了。
 */
const withTree = (
  st: { activeConnId: string | null; treeByConn: Record<string, TreeState> } & TreeState,
  patch: Partial<TreeState>,
) => withTreeFor(st, st.activeConnId, patch);

/**
 * 拉取某个库的表列表并写进对象树。
 *
 * toggleDb / expandDb / refreshTables 三处原本各抄了一遍这段（16 行 × 3），
 * 差别只在 refreshTables 要强制刷新、前两个命中缓存就跳过。
 */
async function loadTablesIntoTree(
  get: () => AppStore,
  set: (fn: ((s0: AppStore) => Partial<AppStore>) | Partial<AppStore>) => void,
  db: string,
  skipIfCached: boolean,
): Promise<void> {
  const st = get();
  const s = sessionOf(st);
  const connId = st.activeConnId;
  if (!s) return;
  if (skipIfCached && st.tablesByDb[db]) return;
  try {
    const list = await api.metaTables(s.session_id, db);
    const tables = Array.isArray(list) ? list : [];
    set((s0) =>
      withTreeFor(s0, connId, {
        tablesByDb: { ...(connId ? (s0.treeByConn[connId]?.tablesByDb ?? {}) : s0.tablesByDb), [db]: tables },
      }),
    );
  } catch (e) {
    set({ error: errStr(e) });
  }
}

export const useApp = create<AppStore>((set, get) => ({
  connections: [],
  sessions: {},
  activeConnId: null,
  connectingIds: [],
  session: null,
  connecting: false,

  databases: [],
  tablesByDb: {},
  columnsByTable: {},
  expandedDbs: [],
  expandedTables: [],
  treeByConn: {},
  infoTarget: null,
  infoOpen: false,
  setInfoTarget: (t) => set({ infoTarget: t, infoOpen: t !== null }),
  setInfoOpen: (v) => set({ infoOpen: v }),
  findOpen: false,
  setFindOpen: (v) => set({ findOpen: v }),
  snippetOpen: false,
  setSnippetOpen: (v) => set({ snippetOpen: v }),
  runFileOpen: false,
  setRunFileOpen: (v) => set({ runFileOpen: v }),
  datagenTarget: null,
  setDatagenTarget: (t) => set({ datagenTarget: t }),
  profileTarget: null,
  setProfileTarget: (t) => set({ profileTarget: t }),
  analyzeDb: null,
  setAnalyzeDb: (db) => set({ analyzeDb: db }),
  roleOpen: false,
  setRoleOpen: (v) => set({ roleOpen: v }),
  modelOpen: false,
  setModelOpen: (v) => set({ modelOpen: v }),
  dashboardOpen: false,
  setDashboardOpen: (v) => set({ dashboardOpen: v }),
  debugDb: null,
  setDebugDb: (db) => set({ debugDb: db }),
  schemaCacheByConn: {},

  tabs: [],
  activeTabId: null,
  closedTabs: [],
  gridSelCount: 0,
  setGridSelCount: (n) => set({ gridSelCount: n }),
  version: 0,

  backupOpen: false,
  setBackupOpen: (v) => set({ backupOpen: v }),

  scheduleOpen: false,
  setScheduleOpen: (v) => set({ scheduleOpen: v }),

  shortcutsOpen: false,
  setShortcutsOpen: (v) => set({ shortcutsOpen: v }),

  optionsOpen: false,
  setOptionsOpen: (v) => set({ optionsOpen: v }),

  logOpen: false,
  setLogOpen: (v) => set({ logOpen: v }),

  aiOpen: false,
  aiContext: null,
  setAiOpen: (v, ctx) => set({ aiOpen: v, aiContext: ctx ?? (v ? get().aiContext : null) }),

  pluginOpen: false,
  setPluginOpen: (v) => set({ pluginOpen: v }),

  qbOpen: false,
  setQbOpen: (v) => set({ qbOpen: v }),

  mongoQbOpen: false,
  setMongoQbOpen: (v) => set({ mongoQbOpen: v }),

  dataSyncOpen: false,
  setDataSyncOpen: (v) => set({ dataSyncOpen: v }),

  usersOpen: false,
  setUsersOpen: (v) => set({ usersOpen: v }),

  dictOpen: false,
  setDictOpen: (v) => set({ dictOpen: v }),

  monitorOpen: false,
  setMonitorOpen: (v) => set({ monitorOpen: v }),

  commandMonitorOpen: false,
  setCommandMonitorOpen: (v) => set({ commandMonitorOpen: v }),
  pubsubOpen: false,
  setPubsubOpen: (v) => set({ pubsubOpen: v }),
  mongoTransferOpen: null,
  setMongoTransferOpen: (v) => set({ mongoTransferOpen: v }),

  importOpen: false,
  importTarget: null,
  setImportOpen: (v, target) =>
    set({ importOpen: v, importTarget: target ?? (v ? get().importTarget : null) }),

  settings: loadSettings(),
  setSettings: (patch) => {
    const next = normalizeSettings({ ...get().settings, ...patch });
    saveSettings(next);
    applySettings(next);
    set({ settings: next });
  },
  toggleFocusMode: () => get().setSettings({ focusMode: !get().settings.focusMode }),

  theme: (localStorage.getItem('dbstudio.theme') as 'dark' | 'light' | 'system') ?? 'system',
  resolvedTheme: 'dark',
  setTheme: (t) => {
    localStorage.setItem('dbstudio.theme', t);
    set({ theme: t });
  },
  setResolvedTheme: (t) => {
    if (get().resolvedTheme !== t) set({ resolvedTheme: t });
  },

  schemaCache: {},
  loadSchema: async (db, connId) => {
    const st = get();
    const targetConn = connId ?? st.activeConnId;
    const s = sessionOf(st, targetConn);
    if (!s || !db) return;
    if ((st.schemaCacheByConn[targetConn ?? ''] ?? {})[db]) return;
    try {
      const tables = await api.schemaSnapshot(s.session_id, db);
      const map: Record<string, string[]> = {};
      for (const t of tables) map[t.name] = t.columns;
      set((s0) => {
        // 请求回来时用户可能已经切到别的连接了，写回原连接
        const cache = { ...(s0.schemaCacheByConn[targetConn ?? ''] ?? {}), [db]: map };
        const schemaCacheByConn = { ...s0.schemaCacheByConn, [targetConn ?? '']: cache };
        return {
          schemaCacheByConn,
          schemaCache: s0.activeConnId === targetConn ? cache : s0.schemaCache,
        };
      });
    } catch {
      // 补全失败不影响主流程
    }
  },

  newConnectionOpen: false,
  connDraft: null,
  setConnDraft: (v) => set({ connDraft: v, newConnectionOpen: v !== null }),
  historyOpen: false,
  transferOpen: false,
  transferSource: null,
  schemaSyncOpen: false,
  setSchemaSyncOpen: (v) => set({ schemaSyncOpen: v }),
  setNewConnectionOpen: (v) =>
    set({ newConnectionOpen: v, connDraft: v ? get().connDraft : null }),
  setHistoryOpen: (v) => set({ historyOpen: v }),
  setTransferOpen: (v, src) => set({ transferOpen: v, transferSource: src ?? null }),

  favorites: [],
  loadFavorites: async () => {
    try {
      const list = await favoriteList();
      set({ favorites: Array.isArray(list) ? list : [] });
    } catch (e) {
      set({ error: errStr(e) });
    }
  },
  addFavorite: async (input) => {
    try {
      await favoriteSave(input);
      await get().loadFavorites();
      set({ status: `已收藏：${input.name}` });
    } catch (e) {
      set({ error: errStr(e) });
    }
  },
  removeFavorite: async (id) => {
    try {
      await favoriteDelete(id);
      await get().loadFavorites();
    } catch (e) {
      set({ error: errStr(e) });
    }
  },
  updateFavorite: async (fav, patch) => {
    try {
      await favoriteSave({
        id: fav.id,
        name: patch.name ?? fav.name,
        groupName: patch.groupName ?? fav.group_name,
        kind: fav.kind,
        connId: fav.conn_id,
        db: fav.db,
        table: fav.table,
        sql: fav.sql,
      });
      await get().loadFavorites();
    } catch (e) {
      set({ error: errStr(e) });
    }
  },

  status: '未连接',
  error: null,

  clearError: () => set({ error: null }),

  // ------------------------------------------------------------ 连接

  loadConnections: async () => {
    try {
      // 后端异常返回 null 时不能把 connections 置成 null，
      // 否则所有 `connections.map(...)` 的组件会整片崩掉
      const list = await api.connectionsList();
      set({ connections: Array.isArray(list) ? list : [] });
    } catch (e) {
      set({ error: errStr(e) });
    }
  },

  adoptSessions: async () => {
    try {
      const ids = await api.sessionList();
      if (!Array.isArray(ids) || ids.length === 0) return;
      const found: Record<string, SessionInfo> = {};
      for (const id of ids) {
        if (get().sessions[id]) continue;
        try {
          // session_open 现在是幂等的：已存在就返回现有会话
          found[id] = await api.sessionOpen(id);
        } catch {
          /* 单个会话认领失败不影响其他 */
        }
      }
      const entries = Object.entries(found);
      if (entries.length === 0) return;
      set((s0) => {
        const sessions = { ...s0.sessions, ...found };
        const activeConnId =
          s0.activeConnId && sessions[s0.activeConnId]
            ? s0.activeConnId
            : (entries[0][0] ?? s0.activeConnId);
        const tree = activeConnId ? (s0.treeByConn[activeConnId] ?? EMPTY_TREE) : EMPTY_TREE;
        return {
          sessions,
          activeConnId,
          session: activeConnId ? (sessions[activeConnId] ?? null) : null,
          ...tree,
          status: `已连接 ${sessions[activeConnId]?.version ?? ''}`.trim(),
        };
      });
      await get().loadDatabases();
    } catch {
      /* 认领失败就当没连过，用户手动连即可 */
    }
  },

  connect: async (id) => {
    const st = get();
    // 已经连上就直接切过去，不重连
    if (st.sessions[id]) {
      get().setActiveConn(id);
      return;
    }
    // 同一个连接正在连，别重复发请求
    if (st.connectingIds.includes(id)) return;

    set((s0) => ({
      connectingIds: [...s0.connectingIds, id],
      connecting: true,
      error: null,
      status: '连接中…',
    }));
    try {
      const session = await api.sessionOpen(id);
      set((s0) => ({
        sessions: { ...s0.sessions, [id]: session },
        connectingIds: s0.connectingIds.filter((x) => x !== id),
        connecting: s0.connectingIds.filter((x) => x !== id).length > 0,
      }));
      debugLog(get, 'info', `连接成功：${id}`);
      // 连上后切过去（多连接并行时，最后连的那个成为活动连接）
      get().setActiveConn(id);
      await get().loadDatabases();
      // 对齐 Navicat：连上后自动展开默认库，否则用户会以为「连上了但什么都没有」
      const def = session.database;
      if (def && get().databases.includes(def)) {
        await get().expandDb(def);
      }
    } catch (e) {
      debugLog(get, 'error', `连接失败：${id} ${errStr(e)}`);
      set((s0) => {
        const rest = s0.connectingIds.filter((x) => x !== id);
        return {
          connectingIds: rest,
          connecting: rest.length > 0,
          error: errStr(e),
          status: '连接失败',
        };
      });
    }
  },

  disconnect: async (id) => {
    const st = get();
    const target = id ?? st.activeConnId;
    if (!target) return;
    const s = st.sessions[target];
    if (s) {
      // 先取消这个连接上还在跑的查询，否则关会话时后端可能卡住
      const running = st.tabs.filter((t) => t.connId === target && t.running && t.queryId);
      await Promise.all(
        running.map((t) => api.queryCancel(s.session_id, t.queryId!).catch(() => {})),
      );
      await api.sessionClose(s.session_id).catch(() => {});
      debugLog(get, 'info', `断开连接：${target}`);
    }

    set((s0) => {
      const sessions = { ...s0.sessions };
      delete sessions[target];
      const treeByConn = { ...s0.treeByConn };
      delete treeByConn[target];
      const cacheByConn = { ...s0.schemaCacheByConn };
      delete cacheByConn[target];

      // 属于这个连接的标签一起关掉（会话没了，标签也执行不了）
      const tabs = s0.tabs.filter((t) => t.connId !== target);
      const stillActive = tabs.some((t) => t.id === s0.activeTabId);

      // 断的是活动连接就切到剩下的任意一个已连接连接
      const rest = Object.keys(sessions);
      const activeConnId = s0.activeConnId === target ? (rest[0] ?? null) : s0.activeConnId;
      const session = activeConnId ? (sessions[activeConnId] ?? null) : null;
      const tree = activeConnId ? (treeByConn[activeConnId] ?? EMPTY_TREE) : EMPTY_TREE;

      return {
        sessions,
        treeByConn,
        schemaCacheByConn: cacheByConn,
        tabs,
        activeTabId: stillActive ? s0.activeTabId : (tabs[0]?.id ?? null),
        activeConnId,
        session,
        ...tree,
        schemaCache: activeConnId ? (cacheByConn[activeConnId] ?? {}) : {},
        status: session ? `已连接 ${session.version}` : '未连接',
      };
    });
    // 活动标签可能属于另一个连接；让连接上下文跟着标签走。
    const at = get().activeTabId;
    if (at) get().setActiveTab(at);
  },

  setActiveConn: (id) => {
    const st = get();
    if (st.activeConnId === id) return;
    const session = st.sessions[id] ?? null;
    const tree = st.treeByConn[id] ?? EMPTY_TREE;
    set({
      activeConnId: id,
      session,
      ...tree,
      schemaCache: st.schemaCacheByConn[id] ?? {},
      status: session ? `已连接 ${session.version}` : '未连接',
    });
  },

  isConnected: (id) => !!get().sessions[id],

  loadDatabases: async () => {
    const st = get();
    const s = sessionOf(st);
    const connId = st.activeConnId;
    if (!s) return;
    try {
      const list = await api.metaDatabases(s.session_id);
      const databases = Array.isArray(list) ? list : [];
      // 「刷新对象树」不能只刷新库列表：表 / 列缓存还在的话，
      // 新建或删除的表永远看不到（toggleDb 命中缓存就直接 return）。
      // 这里一并清掉，并把已展开的库重新拉一遍。
      const expanded = st.expandedDbs;
      set((s0) =>
        withTreeFor(s0, connId, {
          databases,
          tablesByDb: {},
          columnsByTable: {},
          expandedTables: [],
        }),
      );
      for (const db of expanded) {
        if (databases.includes(db)) await get().refreshTables(db);
      }
    } catch (e) {
      set({ error: errStr(e) });
    }
  },

  toggleDb: async (db) => {
    const { expandedDbs } = get();
    if (expandedDbs.includes(db)) {
      set((s0) => withTree(s0, { expandedDbs: s0.expandedDbs.filter((d) => d !== db) }));
      return;
    }
    set((s0) => withTree(s0, { expandedDbs: [...s0.expandedDbs, db] }));
    await loadTablesIntoTree(get, set, db, true);
  },

  expandDb: async (db) => {
    // 幂等：已经展开就不再 toggle，否则 StrictMode 下 effect 跑两次会把库折叠回去
    if (!get().expandedDbs.includes(db)) {
      set((s0) => withTree(s0, { expandedDbs: [...s0.expandedDbs, db] }));
    }
    await loadTablesIntoTree(get, set, db, true);
  },

  refreshTables: async (db) => {
    const st = get();
    const s = sessionOf(st);
    const connId = st.activeConnId;
    if (!s) return;
    // 表结构变了，补全缓存也要失效，否则新建的表不会出现在补全里
    const cache = st.schemaCacheByConn[connId ?? ''] ?? {};
    if (cache[db]) {
      const next = { ...cache };
      delete next[db];
      set((s0) => ({
        schemaCacheByConn: { ...s0.schemaCacheByConn, [connId ?? '']: next },
        schemaCache: s0.activeConnId === connId ? next : s0.schemaCache,
      }));
    }
    await loadTablesIntoTree(get, set, db, false);
  },

  collapseAll: () => {
    set((s0) => withTree(s0, { expandedDbs: [], expandedTables: [] }));
  },

  loadTablespaces: async (db) => {
    const st = get();
    const s = sessionOf(st);
    const connId = st.activeConnId;
    if (!s) return;
    try {
      const list = await api.metaTablespaces(s.session_id, db);
      const spaces = Array.isArray(list) ? list : [];
      set((s0) => {
        const cur = connId ? (s0.treeByConn[connId]?.tablesByDb ?? {}) : s0.tablesByDb;
        const existing = cur[db] ?? [];
        // 先去掉旧的表空间项，再合并新的，避免重复点击时越加越多
        const rest = existing.filter((t) => t.kind !== 'tablespace');
        return withTreeFor(s0, connId, {
          tablesByDb: { ...cur, [db]: [...rest, ...spaces] },
        });
      });
    } catch (e) {
      set({ error: errStr(e) });
    }
  },

  toggleTable: async (db, table) => {
    const key = `${db}.${table}`;
    if (get().expandedTables.includes(key)) {
      set((s0) => withTree(s0, { expandedTables: s0.expandedTables.filter((t) => t !== key) }));
      return;
    }
    set((s0) => withTree(s0, { expandedTables: [...s0.expandedTables, key] }));
    const st = get();
    const s = sessionOf(st);
    const connId = st.activeConnId;
    if (!s || st.columnsByTable[key]) return;
    try {
      const list = await api.metaColumns(s.session_id, db, table);
      const columns = Array.isArray(list) ? list : [];
      set((s0) =>
        withTreeFor(s0, connId, {
          columnsByTable: {
            ...(connId ? (s0.treeByConn[connId]?.columnsByTable ?? {}) : s0.columnsByTable),
            [key]: columns,
          },
        }),
      );
    } catch (e) {
      set({ error: errStr(e) });
    }
  },

  // ------------------------------------------------------------ tab

  openQueryTab: (sql = '', title) => {
    // 同名标签复用，避免重复打开
    if (title) {
      const exist = get().tabs.find(
        (t) => t.kind === 'query' && t.title === title && t.connId === get().activeConnId,
      );
      if (exist) {
        get().setActiveTab(exist.id);
        return;
      }
    }
    const st = get();
    // 新标签要带一个默认库，否则 QueryView 里的 schemaDb 为空，
    // 表名 / 列名补全拿不到任何数据（只剩关键字）。
    // 注意用 || 而不是 ??：session.database 可能是空字符串，
    // ?? 只跳过 null/undefined，空字符串会直接穿透。
    const defaultDb =
      st.session?.database || st.expandedDbs[0] || st.databases[0] || undefined;
    const tab: Tab = {
      id: newId(),
      kind: 'query',
      title: title ?? `查询 ${get().tabs.filter((t) => t.kind === 'query').length + 1}`,
      sql,
      resultSets: [],
      activeSet: 0,
      running: false,
      queryId: null,
      status: '',
      error: null,
      connId: get().activeConnId ?? undefined,
      db: defaultDb,
      // 新建标签的初始内容视为「已保存」，只有用户改动后才算脏
      savedSql: sql,
    };
    set({ tabs: insertGrouped(get().tabs, tab), activeTabId: tab.id });
  },

  openDataTab: async (db, table) => {
    // 没连上就建标签会留下一个永远「加载中」的空标签，先拦掉
    if (!get().session) return;
    const existing = get().tabs.find(
      (t) =>
        t.kind === 'data' &&
        t.db === db &&
        t.table === table &&
        t.connId === get().activeConnId,
    );
    if (existing) {
      get().setActiveTab(existing.id);
      return;
    }
    const tab: Tab = {
      id: newId(),
      kind: 'data',
      title: `${db}.${table}`,
      sql: '',
      resultSets: [],
      activeSet: 0,
      db,
      table,
      connId: get().activeConnId ?? undefined,
      data: {
        columns: [],
        rows: [],
        total: null,
        sql: '',
        limit: get().settings.pageSize,
        offset: 0,
        orderBy: '',
        filter: '',
        colFilters: {},
        filters: [],
        advFilter: null,
        pk: [],
        loading: true,
      },
      running: false,
      queryId: null,
      status: '',
      error: null,
    };
    set({ tabs: insertGrouped(get().tabs, tab), activeTabId: tab.id });
    await get().loadData(tab.id);
  },

  openDdlTab: async (db, table) => {
    const s = get().session;
    if (!s) return;
    const tab: Tab = {
      id: newId(),
      kind: 'ddl',
      title: `DDL · ${table}`,
      sql: '',
      resultSets: [],
      activeSet: 0,
      db,
      table,
      connId: get().activeConnId ?? undefined,
      ddl: '加载中…',
      running: false,
      queryId: null,
      status: '',
      error: null,
    };
    set({ tabs: insertGrouped(get().tabs, tab), activeTabId: tab.id });
    try {
      const ddl = await api.metaDdl(s.session_id, db, table);
      get().patchTab(tab.id, { ddl });
    } catch (e) {
      get().patchTab(tab.id, { ddl: `-- 加载失败: ${errStr(e)}` });
    }
  },

  openObjectDdlTab: async (db, name, kind) => {
    const s = get().session;
    if (!s) return;
    const label =
      kind === 'function'
        ? '函数'
        : kind === 'procedure'
          ? '存储过程'
          : kind === 'trigger'
            ? '触发器'
            : kind === 'event'
              ? '事件'
              : kind === 'sequence'
                ? '序列'
                : '对象';
    const title = `${label} · ${name}`;
    const exist = get().tabs.find(
      (t) => t.kind === 'ddl' && t.title === title && t.connId === get().activeConnId,
    );
    if (exist) {
      get().setActiveTab(exist.id);
      return;
    }
    const tab: Tab = {
      id: newId(),
      kind: 'ddl',
      title,
      sql: '',
      resultSets: [],
      activeSet: 0,
      db,
      table: name,
      connId: get().activeConnId ?? undefined,
      ddl: '加载中…',
      running: false,
      queryId: null,
      status: '',
      error: null,
    };
    set({ tabs: insertGrouped(get().tabs, tab), activeTabId: tab.id });
    try {
      const ddl = await api.metaObjectDdl(s.session_id, db, name, kind);
      get().patchTab(tab.id, { ddl });
    } catch (e) {
      get().patchTab(tab.id, { ddl: `-- 加载失败: ${errStr(e)}` });
    }
  },

  openErTab: async (db, connId) => {
    const st = get();
    if (!st.session) return;
    const targetConn = connId ?? st.activeConnId;
    const s = sessionOf(st, targetConn);
    if (!s) return;
    const tab: Tab = {
      id: newId(),
      kind: 'er',
      title: `ER · ${db}`,
      sql: '',
      resultSets: [],
      activeSet: 0,
      db,
      connId: targetConn ?? undefined,
      er: { nodes: [], edges: [] },
      running: false,
      queryId: null,
      status: '加载中…',
      error: null,
    };
    set({ tabs: insertGrouped(get().tabs, tab), activeTabId: tab.id });
    try {
      const [fks, tables, snapshot] = await Promise.all([
        api.metaForeignKeys(s.session_id, db),
        api.metaTables(s.session_id, db),
        // 列详情（类型 / 主键）走 schema_snapshot：一条查询拿全库，
        // 比逐表 meta_columns 快得多（5000 张表时差几个数量级）
        api.schemaSnapshot(s.session_id, db).catch(() => []),
      ]);
      const details: Record<string, { name: string; type: string; pk: boolean }[]> = {};
      for (const t of snapshot) details[t.name] = t.details ?? [];
      const { nodes, edges } = layoutEr(tables, fks, details);
      get().patchTab(tab.id, { er: { nodes, edges }, status: `${nodes.length} 张表 / ${edges.length} 条外键` });
    } catch (e) {
      get().patchTab(tab.id, { error: errStr(e), status: '加载失败' });
    }
  },

  openRedisTab: (db, key) => {
    if (!get().session) return;
    const existing = get().tabs.find(
      (t) => t.kind === 'redis' && t.db === db && t.connId === get().activeConnId,
    );
    if (existing) {
      if (key && existing.table !== key) get().patchTab(existing.id, { table: key });
      get().setActiveTab(existing.id);
      return;
    }
    const tab: Tab = {
      id: newId(),
      kind: 'redis',
      title: `Redis · ${db}`,
      sql: '',
      resultSets: [],
      activeSet: 0,
      db,
      table: key,
      connId: get().activeConnId ?? undefined,
      running: false,
      queryId: null,
      status: '',
      error: null,
    };
    set({ tabs: insertGrouped(get().tabs, tab), activeTabId: tab.id });
  },

  openPlanTab: async (sql, analyze = false, connId) => {
    const st = get();
    // 没有活动会话时不应创建永远「解析中」的空标签。
    if (!st.session) return;
    const targetConn = connId ?? st.activeConnId;
    const s = sessionOf(st, targetConn);
    if (!s) return;
    const tab: Tab = {
      id: newId(),
      kind: 'plan',
      title: '执行计划',
      sql,
      resultSets: [],
      activeSet: 0,
      connId: targetConn ?? undefined,
      running: false,
      queryId: null,
      status: '解析中…',
      error: null,
    };
    set({ tabs: insertGrouped(get().tabs, tab), activeTabId: tab.id });
    try {
      const plan = await api.explainSql(s.session_id, sql, analyze);
      get().patchTab(tab.id, {
        plan,
        status: `${plan.rows.length} 个节点${plan.warnings.length ? ` · ${plan.warnings.length} 条告警` : ''}`,
      });
    } catch (e) {
      get().patchTab(tab.id, { error: errStr(e), status: '解析失败' });
    }
  },

  closeTab: (id) => {
    const all = get().tabs;
    const idx = all.findIndex((t) => t.id === id);
    const closed = all.find((t) => t.id === id);
    // 关掉正在执行的查询标签：顺手取消后端查询，避免它继续占资源
    if (closed?.running && closed.queryId) {
      const sid = sessionOf(get(), closed.connId)?.session_id;
      if (sid) void api.queryCancel(sid, closed.queryId).catch(() => {});
    }
    dataSeq.delete(id);
    const tabs = all.filter((t) => t.id !== id);
    let activeTabId = get().activeTabId;
    if (activeTabId === id) {
      // 优先激活右边的标签，没有就激活左边的（浏览器习惯）
      activeTabId = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null;
    }
    set({
      tabs,
      activeTabId,
      // 只保留最近 20 个，避免无限增长
      closedTabs: closed ? [...get().closedTabs, closed].slice(-20) : get().closedTabs,
    });
    if (activeTabId) get().setActiveTab(activeTabId);
  },

  reopenTab: (t) => {
    const exist = get().tabs.find((x) => x.id === t.id);
    if (exist) {
      get().setActiveTab(exist.id);
      return;
    }
    // 关闭时可能还有查询在跑；重开的是标签，不是那个后端查询。
    // 必须清掉 running / queryId，否则 UI 会显示「执行中」但取消按钮打不中任何东西。
    const restored: Tab = { ...t, running: false, queryId: null };
    set({
      tabs: insertGrouped(get().tabs, restored),
      activeTabId: restored.id,
      closedTabs: get().closedTabs.filter((x) => x.id !== t.id),
    });
    get().setActiveTab(restored.id);
  },

  closeOtherTabs: (id) => {
    const all = get().tabs;
    const keep = all.filter((t) => t.id === id);
    const gone = all.filter((t) => t.id !== id);
    for (const t of gone) {
      dataSeq.delete(t.id);
      if (t.running && t.queryId) {
        const sid = sessionOf(get(), t.connId)?.session_id;
        if (sid) void api.queryCancel(sid, t.queryId).catch(() => {});
      }
    }
    set({
      tabs: keep,
      activeTabId: keep[0]?.id ?? null,
      closedTabs: [...get().closedTabs, ...gone].slice(-20),
    });
    if (keep[0]) get().setActiveTab(keep[0].id);
  },

  closeTabsToRight: (id) => {
    const all = get().tabs;
    const idx = all.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const tabs = all.slice(0, idx + 1);
    const gone = all.slice(idx + 1);
    for (const t of gone) {
      dataSeq.delete(t.id);
      if (t.running && t.queryId) {
        const sid = sessionOf(get(), t.connId)?.session_id;
        if (sid) void api.queryCancel(sid, t.queryId).catch(() => {});
      }
    }
    const activeTabId = tabs.some((t) => t.id === get().activeTabId)
      ? get().activeTabId
      : (tabs[tabs.length - 1]?.id ?? null);
    set({
      tabs,
      activeTabId,
      closedTabs: [...get().closedTabs, ...gone].slice(-20),
    });
    if (activeTabId) get().setActiveTab(activeTabId);
  },

  closeAllTabs: () => {
    const all = get().tabs;
    for (const t of all) {
      dataSeq.delete(t.id);
      if (t.running && t.queryId) {
        const sid = sessionOf(get(), t.connId)?.session_id;
        if (sid) void api.queryCancel(sid, t.queryId).catch(() => {});
      }
    }
    set({
      tabs: [],
      activeTabId: null,
      closedTabs: [...get().closedTabs, ...all].slice(-20),
    });
  },

  moveTab: (from, to) => {
    const tabs = [...get().tabs];
    if (from < 0 || from >= tabs.length || to < 0 || to >= tabs.length || from === to) return;
    const [t] = tabs.splice(from, 1);
    tabs.splice(to, 0, t);
    set({ tabs });
  },

  setActiveTab: (id) => {
    const st = get();
    const tab = st.tabs.find((t) => t.id === id);
    // 切到属于另一个连接的标签时，连接上下文也跟着切，
    // 否则侧栏 / 工具栏 / ER 图会继续指向旧连接。
    if (tab?.connId && tab.connId !== st.activeConnId && st.sessions[tab.connId]) {
      get().setActiveConn(tab.connId);
    }
    set({ activeTabId: id });
  },

  patchTab: (id, patch) =>
    set({ tabs: get().tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }),

  setTabSql: (id, sql) =>
    set({ tabs: get().tabs.map((t) => (t.id === id ? { ...t, sql } : t)) }),

  markTabSaved: (id) =>
    set({
      tabs: get().tabs.map((t) => (t.id === id ? { ...t, savedSql: t.sql } : t)),
    }),

  setActiveSet: (id, i) =>
    set({ tabs: get().tabs.map((t) => (t.id === id ? { ...t, activeSet: i } : t)) }),

  // ------------------------------------------------------------ 查询

  runTab: async (id, sqlOverride) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab) return;
    let text = (sqlOverride ?? tab.sql).trim();
    if (!text || tab.running) return;
    const queryId = crypto.randomUUID();
    const current = () => get().tabs.some((t) => t.id === id && t.queryId === queryId);
    get().patchTab(id, { running: true, preparingQuery: true, queryId, status: '准备查询…' });

    // 有 :name 占位符就先让用户填值，再按方言转义替换
    try {
      const params = await queryParamsScan(text);
      if (!current()) return;
      if (params.length > 0) {
        const values = await queryParamsDialog(text, params);
        if (!current()) return;
        if (values === null) {
          get().patchTab(id, { running: false, preparingQuery: false, queryId: null, status: tab.status });
          return;
        }
        text = await queryParamsApply(s.session_id, text, values);
      }
    } catch (e) {
      if (current()) get().patchTab(id, { error: errStr(e), running: false, preparingQuery: false, queryId: null, status: '参数处理失败' });
      return;
    }

    if (!current()) return;
    const sets: ResultSet[] = [];
    debugLog(get, 'debug', `执行 SQL：${text.slice(0, 200)}`);
    get().patchTab(id, {
      running: true,
      preparingQuery: false,
      queryId,
      resultSets: sets,
      activeSet: 0,
      error: null,
      status: '执行中…',
    });
    set({ version: get().version + 1 });

    const t0 = performance.now();
    try {
      const summary = await api.queryExecute({
        sessionId: s.session_id,
        sql: text,
        // 用户在某个库下打开查询标签时，裸表名要能直接查到
        database: tab.db,
        queryId,
        onEvent: (e) => {
          if (!current()) return;
          if (e.event === 'started') {
            sets.push({
              stmtIndex: e.stmt_index,
              sql: e.sql,
              columns: e.columns,
              rows: [],
              done: false,
            });
            get().patchTab(id, { resultSets: [...sets] });
            set({ version: get().version + 1 });
          } else if (e.event === 'page') {
            const rs = sets.find((x) => x.stmtIndex === e.stmt_index);
            if (rs) {
              for (const r of e.rows) rs.rows.push(r);
              set({ version: get().version + 1 });
            }
          } else if (e.event === 'finished') {
            const rs = sets.find((x) => x.stmtIndex === e.stmt_index);
            if (rs) {
              rs.summary = e.summary;
              rs.done = true;
              set({ version: get().version + 1 });
            }
          } else if (e.event === 'error') {
            get().patchTab(id, { error: e.message });
          }
        },
      });
      if (!current()) return;
      const ms = Math.round(performance.now() - t0);
      debugLog(get, 'debug', `查询完成：${summary.rows} 行 / 影响 ${summary.affected} 行 / ${ms} ms`);
      get().patchTab(id, {
        running: false,
        queryId: null,
        elapsedMs: ms,
        status: `完成：${summary.rows} 行 / 影响 ${summary.affected} 行 / ${ms} ms${
          summary.truncated ? '（已截断）' : ''
        }`,
      });
      // 数据可能变了，刷新对象树里的表。按标签所属连接写回，避免切连接后串数据。
      if (tab.db && !/^select\b[^;]*;?$/i.test(text)) {
        const tables = await api.metaTables(s.session_id, tab.db).catch(() => null);
        if (tables) {
          const connId = tab.connId ?? get().activeConnId;
          const db = tab.db;
          set((s0) =>
            withTreeFor(s0, connId, {
              tablesByDb: {
                ...(connId ? (s0.treeByConn[connId]?.tablesByDb ?? {}) : s0.tablesByDb),
                [db]: tables,
              },
            }),
          );
        }
      }
    } catch (e) {
      if (!current()) return;
      debugLog(get, 'error', `查询失败：${errStr(e)}`);
      get().patchTab(id, { running: false, queryId: null, error: errStr(e), status: '执行失败' });
    }
  },

  cancelTab: async (id) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!tab?.queryId) return;
    if (tab.preparingQuery) {
      get().patchTab(id, { running: false, preparingQuery: false, queryId: null, status: '已取消' });
      return;
    }
    if (!s) return;
    get().patchTab(id, { status: '已请求取消…' });
    await api.queryCancel(s.session_id, tab.queryId).catch(() => {});
  },

  // ------------------------------------------------------------ 数据浏览

  setColFilter: (id, column, value) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab?.data) return;
    get().patchTab(id, {
      data: { ...tab.data, colFilters: { ...tab.data.colFilters, [column]: value } },
    });
  },

  setColumnFilter: (id, column, filter) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab?.data || !column) return;
    // 列名显式传入：filter 为 null 时也要知道清哪一列
    const rest = (tab.data.filters ?? []).filter((f) => f.column !== column);
    const next = filter ? [...rest, { ...filter, column }] : rest;
    get().patchTab(id, { data: { ...tab.data, filters: next } });
    void get().loadData(id, { offset: 0 });
  },

  removeColumnFilter: (id, column) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab?.data) return;
    get().patchTab(id, {
      data: { ...tab.data, filters: (tab.data.filters ?? []).filter((f) => f.column !== column) },
    });
    void get().loadData(id, { offset: 0 });
  },

  clearColumnFilters: (id) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab?.data) return;
    get().patchTab(id, { data: { ...tab.data, filters: [] } });
    void get().loadData(id, { offset: 0 });
  },

  setAdvFilter: (id, g) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab?.data) return;
    get().patchTab(id, { data: { ...tab.data, advFilter: g } });
    void get().loadData(id, { offset: 0 });
  },

  loadData: async (id, patch) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab?.data || !tab.db || !tab.table) return;
    // 竞态保护：快速连点排序/翻页时，只接受最后一次请求的结果
    const seq = (dataSeq.get(id) ?? 0) + 1;
    dataSeq.set(id, seq);
    const d = { ...tab.data, ...patch, loading: true };
    get().patchTab(id, { data: d });
    // 四路合并：手写 WHERE + 旧筛选行 + 列头漏斗 + 高级筛选
    const legacy = mergeFilter(d.filter, d.colFilters, d.columns, s.kind);
    const structured = compileFilters(d.filters ?? [], d.columns, s.kind);
    const advanced = compileAdv(d.advFilter, d.columns, s.kind);
    const where = [legacy, structured, advanced]
      .filter(Boolean)
      .map((x) => `(${x})`)
      .join(' AND ');
    const t0 = performance.now();
    // 翻页 / 排序时复用已有 total，避免对大表反复 COUNT(*)。
    // 只有首次加载、筛选变化、显式刷新（无 patch）才重新统计。
    const withTotal =
      patch?.withTotal ??
      (patch === undefined ||
        tab.data.total == null ||
        patch.filter !== undefined ||
        patch.colFilters !== undefined ||
        patch.filters !== undefined ||
        patch.advFilter !== undefined);
    try {
      const [page, pk] = await Promise.all([
        api.dataPage({
          sessionId: s.session_id,
          database: tab.db,
          table: tab.table,
          limit: d.limit,
          offset: d.offset,
          orderBy: d.orderBy,
          filter: where,
          withTotal,
        }),
        d.pk.length ? Promise.resolve(d.pk) : api.metaPrimaryKey(s.session_id, tab.db, tab.table),
      ]);
      if (dataSeq.get(id) !== seq) return; // 已有更新的请求，丢弃本次结果
      get().patchTab(id, {
        data: {
          ...d,
          columns: page.columns,
          rows: page.rows,
          total: withTotal ? page.total : d.total,
          sql: page.sql,
          pk,
          loading: false,
        },
        elapsedMs: Math.round(performance.now() - t0),
        status: '',
      });
      set({ version: get().version + 1 });
    } catch (e) {
      if (dataSeq.get(id) !== seq) return;
      get().patchTab(id, { data: { ...d, loading: false }, error: errStr(e) });
    }
  },

  updateCell: async (id, rowIdx, colIdx, text) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab?.data || !tab.db || !tab.table) return;
    const { columns, rows, pk } = tab.data;
    const row = rows[rowIdx];
    if (!row) return;
    if (!pk.length) {
      get().patchTab(id, { error: '该表没有主键，无法安全编辑（请用 SQL 编辑器）' });
      return;
    }
    const col = columns[colIdx];
    const original = row[colIdx];
    if (!col || !original || tab.data.loading) return;
    try {
      const pkValues = rowKey(tab.data, rowIdx);
      const value = editedValue(text, original);
      const res = await api.rowUpdate(s.session_id, tab.db, tab.table,
        [[col.name, value]], pkValues, [[col.name, original]]);
      await get().loadData(id);
      get().patchTab(id, { status: `已更新 ${res.affected} 行 · ${res.sql}` });
    } catch (e) {
      get().patchTab(id, { error: errStr(e) });
    }
  },

  pasteCells: async (id, cells) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab?.data || !tab.db || !tab.table || tab.data.loading || pastePending.has(id)) return;
    const data = tab.data;
    const current = () => get().tabs.find((t) => t.id === id)?.data === data &&
      sessionOf(get(), tab.connId)?.session_id === s.session_id;
    type Pair = [string, CellValue];
    const updates = new Map<number, { key: Pair[]; set: Pair[]; old: Pair[] }>();
    const preview: string[] = [];
    let count = 0;
    let submitted = false;
    pastePending.add(id);
    try {
      for (const { row, col, text } of cells) {
        const name = data.columns[col]?.name;
        const old = data.rows[row]?.[col];
        if (!name || !old) throw new Error('粘贴范围超出当前页');
        const value = editedValue(text, old);
        if (old.t === value.t && cellText(old) === cellText(value)) continue;
        if (data.pk.includes(name)) throw new Error('批量粘贴不能修改主键，请单独编辑');
        const entry = updates.get(row) ?? { key: rowKey(data, row), set: [], old: [] };
        entry.set.push([name, value]);
        entry.old.push([name, old]);
        updates.set(row, entry);
        count++;
        if (preview.length < 8) {
          const show = (v: CellValue) => v.t === 'Null' ? 'NULL' : JSON.stringify(cellText(v).slice(0, 60));
          preview.push(`第 ${data.offset + row + 1} 行 · ${name}：${show(old)} → ${show(value)}`);
        }
      }
      if (!count) return;
      if (count > preview.length) preview.push(`另有 ${count - preview.length} 处变更`);
      const ok = await confirmDialog({
        title: `粘贴到 ${tab.db}.${tab.table}`,
        message: [`${updates.size} 行，${count} 个单元格`, ...preview,
          '整批提交，写入冲突时回滚。'].join('\n'),
        okText: '确认写入',
      });
      if (!ok) return;
      if (!current()) throw new Error('数据页或连接已变化，请重新粘贴');
      const changes = Array.from(updates.values(), ({ key, set, old }) => ({
        op: 'update' as const, pk: key, set, original: old,
      }));
      submitted = true;
      const written = await api.rowBatch(s.session_id, tab.db, tab.table, changes);
      if (current()) {
        await get().loadData(id);
        get().patchTab(id, { status: `已粘贴 ${written} 行，${count} 个单元格` });
      }
    } catch (e) {
      if (submitted && current()) await get().loadData(id);
      get().patchTab(id, { error: `粘贴停止：${errStr(e)}` });
    } finally {
      pastePending.delete(id);
    }
  },

  deleteRow: async (id, rowIdx) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab?.data || !tab.db || !tab.table) return;
    const { rows, pk } = tab.data;
    const row = rows[rowIdx];
    if (!row || tab.data.loading) return;
    if (!pk.length) {
      get().patchTab(id, { error: '该表没有主键，无法安全删除' });
      return;
    }
    try {
      const pkValues = rowKey(tab.data, rowIdx);
      const res = await api.rowDelete(s.session_id, tab.db, tab.table, pkValues);
      await get().loadData(id);
      get().patchTab(id, { status: `已删除 ${res.affected} 行` });
    } catch (e) {
      get().patchTab(id, { error: errStr(e) });
    }
  },

  deleteRows: async (id, rowIdxs) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab?.data || !tab.db || !tab.table) return;
    const data = tab.data;
    const { pk } = data;
    if (data.loading || !rowIdxs.length) return;
    if (!pk.length) {
      get().patchTab(id, { error: '该表没有主键，无法安全删除' });
      return;
    }
    try {
      const keys = [...new Set(rowIdxs)].map((idx) => rowKey(data, idx));
      const deleted = keys.length === 1
        ? (await api.rowDelete(s.session_id, tab.db, tab.table, keys[0])).affected
        : await api.rowBatch(s.session_id, tab.db, tab.table, keys.map((pk) => ({ op: 'delete', pk })));
      await get().loadData(id);
      get().patchTab(id, { status: `已删除 ${deleted} 行` });
    } catch (e) {
      await get().loadData(id);
      get().patchTab(id, { error: `删除失败：${errStr(e)}` });
    }
  },

  insertRow: async (id, values) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab?.data || !tab.db || !tab.table) return;
    const entries: [string, CellValue][] = Object.entries(values)
      .filter(([, v]) => v !== '')
      .map(([k, v]) => [k, textToCell(v, undefined)]);
    if (!entries.length) return;
    try {
      const res = await api.rowInsert(s.session_id, tab.db, tab.table, entries);
      get().patchTab(id, { status: `已插入 ${res.affected} 行` });
      await get().loadData(id);
    } catch (e) {
      get().patchTab(id, { error: errStr(e) });
    }
  },

  // ------------------------------------------------------------ 导出

  exportTab: async (id, path, format) => {
    const tab = get().tabs.find((t) => t.id === id);
    const s = sessionOf(get(), tab?.connId);
    if (!s || !tab) return;
    try {
      let sql = '';
      let table: string | undefined;
      if (tab.kind === 'data' && tab.data) {
        sql = tab.data.sql;
        table = tab.table;
      } else if (tab.kind === 'query') {
        const rs = tab.resultSets[tab.activeSet];
        if (!rs) throw new Error('没有可导出的结果集');
        sql = rs.sql;
      } else {
        throw new Error('该标签页不支持导出');
      }
      const n = await api.exportQuery({ sessionId: s.session_id, sql, path, format, table });
      get().patchTab(id, { status: `已导出 ${n} 行 → ${path}` });
    } catch (e) {
      get().patchTab(id, { error: errStr(e) });
    }
  },
}));

/** 简单分层布局：按外键依赖做拓扑排序分层，同层水平排列 */
function layoutEr(
  tables: TableInfo[],
  fks: ForeignKeyInfo[],
  details: Record<string, { name: string; type: string; pk: boolean }[]> = {},
): { nodes: ErNode[]; edges: ErEdge[] } {
  // ER 图只画表：meta_tables 里还混着视图 / 函数 / 存储过程 / 触发器 / 事件 / 表空间
  const tableNames = tables.filter((t) => t.kind === 'table').map((t) => t.name);
  const names = tableNames;
  const deps = new Map<string, Set<string>>();
  names.forEach((n) => deps.set(n, new Set()));
  for (const fk of fks) {
    if (fk.table !== fk.ref_table && deps.has(fk.table)) deps.get(fk.table)!.add(fk.ref_table);
  }

  const level = new Map<string, number>();
  const visit = (n: string, depth: number, seen: Set<string>): number => {
    if (seen.has(n)) return 0;
    seen.add(n);
    let lv = depth;
    for (const d of deps.get(n) ?? []) lv = Math.max(lv, visit(d, depth + 1, seen));
    level.set(n, lv);
    return lv;
  };
  names.forEach((n) => visit(n, 0, new Set()));

  const byLevel = new Map<number, string[]>();
  for (const n of names) {
    const lv = level.get(n) ?? 0;
    if (!byLevel.has(lv)) byLevel.set(lv, []);
    byLevel.get(lv)!.push(n);
  }

  const NODE_W = 220;
  const HEAD_H = 30;
  const ROW_H = 20;
  const GAP_X = 48;
  const GAP_Y = 80;

  // 每层的高度按该层最高的节点算，避免节点重叠
  const heightOf = (name: string) => HEAD_H + (details[name]?.length ?? 0) * ROW_H + 8;
  const levelHeight = new Map<number, number>();
  for (const [lv, list] of byLevel) {
    levelHeight.set(lv, Math.max(...list.map(heightOf), HEAD_H));
  }

  const nodes: ErNode[] = [];
  const maxLevel = Math.max(0, ...byLevel.keys());
  for (const [lv, list] of byLevel) {
    // 从最高层往下排，累计上方各层的高度
    let y = 40;
    for (let l = maxLevel; l > lv; l--) {
      y += (levelHeight.get(l) ?? HEAD_H) + GAP_Y;
    }
    list.forEach((name, i) => {
      nodes.push({
        name,
        x: 40 + i * (NODE_W + GAP_X),
        y,
        columns: details[name] ?? [],
      });
    });
  }
  const edges: ErEdge[] = fks
    .filter((f) => f.table !== f.ref_table)
    .map((f) => ({ from: f.table, to: f.ref_table, label: `${f.column} → ${f.ref_column}` }));
  return { nodes, edges };
}
