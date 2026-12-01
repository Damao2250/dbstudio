/**
 * 记住对话框上次的选项（对齐 Navicat「对话框记住上次选项」的习惯）。
 *
 * 设计要点：
 * - 只持久化**选项**，不持久化路径 / 密码这类敏感或易失效的值
 * - 读入时与默认值合并：新增字段自动有默认值，旧数据不会缺字段
 * - 未知字段丢弃，避免 localStorage 里堆积历史遗留键
 */

import { useCallback, useState } from 'react';

const PREFIX = 'dbstudio.last.';

/** 只保留 defaults 里声明过的键，其余丢弃 */
export function mergeKnown<T extends Record<string, unknown>>(defaults: T, raw: unknown): T {
  if (!raw || typeof raw !== 'object') return { ...defaults };
  const r = raw as Record<string, unknown>;
  const out = { ...defaults };
  for (const k of Object.keys(defaults)) {
    if (k in r) (out as Record<string, unknown>)[k] = r[k];
  }
  return out;
}

export function loadLastOptions<T extends Record<string, unknown>>(key: string, defaults: T): T {
  try {
    return mergeKnown(defaults, JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null'));
  } catch {
    return { ...defaults };
  }
}

export function saveLastOptions<T extends Record<string, unknown>>(key: string, value: T): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* 存不进去不影响本次会话 */
  }
}

/**
 * 用法：
 * ```tsx
 * const [opts, patch] = useLastOptions('export', { format: 'csv' as ExportFormat });
 * patch({ format: 'json' }); // 立即持久化
 * ```
 */
export function useLastOptions<T extends Record<string, unknown>>(key: string, defaults: T) {
  const [value, setValue] = useState<T>(() => loadLastOptions(key, defaults));

  const patch = useCallback(
    (p: Partial<T>) => {
      setValue((prev) => {
        const next = mergeKnown(defaults, { ...prev, ...p });
        saveLastOptions(key, next);
        return next;
      });
    },
    // defaults 是字面量对象，每次渲染都是新引用；用 key 作为身份即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );

  return [value, patch] as const;
}
