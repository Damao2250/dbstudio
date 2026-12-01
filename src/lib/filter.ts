import type { ColumnMeta, DbKind } from './types';

/** 按方言引用标识符 */
export function quoteIdent(name: string, kind: DbKind | string): string {
  if (kind === 'sqlserver') return `[${name.replace(/]/g, ']]')}]`;
  if (kind === 'redis' || kind === 'mongodb')
    return `\`${name.replace(/`/g, '``')}\``;
  return kind === 'mysql' || kind === 'mariadb'
    ? `\`${name.replace(/`/g, '``')}\``
    : `"${name.replace(/"/g, '""')}"`;
}

const NUMERIC = /(int|decimal|numeric|float|double|real|serial|money|bit)/i;

function isNumericType(t: string): boolean {
  return NUMERIC.test(t);
}

function sqlLiteral(v: string): string {
  if (/^-?\d+(\.\d+)?$/.test(v)) return v;
  return `'${v.replace(/'/g, "''")}'`;
}

/**
 * 把「列头筛选行」的输入编译成 WHERE 片段。
 *
 * 支持语法：
 *   abc        → 文本列 LIKE '%abc%'；数字列 = abc
 *   >100 <100 >=1 <=9 =5 !=3 <>3
 *   NULL / !NULL
 */
export function buildColumnFilter(
  filters: Record<string, string>,
  columns: ColumnMeta[],
  kind: DbKind | string,
): string {
  const parts: string[] = [];
  for (const [name, raw] of Object.entries(filters)) {
    const v = (raw ?? '').trim();
    if (!v) continue;
    const col = quoteIdent(name, kind);
    const meta = columns.find((c) => c.name === name);
    const numeric = meta ? isNumericType(meta.type_name) : false;

    const upper = v.toUpperCase();
    if (upper === 'NULL') {
      parts.push(`${col} IS NULL`);
      continue;
    }
    if (upper === '!NULL' || upper === 'NOT NULL') {
      parts.push(`${col} IS NOT NULL`);
      continue;
    }

    const m = v.match(/^(>=|<=|<>|!=|>|<|=)\s*(.*)$/);
    if (m) {
      const op = m[1] === '!=' ? '<>' : m[1];
      const val = m[2].trim();
      if (!val) continue;
      parts.push(`${col} ${op} ${sqlLiteral(val)}`);
      continue;
    }

    if (numeric) {
      parts.push(`${col} = ${sqlLiteral(v)}`);
    } else {
      parts.push(`${col} LIKE '%${v.replace(/'/g, "''")}%'`);
    }
  }
  return parts.join(' AND ');
}

/**
 * 合并「原始 WHERE」与「列头筛选」。
 *
 * 两边都必须加括号：用户写 `a OR b` 时，直接拼成 `a OR b AND c = 1`
 * 会因为 AND 优先级更高而变成 `a OR (b AND c = 1)`，返回错误数据。
 */
export function mergeFilter(
  raw: string,
  colFilters: Record<string, string>,
  columns: ColumnMeta[],
  kind: DbKind | string,
): string {
  const a = raw.trim();
  const b = buildColumnFilter(colFilters, columns, kind);
  const parts: string[] = [];
  if (a) parts.push(`(${a})`);
  if (b) parts.push(`(${b})`);
  return parts.join(' AND ');
}
