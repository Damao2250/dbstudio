import { describe, expect, it } from 'vitest';

import { buildTree, firstChildIndex, parentIndex } from './tree';
import type { GroupDef, TreeInput } from './tree';

const GROUPS: GroupDef[] = [
  { kind: 'table', label: '表', icon: 'table' },
  { kind: 'view', label: '视图', icon: 'eye' },
  { kind: 'function', label: '函数', icon: 'function' },
];

const base = (over: Partial<TreeInput> = {}): TreeInput => ({
  databases: ['shop'],
  tablesByDb: {
    shop: [
      { name: 'orders', kind: 'table', rows: 10 },
      { name: 'users', kind: 'table', rows: 5 },
      { name: 'v_orders', kind: 'view' },
      { name: 'fn_total', kind: 'function' },
    ],
  },
  columnsByTable: {
    'shop.orders': [
      { name: 'id', type_name: 'int', key: 'PRI' },
      { name: 'amount', type_name: 'decimal' },
    ],
  },
  expandedDbs: ['shop'],
  closedGroups: [],
  expandedTables: [],
  filter: '',
  ...over,
});

describe('buildTree', () => {
  it('库折叠时只有库节点', () => {
    const n = buildTree(base({ expandedDbs: [] }), GROUPS);
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ type: 'db', db: 'shop', expanded: false });
  });

  it('展开库后出现分组，空分组不渲染', () => {
    const n = buildTree(base(), GROUPS);
    const groups = n.filter((x) => x.type === 'group');
    expect(groups.map((g) => (g as { label: string }).label)).toEqual(['表', '视图', '函数']);
  });

  it('分组折叠时不渲染表', () => {
    const n = buildTree(base({ closedGroups: ['shop:table'] }), GROUPS);
    const tables = n.filter((x) => x.type === 'table');
    // 只剩 view 和 function 下的
    expect(tables.map((t) => (t as { table: string }).table)).toEqual(['v_orders', 'fn_total']);
  });

  it('展开表后出现列，主键标记正确', () => {
    const n = buildTree(base({ expandedTables: ['shop.orders'] }), GROUPS);
    const cols = n.filter((x) => x.type === 'column');
    expect(cols).toHaveLength(2);
    expect(cols[0]).toMatchObject({ column: 'id', isPk: true, depth: 3 });
    expect(cols[1]).toMatchObject({ column: 'amount', isPk: false });
  });

  it('视图也能展开列', () => {
    const n = buildTree(
      base({
        expandedTables: ['shop.v_orders'],
        columnsByTable: { 'shop.v_orders': [{ name: 'x', type_name: 'int' }] },
      }),
      GROUPS,
    );
    expect(n.filter((x) => x.type === 'column')).toHaveLength(1);
  });

  it('过滤词命中表名时保留其库和分组', () => {
    const n = buildTree(base({ filter: 'order' }), GROUPS);
    const tables = n.filter((x) => x.type === 'table');
    expect(tables.map((t) => (t as { table: string }).table)).toEqual(['orders', 'v_orders']);
  });

  it('过滤词命中库名时保留整库', () => {
    const n = buildTree(base({ filter: 'sho' }), GROUPS);
    expect(n.filter((x) => x.type === 'table')).toHaveLength(4);
  });

  it('过滤时强制展开分组', () => {
    const n = buildTree(base({ filter: 'order', closedGroups: ['shop:table'] }), GROUPS);
    expect(n.filter((x) => x.type === 'table').length).toBeGreaterThan(0);
  });

  it('过滤无命中时为空', () => {
    expect(buildTree(base({ filter: 'zzz' }), GROUPS)).toEqual([]);
  });

  it('表清单还没加载时仍要显示库节点（懒加载回归）', () => {
    // 刚连上时 tablesByDb 是空的，不能因为「没有表」就把库藏起来
    const n = buildTree(
      base({ databases: ['a', 'b'], tablesByDb: {}, expandedDbs: [] }),
      GROUPS,
    );
    expect(n.filter((x) => x.type === 'db')).toHaveLength(2);
  });

  it('表清单未加载但库已展开时，也不显示空分组', () => {
    const n = buildTree(
      base({ databases: ['a'], tablesByDb: {}, expandedDbs: ['a'] }),
      GROUPS,
    );
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ type: 'db', db: 'a', expanded: true });
  });

  it('过滤时库名命中但表未加载，仍显示该库', () => {
    const n = buildTree(
      base({ databases: ['shop'], tablesByDb: {}, filter: 'sho' }),
      GROUPS,
    );
    expect(n.filter((x) => x.type === 'db')).toHaveLength(1);
  });

  it('深度正确', () => {
    const n = buildTree(base({ expandedTables: ['shop.orders'] }), GROUPS);
    expect(n[0].depth).toBe(0); // db
    expect(n[1].depth).toBe(1); // group
    expect(n[2].depth).toBe(2); // table
    expect(n[3].depth).toBe(3); // column
  });

  it('key 唯一', () => {
    const n = buildTree(base({ expandedTables: ['shop.orders'] }), GROUPS);
    const keys = n.map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('多库', () => {
    const n = buildTree(
      base({
        databases: ['a', 'b'],
        tablesByDb: { a: [{ name: 't', kind: 'table' }], b: [{ name: 'u', kind: 'table' }] },
        expandedDbs: ['a', 'b'],
      }),
      GROUPS,
    );
    expect(n.filter((x) => x.type === 'db')).toHaveLength(2);
  });
});

