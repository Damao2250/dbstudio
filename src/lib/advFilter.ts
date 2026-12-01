import type { ColumnMeta, DbKind } from './types';
import { compileFilter } from './colFilter';
import type { ColFilter, FilterOp } from './colFilter';

/**
 * 高级筛选：支持 AND / OR 嵌套组合（对齐 Navicat 的「高级筛选」）。
 *
 * 数据模型是一棵树：
 *   group { join: AND|OR, children: [cond | group, ...] }
 *
 * 编译时每层都加括号，保证优先级不依赖 SQL 的 AND > OR 规则，
 * 这样用户看到的括号结构就是实际执行的语义。
 */

export interface AdvCond {
  type: 'cond';
  id: string;
  column: string;
  op: FilterOp;
  value: string;
  value2?: string;
}

export interface AdvGroup {
  type: 'group';
  id: string;
  join: 'AND' | 'OR';
  children: AdvNode[];
}

export type AdvNode = AdvCond | AdvGroup;

let seq = 0;
export const newId = () => `n${++seq}`;

export function emptyCond(column = ''): AdvCond {
  return { type: 'cond', id: newId(), column, op: '=', value: '' };
}

export function emptyGroup(join: 'AND' | 'OR' = 'AND'): AdvGroup {
  return { type: 'group', id: newId(), join, children: [emptyCond()] };
}

/** 最大嵌套层数，避免 UI 无限套娃 */
export const MAX_DEPTH = 3;

/** 把条件节点转成 colFilter 的 ColFilter */
function toColFilter(c: AdvCond): ColFilter {
  return { column: c.column, op: c.op, value: c.value, value2: c.value2 };
}

/**
 * 编译成 SQL 片段。
 *
 * - 空条件（没选列 / 没填值）会被跳过
 * - 组内没有任何有效条件时整组跳过
 * - 每层加括号
 */
export function compileAdv(
  node: AdvNode | null | undefined,
  columns: ColumnMeta[],
  kind: DbKind | string,
): string {
  if (!node) return '';

  if (node.type === 'cond') {
    if (!node.column) return '';
    return compileFilter(toColFilter(node), columns, kind) ?? '';
  }

  const parts = node.children
    .map((c) => compileAdv(c, columns, kind))
    .filter((s) => s !== '');

  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `(${parts.join(` ${node.join} `)})`;
}

/** 统计有效条件数（用于按钮上的角标 / 判断是否为空） */
export function countConds(node: AdvNode | null | undefined): number {
  if (!node) return 0;
  if (node.type === 'cond') return node.column ? 1 : 0;
  return node.children.reduce((a, c) => a + countConds(c), 0);
}

/** 深拷贝（对话框里编辑副本，取消时不污染原数据） */
export function cloneNode<T extends AdvNode>(node: T): T {
  if (node.type === 'cond') return { ...node } as T;
  return {
    ...node,
    children: node.children.map((c) => cloneNode(c)),
  } as T;
}

/** 在树里按 id 找到父组和下标 */
export function findParent(
  root: AdvGroup,
  id: string,
): { parent: AdvGroup; index: number } | null {
  for (let i = 0; i < root.children.length; i++) {
    const c = root.children[i];
    if (c.id === id) return { parent: root, index: i };
    if (c.type === 'group') {
      const r = findParent(c, id);
      if (r) return r;
    }
  }
  return null;
}

/** 删除节点（根节点不能删） */
export function removeNode(root: AdvGroup, id: string): AdvGroup {
  const copy = cloneNode(root);
  const found = findParent(copy, id);
  if (!found) return copy;
  found.parent.children.splice(found.index, 1);
  return copy;
}

/** 更新某个条件节点 */
export function updateCond(
  root: AdvGroup,
  id: string,
  patch: Partial<AdvCond>,
): AdvGroup {
  const copy = cloneNode(root);
  const walk = (g: AdvGroup) => {
    for (const c of g.children) {
      if (c.type === 'cond' && c.id === id) Object.assign(c, patch);
      else if (c.type === 'group') walk(c);
    }
  };
  walk(copy);
  return copy;
}

/** 切换某个分组的 AND / OR */
export function toggleJoin(root: AdvGroup, id: string): AdvGroup {
  const copy = cloneNode(root);
  const walk = (g: AdvGroup) => {
    if (g.id === id) {
      g.join = g.join === 'AND' ? 'OR' : 'AND';
      return;
    }
    for (const c of g.children) if (c.type === 'group') walk(c);
  };
  walk(copy);
  return copy;
}

/** 往指定分组追加子节点 */
export function addChild(root: AdvGroup, groupId: string, child: AdvNode): AdvGroup {
  const copy = cloneNode(root);
  const walk = (g: AdvGroup) => {
    if (g.id === groupId) {
      g.children.push(child);
      return true;
    }
    for (const c of g.children) {
      if (c.type === 'group' && walk(c)) return true;
    }
    return false;
  };
  walk(copy);
  return copy;
}

/** 计算某个分组的嵌套深度（根 = 1） */
export function depthOf(root: AdvGroup, id: string, depth = 1): number {
  if (root.id === id) return depth;
  for (const c of root.children) {
    if (c.type === 'group') {
      const d = depthOf(c, id, depth + 1);
      if (d > 0) return d;
    }
  }
  return 0;
}
