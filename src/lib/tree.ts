/**
 * 对象树扁平化模型。
 *
 * 把「库 → 分组 → 表 → 列」摊平成一维数组，渲染和键盘导航都基于它：
 * - 渲染只需遍历一次，避免深层嵌套 JSX
 * - 键盘导航可以按 index 上下移动
 *
 * 纯函数，便于单测（见 tree.test.ts）。
 */

export interface TreeInput {
  databases: string[];
  /** 库 -> 表清单 */
  tablesByDb: Record<
    string,
    {
      name: string;
      kind: string;
      rows?: number | null;
      comment?: string | null;
      engine?: string | null;
    }[]
  >;
  /** `db.table` -> 列清单 */
  columnsByTable: Record<string, { name: string; type_name: string; key?: string }[]>;
  expandedDbs: string[];
  /** 已折叠的分组 key：`db:kind` */
  closedGroups: string[];
  expandedTables: string[];
  /** 过滤词（小写） */
  filter: string;
}

export type TreeNode =
  | { type: 'db'; key: string; depth: number; db: string; expanded: boolean; count: number }
  | {
      type: 'group';
      key: string;
      depth: number;
      db: string;
      kind: string;
      label: string;
      icon: string;
      count: number;
      expanded: boolean;
    }
  | {
      type: 'table';
      key: string;
      depth: number;
      db: string;
      table: string;
      kind: string;
      icon: string;
      rows?: number | null;
      /** 表注释（Navicat 在节点上显示，鼠标悬停看全文） */
      comment?: string | null;
      /** 存储引擎（MySQL InnoDB / PG heap / SQLite sqlite） */
      engine?: string | null;
      expanded: boolean;
      tableLike: boolean;
    }
  | {
      type: 'column';
      key: string;
      depth: number;
      db: string;
      table: string;
      column: string;
      typeName: string;
      isPk: boolean;
    };

export interface GroupDef {
  kind: string;
  label: string;
  icon: string;
}

export function buildTree(input: TreeInput, groups: GroupDef[]): TreeNode[] {
  const out: TreeNode[] = [];
  const f = input.filter.trim().toLowerCase();
  const match = (s: string) => !f || s.toLowerCase().includes(f);

  for (const db of input.databases) {
    const dbHit = match(db);
    const tables = input.tablesByDb[db];
    // 库名命中 → 显示全部表；否则只显示命中的表；都没有就跳过整个库
    const visible = (name: string) => !f || dbHit || match(name);
    const anyVisible = (tables ?? []).some((t) => visible(t.name));
    // 注意：没有过滤词时必须无条件显示库节点。
    // 表清单是懒加载的（展开库才拉），刚连上时 tablesByDb 全是空的，
    // 如果这里按「有没有表」来跳过，整棵树会变成空的。
    if (f && !dbHit && !anyVisible) continue;
    const dbOpen = input.expandedDbs.includes(db);
    out.push({
      type: 'db',
      key: `db:${db}`,
      depth: 0,
      db,
      expanded: dbOpen,
      count: tables?.length ?? 0,
    });
    if (!dbOpen) continue;

    for (const g of groups) {
      const items = (tables ?? []).filter((t) => t.kind === g.kind && visible(t.name));
      if (!items.length) continue;
      const gKey = `${db}:${g.kind}`;
      // 有过滤词时强制展开，方便直接看到命中项
      const gOpen = !!f || !input.closedGroups.includes(gKey);
      out.push({
        type: 'group',
        key: `grp:${gKey}`,
        depth: 1,
        db,
        kind: g.kind,
        label: g.label,
        icon: g.icon,
        count: items.length,
        expanded: gOpen,
      });
      if (!gOpen) continue;

      for (const t of items) {
        const tKey = `${db}.${t.name}`;
        const tableLike = t.kind === 'table' || t.kind === 'view';
        const tOpen = tableLike && input.expandedTables.includes(tKey);
        out.push({
          type: 'table',
          key: `tbl:${tKey}`,
          depth: 2,
          db,
          table: t.name,
          kind: t.kind,
          icon: g.icon,
          rows: t.rows,
          comment: t.comment ?? null,
          engine: t.engine ?? null,
          expanded: tOpen,
          tableLike,
        });
        if (!tOpen) continue;
        for (const c of input.columnsByTable[tKey] ?? []) {
          out.push({
            type: 'column',
            key: `col:${tKey}.${c.name}`,
            depth: 3,
            db,
            table: t.name,
            column: c.name,
            typeName: c.type_name,
            isPk: c.key === 'PRI',
          });
        }
      }
    }
  }
  return out;
}

/** 找某个节点的父节点下标（用于 ArrowLeft） */
export function parentIndex(nodes: TreeNode[], i: number): number {
  const cur = nodes[i];
  if (!cur || cur.depth === 0) return -1;
  for (let k = i - 1; k >= 0; k--) {
    if (nodes[k].depth < cur.depth) return k;
  }
  return -1;
}

/** 找某个节点的第一个子节点下标（用于 ArrowRight） */
export function firstChildIndex(nodes: TreeNode[], i: number): number {
  const cur = nodes[i];
  const next = nodes[i + 1];
  if (!cur || !next) return -1;
  return next.depth > cur.depth ? i + 1 : -1;
}
