import type { ColumnMeta, DbKind } from './types';
import { quoteIdent } from './filter';

/**
 * 结构化列筛选（对齐 Navicat 的列头筛选菜单）。
 *
 * 和旧的「一行文本输入」相比，这里把操作符和值分开存，
 * 这样才能支持「值列表勾选」「介于」「为空」这些 Navicat 有的东西。
 */

export type FilterOp =
  | '='
  | '<>'
  | '>'
  | '>='
  | '<'
  | '<='
  | 'LIKE'
  | 'NOT LIKE'
  | 'BEGINS'
  | 'ENDS'
  | 'IS NULL'
  | 'IS NOT NULL'
  | 'IN'
  | 'BETWEEN';

export interface ColFilter {
  column: string;
  op: FilterOp;
  /** 主值；IN 时是逗号分隔（保留给「自定义」用） */
  value: string;
  /** BETWEEN 的上界 */
  value2?: string;
  /** IN 的取值集合（值列表勾选用） */
  values?: string[];
  /** 值列表里是否包含 NULL */
  includeNull?: boolean;
}

/** 操作符在菜单里的分组与文案 */
export const OP_GROUPS: { label: string; ops: { op: FilterOp; label: string }[] }[] = [
  {
    label: '文本',
    ops: [
      { op: '=', label: '等于' },
      { op: '<>', label: '不等于' },
      { op: 'LIKE', label: '包含' },
      { op: 'NOT LIKE', label: '不包含' },
      { op: 'BEGINS', label: '开头是' },
      { op: 'ENDS', label: '结尾是' },
    ],
  },
  {
    label: '比较',
    ops: [
      { op: '>', label: '大于' },
      { op: '>=', label: '大于或等于' },
      { op: '<', label: '小于' },
      { op: '<=', label: '小于或等于' },
      { op: 'BETWEEN', label: '介于' },
    ],
  },
  {
    label: '空值',
    ops: [
      { op: 'IS NULL', label: '为空' },
      { op: 'IS NOT NULL', label: '不为空' },
    ],
  },
];

export const OP_LABEL: Record<FilterOp, string> = Object.fromEntries(
  OP_GROUPS.flatMap((g) => g.ops.map((o) => [o.op, o.label])),
) as Record<FilterOp, string>;

const NUMERIC = /(int|decimal|numeric|float|double|real|serial|money|bit)/i;

export function isNumericType(t: string): boolean {
  return NUMERIC.test(t);
}

/**
 * LIKE 的 ESCAPE 子句在各方言下写法不同：
 *
 * - MySQL / MariaDB：反斜杠在字符串字面量里本身是转义符，
 *   要表达「转义字符是反斜杠」必须写成两个反斜杠（SQL 文本里）。
 *   只写一个会变成「转义了结尾引号」→ 语法错误。
 * - PostgreSQL（standard_conforming_strings=on）/ SQLite：
 *   一个反斜杠就是字面量反斜杠，写两个反而错。
 */
function escapeClause(kind: DbKind | string): string {
  return kind === 'mysql' || kind === 'mariadb'
    ? "ESCAPE '\\\\'"
    : "ESCAPE '\\'";
}

/** 把用户输入里的 % _ \ 转义，避免被当成通配符 */
function likeEscape(v: string): string {
  return v.replace(/[%_\\]/g, (m) => `\\${m}`).replace(/'/g, "''");
}

/** 数字原样输出，其余按方言转义（三种方言的字符串字面量规则一致） */
function lit(v: string): string {
  const t = v.trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) return t;
  return `'${t.replace(/'/g, "''")}'`;
}

