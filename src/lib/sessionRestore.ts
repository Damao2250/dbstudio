/**
 * 查询标签自动恢复（对齐 Navicat 17「自动恢复」）。
 *
 * 只保存查询标签的标题和 SQL，不保存结果集 / 连接会话：
 * 结果集可能很大，连接也可能已经失效。恢复后用户重新执行即可。
 */

import type { Tab } from '../store/app';

const KEY = 'dbstudio.openTabs';

export interface SavedTab {
  title: string;
  sql: string;
}

export function saveOpenTabs(tabs: Tab[]): void {
  try {
    const saved: SavedTab[] = tabs
      .filter((t) => t.kind === 'query' && t.sql.trim() !== '')
      .map((t) => ({ title: t.title, sql: t.sql }));
    if (saved.length === 0) {
      localStorage.removeItem(KEY);
    } else {
      localStorage.setItem(KEY, JSON.stringify(saved));
    }
  } catch {
    /* 存储不可用时静默失败，不影响当前会话 */
  }
}

export function loadOpenTabs(): SavedTab[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (x): x is SavedTab =>
          !!x &&
          typeof x === 'object' &&
          typeof (x as SavedTab).title === 'string' &&
          typeof (x as SavedTab).sql === 'string',
      )
      .slice(0, 50);
  } catch {
    return [];
  }
}

export function clearOpenTabs(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
