/**
 * 可视化查询生成器：把「选表 + 选列 + 连接 + 条件」翻译成 SQL。
 *
 * 纯函数，便于单测（见 queryBuilder.test.ts）。
 */

export type JoinType = 'INNER' | 'LEFT' | 'RIGHT';

export interface QbTable {
  /** 库名（可空，空则不限定） */
  db?: string;
  name: string;
  /** 别名，空则用表名 */
  alias?: string;
  /** 勾选的列；空数组表示 `*` */
  columns: string[];
}

export interface QbJoin {
  leftTable: string;
  leftCol: string;
  rightTable: string;
  rightCol: string;
  type: JoinType;
}

export interface QbWhere {
  table: string;
  column: string;
  /** `=` `<>` `>` `>=` `<` `<=` `LIKE` `NOT LIKE` `IN` `IS NULL` `IS NOT NULL` */
  op: string;
  value: string;
}

export interface QbOrder {
  table: string;
  column: string;
  dir: 'ASC' | 'DESC';
}

export interface QbSpec {
  tables: QbTable[];
  joins: QbJoin[];
  where: QbWhere[];
  order: QbOrder[];
  limit: number | null;
  distinct: boolean;
}

const NUM_RE = /^-?\d+(\.\d+)?$/;

/** 值字面量：数字不加引号，NULL 用关键字，其余按方言转义 */
export function literal(value: string, quoteStr: (s: string) => string): string {
  const v = value.trim();
  if (!v) return "''";
  if (v.toUpperCase() === 'NULL') return 'NULL';
  if (NUM_RE.test(v)) return v;
  return quoteStr(v);
}

/** 表引用：`db`.`tbl` `alias` */
export function tableRef(t: QbTable, q: (s: string) => string): string {
  const base = t.db ? `${q(t.db)}.${q(t.name)}` : q(t.name);
  const alias = (t.alias ?? '').trim();
  return alias && alias !== t.name ? `${base} ${q(alias)}` : base;
}

/** 列引用：`alias`.`col` */
export function colRef(table: string, col: string, q: (s: string) => string): string {
  return `${q(table)}.${q(col)}`;
}

export function buildSql(spec: QbSpec, q: (s: string) => string, quoteStr: (s: string) => string): string {
  if (spec.tables.length === 0) return '';

  const aliasOf = (name: string) => {
    const t = spec.tables.find((x) => x.name === name);
    return (t?.alias ?? '').trim() || name;
  };

  // ---- SELECT
  const cols: string[] = [];
  for (const t of spec.tables) {
    const alias = (t.alias ?? '').trim() || t.name;
    if (t.columns.length === 0) {
      cols.push(`${q(alias)}.*`);
    } else {
      for (const c of t.columns) cols.push(colRef(alias, c, q));
    }
  }
  const head = `SELECT ${spec.distinct ? 'DISTINCT ' : ''}${cols.join(',\n       ')}`;

  // ---- FROM + JOIN
  const first = spec.tables[0];
  let sql = `${head}\nFROM ${tableRef(first, q)}`;

  for (let i = 1; i < spec.tables.length; i++) {
    const t = spec.tables[i];
    const join = spec.joins.find(
      (j) => j.rightTable === t.name || j.leftTable === t.name,
    );
    if (!join) {
      // 没有连接条件 → 交叉连接
      sql += `\nCROSS JOIN ${tableRef(t, q)}`;
      continue;
    }
    const on =
      join.leftTable === t.name
        ? `${colRef(aliasOf(join.leftTable), join.leftCol, q)} = ${colRef(
            aliasOf(join.rightTable),
            join.rightCol,
            q,
          )}`
        : `${colRef(aliasOf(join.leftTable), join.leftCol, q)} = ${colRef(
            aliasOf(join.rightTable),
            join.rightCol,
            q,
          )}`;
    sql += `\n${join.type} JOIN ${tableRef(t, q)} ON ${on}`;
  }

  // ---- WHERE
  if (spec.where.length > 0) {
    const conds = spec.where
      .filter((w) => w.column)
      .map((w) => {
        const ref = colRef(aliasOf(w.table), w.column, q);
        const op = w.op.toUpperCase();
        if (op === 'IS NULL' || op === 'IS NOT NULL') return `${ref} ${op}`;
        if (op === 'IN') {
          const items = w.value
            .split(',')
            .map((s) => literal(s, quoteStr))
            .join(', ');
          return `${ref} IN (${items})`;
        }
        return `${ref} ${op} ${literal(w.value, quoteStr)}`;
      });
    if (conds.length) sql += `\nWHERE ${conds.join('\n  AND ')}`;
  }

  // ---- ORDER BY
  if (spec.order.length > 0) {
    const parts = spec.order
      .filter((o) => o.column)
      .map((o) => `${colRef(aliasOf(o.table), o.column, q)} ${o.dir}`);
    if (parts.length) sql += `\nORDER BY ${parts.join(', ')}`;
  }

  // ---- LIMIT
  if (spec.limit != null && spec.limit > 0) {
    sql += `\nLIMIT ${Math.floor(spec.limit)}`;
  }

  return `${sql};`;
}

/** 从已选表推断可用的连接条件（同名外键列） */
export function suggestJoins(tables: QbTable[], columnsOf: Record<string, string[]>): QbJoin[] {
  const out: QbJoin[] = [];
  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const a = tables[i];
      const b = tables[j];
      const ca = columnsOf[a.name] ?? [];
      const cb = columnsOf[b.name] ?? [];
      // 找 a 里形如 xxx_id 且 b 里有 id
      for (const col of ca) {
        if (col === 'id') continue;
        const guess = col.replace(/_id$/, '');
        if (cb.includes('id') && (guess === b.name || guess === b.name.replace(/s$/, ''))) {
          out.push({
            leftTable: a.name,
            leftCol: col,
            rightTable: b.name,
            rightCol: 'id',
            type: 'LEFT',
          });
          break;
        }
      }
      for (const col of cb) {
        if (col === 'id') continue;
        const guess = col.replace(/_id$/, '');
        if (ca.includes('id') && (guess === a.name || guess === a.name.replace(/s$/, ''))) {
          out.push({
            leftTable: b.name,
            leftCol: col,
            rightTable: a.name,
            rightCol: 'id',
            type: 'LEFT',
          });
          break;
        }
      }
    }
  }
  return out;
}