describe('导航辅助', () => {
  const nodes = buildTree(base({ expandedTables: ['shop.orders'] }), GROUPS);
  // 0 db / 1 grp:table / 2 orders / 3 col:id / 4 col:amount / 5 users / 6 grp:view ...

  it('parentIndex 找到上一层', () => {
    expect(parentIndex(nodes, 2)).toBe(1); // orders -> 表分组
    expect(parentIndex(nodes, 1)).toBe(0); // 分组 -> 库
    expect(parentIndex(nodes, 0)).toBe(-1); // 库没有父
  });

  it('parentIndex 对列找到所属表', () => {
    expect(parentIndex(nodes, 3)).toBe(2);
  });

  it('firstChildIndex 只在展开时返回', () => {
    expect(firstChildIndex(nodes, 0)).toBe(1); // 库 -> 第一个分组
    expect(firstChildIndex(nodes, 2)).toBe(3); // orders -> 第一列
    // 列没有子节点
    expect(firstChildIndex(nodes, 3)).toBe(-1);
  });

  it('折叠的节点没有子节点', () => {
    const collapsed = buildTree(base({ expandedDbs: [] }), GROUPS);
    expect(firstChildIndex(collapsed, 0)).toBe(-1);
  });
});

describe('表节点的引擎与注释', () => {
  it('引擎与注释透传到表节点', () => {
    const n = buildTree(
      base({
        tablesByDb: {
          shop: [
            { name: 'orders', kind: 'table', rows: 10, engine: 'InnoDB', comment: '订单表' },
          ],
        },
      }),
      GROUPS,
    );
    const t = n.find((x) => x.type === 'table');
    expect(t).toMatchObject({ table: 'orders', engine: 'InnoDB', comment: '订单表' });
  });

  it('缺引擎 / 注释时是 null，不是 undefined（渲染层统一判空）', () => {
    const n = buildTree(base(), GROUPS);
    const t = n.find((x) => x.type === 'table' && x.table === 'orders');
    expect(t && 'engine' in t ? t.engine : 'missing').toBeNull();
    expect(t && 'comment' in t ? t.comment : 'missing').toBeNull();
  });

  it('过滤时按表名匹配，不影响引擎字段', () => {
    const n = buildTree(
      base({
        filter: 'orders',
        tablesByDb: {
          shop: [
            { name: 'orders', kind: 'table', engine: 'InnoDB' },
            { name: 'users', kind: 'table', engine: 'InnoDB' },
          ],
        },
      }),
      GROUPS,
    );
    const tables = n.filter((x) => x.type === 'table');
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({ table: 'orders', engine: 'InnoDB' });
  });
});