/** 把单个筛选编译成 SQL 片段；无法编译时返回 null */
export function compileFilter(
  f: ColFilter,
  columns: ColumnMeta[],
  kind: DbKind | string,
): string | null {
  // kind 用于标识符引用与字面量转义（MySQL 反引号 / PG 双引号）
  const col = quoteIdent(f.column, kind);
  const meta = columns.find((c) => c.name === f.column);
  const numeric = meta ? isNumericType(meta.type_name) : false;

  switch (f.op) {
    case 'IS NULL':
      return `${col} IS NULL`;
    case 'IS NOT NULL':
      return `${col} IS NOT NULL`;

    case 'IN': {
      const vals = f.values ?? [];
      const parts: string[] = [];
      if (vals.length) {
        parts.push(`${col} IN (${vals.map((v) => lit(v)).join(', ')})`);
      }
      if (f.includeNull) parts.push(`${col} IS NULL`);
      if (!parts.length) return null;
      // IN + NULL 要整体加括号，否则 OR 会污染外层 AND
      return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
    }

    case 'BETWEEN': {
      const a = (f.value ?? '').trim();
      const b = (f.value2 ?? '').trim();
      if (!a || !b) return null;
      return `${col} BETWEEN ${lit(a)} AND ${lit(b)}`;
    }

    case 'LIKE':
    case 'NOT LIKE': {
      const v = (f.value ?? '').trim();
      if (!v) return null;
      // 用户输入的 % _ 当普通字符，避免「输入 50% 变成通配符」
      return `${col} ${f.op} '%${likeEscape(v)}%' ${escapeClause(kind)}`;
    }

    case 'BEGINS':
    case 'ENDS': {
      const v = (f.value ?? '').trim();
      if (!v) return null;
      const esc = likeEscape(v);
      const pat = f.op === 'BEGINS' ? `${esc}%` : `%${esc}`;
      return `${col} LIKE '${pat}' ${escapeClause(kind)}`;
    }

    default: {
      const v = (f.value ?? '').trim();
      if (!v) return null;
      // 数字列 + 非数字输入 → 按字符串比较，让数据库自己报错而不是静默返回空
      if (numeric && /^-?\d+(\.\d+)?$/.test(v)) return `${col} ${f.op} ${v}`;
      return `${col} ${f.op} ${lit(v)}`;
    }
  }
}

/** 把一组筛选编译成 WHERE 片段（AND 连接） */
export function compileFilters(
  filters: ColFilter[],
  columns: ColumnMeta[],
  kind: DbKind | string,
): string {
  return filters
    .map((f) => compileFilter(f, columns, kind))
    .filter((x): x is string => !!x)
    .join(' AND ');
}

/** 筛选条件的可读描述（chips 上显示） */
export function describeFilter(f: ColFilter): string {
  const op = OP_LABEL[f.op] ?? f.op;
  if (f.op === 'IS NULL' || f.op === 'IS NOT NULL') return `${f.column} ${op}`;
  if (f.op === 'IN') {
    const n = (f.values ?? []).length;
    const nul = f.includeNull ? ' + 空' : '';
    return `${f.column} 属于 ${n} 个值${nul}`;
  }
  if (f.op === 'BETWEEN') return `${f.column} 介于 ${f.value} ~ ${f.value2}`;
  return `${f.column} ${op} ${f.value}`;
}

/**
 * 从旧格式（列名 -> 裸文本）迁移。
 *
 * 旧版筛选行支持 `>100` / `NULL` / `abc` 这类简写，这里翻译成结构化筛选，
 * 保证老用户升级后行为不变。
 */
export function fromLegacy(
  legacy: Record<string, string>,
  columns: ColumnMeta[],
): ColFilter[] {
  const out: ColFilter[] = [];
  for (const [column, raw] of Object.entries(legacy)) {
    const v = (raw ?? '').trim();
    if (!v) continue;
    const upper = v.toUpperCase();
    if (upper === 'NULL') {
      out.push({ column, op: 'IS NULL', value: '' });
      continue;
    }
    if (upper === '!NULL' || upper === 'NOT NULL') {
      out.push({ column, op: 'IS NOT NULL', value: '' });
      continue;
    }
    const m = v.match(/^(>=|<=|<>|!=|>|<|=)\s*(.*)$/);
    if (m) {
      const op = (m[1] === '!=' ? '<>' : m[1]) as FilterOp;
      out.push({ column, op, value: m[2].trim() });
      continue;
    }
    const meta = columns.find((c) => c.name === column);
    const numeric = meta ? isNumericType(meta.type_name) : false;
    out.push({ column, op: numeric ? '=' : 'LIKE', value: v });
  }
  return out;
}
