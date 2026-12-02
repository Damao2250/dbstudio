import { OBJECT_KINDS } from './objectGroups';

/**
 * 用户可配置项（对齐 Navicat 17「工具 → 选项」）。
 *
 * 设计要点：
 * - 全部持久化到 localStorage，改完立即生效，不需要重启
 * - 读入时做范围收敛：localStorage 可能被手改成非法值，不能让 UI 崩掉
 * - `applySettings` 只写 CSS 变量 / data 属性，样式层不需要知道 React 的存在
 */

export interface Settings {
  /** 结果网格行高（px），同时决定虚拟滚动的 estimateSize */
  gridRowHeight: number;
  /** SQL 编辑器字号（px） */
  editorFontSize: number;
  /** 数据浏览默认每页行数 */
  pageSize: number;
  /** 关闭窗口时若有未保存 SQL，先弹确认 */
  confirmCloseTab: boolean;
  /** 状态栏显示上次操作耗时 */
  showElapsed: boolean;
  /** 界面密度：紧凑会压缩行高与内边距 */
  density: 'compact' | 'normal';
  /** 专注模式：隐藏侧栏 / 信息窗格 / 标签栏 / 状态栏，只留工作区 */
  focusMode: boolean;
  /** 标签页显示关闭按钮 */
  tabCloseButton: boolean;
  /** 双击标签页关闭 */
  tabDoubleClickClose: boolean;
  /** 自动保存打开的查询标签（秒，0 = 关闭） */
  autoSaveSeconds: number;
  /** 启动时恢复上次打开的查询标签 */
  restoreTabs: boolean;
  /** SQL 编辑器自动补全 */
  autoComplete: boolean;
  /** 删除行前确认 */
  confirmDelete: boolean;
  /** 新建连接默认超时（秒） */
  defaultConnectTimeout: number;
  /** 环境标识，显示在状态栏 */
  environment: 'none' | 'development' | 'staging' | 'production';
  /** 输出调试日志 */
  debugLog: boolean;
  /**
   * 对象树默认显示的对象类型（空数组 = 全部）。
   * 默认只显示表，避免一连接就刷出几百个视图 / 存储过程。
   */
  objectFilter: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  gridRowHeight: 26,
  editorFontSize: 13,
  pageSize: 200,
  confirmCloseTab: true,
  showElapsed: true,
  density: 'normal',
  focusMode: false,
  tabCloseButton: true,
  tabDoubleClickClose: false,
  autoSaveSeconds: 0,
  restoreTabs: false,
  autoComplete: true,
  confirmDelete: true,
  defaultConnectTimeout: 10,
  environment: 'none',
  debugLog: false,
  objectFilter: ['table'],
};

/** 数值型设置的合法区间，UI 的 input 和 normalize 共用一份 */
export const SETTING_LIMITS = {
  gridRowHeight: { min: 18, max: 40 },
  editorFontSize: { min: 10, max: 24 },
  pageSize: { min: 20, max: 2000 },
  defaultConnectTimeout: { min: 1, max: 120 },
  autoSaveSeconds: { min: 0, max: 600 },
} as const;

const STORAGE_KEY = 'dbstudio.settings';

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const num = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(Math.round(v), min, max) : def;

const bool = (v: unknown, def: boolean): boolean => (typeof v === 'boolean' ? v : def);

/** 把任意输入收敛成一份合法设置（缺字段用默认值补齐） */
export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const L = SETTING_LIMITS;
  return {
    gridRowHeight: num(r.gridRowHeight, DEFAULT_SETTINGS.gridRowHeight, L.gridRowHeight.min, L.gridRowHeight.max),
    editorFontSize: num(r.editorFontSize, DEFAULT_SETTINGS.editorFontSize, L.editorFontSize.min, L.editorFontSize.max),
    pageSize: num(r.pageSize, DEFAULT_SETTINGS.pageSize, L.pageSize.min, L.pageSize.max),
    confirmCloseTab: bool(r.confirmCloseTab, DEFAULT_SETTINGS.confirmCloseTab),
    showElapsed: bool(r.showElapsed, DEFAULT_SETTINGS.showElapsed),
    density: r.density === 'compact' ? 'compact' : 'normal',
    focusMode: bool(r.focusMode, DEFAULT_SETTINGS.focusMode),
    tabCloseButton: bool(r.tabCloseButton, DEFAULT_SETTINGS.tabCloseButton),
    tabDoubleClickClose: bool(r.tabDoubleClickClose, DEFAULT_SETTINGS.tabDoubleClickClose),
    autoSaveSeconds: num(
      r.autoSaveSeconds,
      DEFAULT_SETTINGS.autoSaveSeconds,
      L.autoSaveSeconds.min,
      L.autoSaveSeconds.max,
    ),
    restoreTabs: bool(r.restoreTabs, DEFAULT_SETTINGS.restoreTabs),
    autoComplete: bool(r.autoComplete, DEFAULT_SETTINGS.autoComplete),
    confirmDelete: bool(r.confirmDelete, DEFAULT_SETTINGS.confirmDelete),
    defaultConnectTimeout: num(
      r.defaultConnectTimeout,
      DEFAULT_SETTINGS.defaultConnectTimeout,
      L.defaultConnectTimeout.min,
      L.defaultConnectTimeout.max,
    ),
    environment:
      r.environment === 'development' ||
      r.environment === 'staging' ||
      r.environment === 'production'
        ? r.environment
        : 'none',
    debugLog: bool(r.debugLog, DEFAULT_SETTINGS.debugLog),
    objectFilter: Array.isArray(r.objectFilter)
      ? r.objectFilter.filter((k): k is string => typeof k === 'string' && OBJECT_KINDS.includes(k))
      : [...DEFAULT_SETTINGS.objectFilter],
  };
}

export function loadSettings(): Settings {
  try {
    return normalizeSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    // 隐私模式 / 存储被禁用 / JSON 损坏，都退回默认值
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* 存不进去不影响本次会话 */
  }
}

/**
 * 把设置写到根元素。
 *
 * - `--grid-row-h`：CSS 侧的兜底行高（虚拟滚动的真实行高由 ResultGrid 内联给，
 *   这里保证"JS 还没跑起来"的那一帧不会塌成 0 高）
 * - `data-density`：紧凑 / 标准，纯 CSS 选择器驱动
 *
 * 编辑器字号不走 CSS 变量：CodeMirror 用 Compartment 重配，
 * 写变量反而会和它注入的样式打架。
 */
export function applySettings(s: Settings, root: HTMLElement = document.documentElement): void {
  root.style.setProperty('--grid-row-h', `${s.gridRowHeight}px`);
  root.dataset.density = s.density;
}
