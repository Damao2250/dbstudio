import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * store 回归测试：标签生命周期、数据加载竞态、筛选合并、错误处理。
 *
 * 这里只测「纯逻辑」，不碰真实 IPC（api 整体打桩）。
 */

const calls: { name: string; args: unknown[] }[] = [];
let dataPageImpl: (a: unknown) => Promise<unknown> = async () => ({
  columns: [],
  rows: [],
  total: 0,
  sql: '',
});

vi.mock('../lib/api', () => {
  const rec = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args });
    if (name === 'dataPage') return dataPageImpl(args[0]);
    return Promise.resolve(null);
  };
  const stub = new Proxy(
    {},
    { get: (_t, k) => (typeof k === 'string' ? rec(k) : undefined) },
  );
  return {
    api: stub,
    saveTextFile: () => Promise.resolve(0),
    formatSql: (s: string) => Promise.resolve(s),
  };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.resolve(null),
  Channel: class {
    onmessage: unknown = null;
  },
}));

import { dirtyQueryTabs, useApp } from './app';
import type { Tab } from './app';

const SESSION = {
  session_id: 's1',
  kind: 'mysql' as const,
  version: '8.0.45',
  database: 'shop',
};

const COLUMNS = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
];

function reset() {
  calls.length = 0;
  dataPageImpl = async () => ({ columns: COLUMNS, rows: [], total: 0, sql: 'SELECT 1' });
  useApp.setState({
    sessions: { c1: SESSION },
    activeConnId: 'c1',
    session: SESSION,
    connections: [],
    databases: ['shop'],
    tablesByDb: {},
    columnsByTable: {},
    expandedDbs: [],
    expandedTables: [],
    tabs: [],
    activeTabId: null,
    closedTabs: [],
    error: null,
    version: 0,
    gridSelCount: 0,
    theme: 'dark',
    resolvedTheme: 'dark',
  });
}

const mkTab = (over: Partial<Tab> = {}): Tab =>
  ({
    id: 't1',
    kind: 'query',
    title: 'q',
    sql: '',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...over,
  }) as Tab;

const mkDataTab = (over: Partial<Tab> = {}): Tab =>
  mkTab({
    kind: 'data',
    db: 'shop',
    table: 'orders',
    data: {
      columns: COLUMNS,
      rows: [],
      total: 0,
      sql: '',
      limit: 200,
      offset: 0,
      orderBy: '',
      filter: '',
      colFilters: {},
      filters: [],
      advFilter: null,
      pk: ['id'],
      loading: false,
    },
    ...over,
  });

describe('标签生命周期', () => {
  beforeEach(reset);

  it('新建查询标签：初始 SQL 视为已保存', () => {
    useApp.getState().openQueryTab('SELECT 1');
    const t = useApp.getState().tabs[0];
    expect(t.sql).toBe('SELECT 1');
    expect(t.savedSql).toBe('SELECT 1');
    expect(dirtyQueryTabs(useApp.getState().tabs)).toHaveLength(0);
  });

  it('同名标签复用，不重复打开', () => {
    useApp.getState().openQueryTab('a', '固定标题');
    useApp.getState().openQueryTab('b', '固定标题');
    expect(useApp.getState().tabs).toHaveLength(1);
    expect(useApp.getState().tabs[0].sql).toBe('a');
  });

  it('关闭标签后激活右边，没有右边则激活左边', () => {
    useApp.setState({
      tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' }), mkTab({ id: 'c' })],
      activeTabId: 'b',
    });
    useApp.getState().closeTab('b');
    expect(useApp.getState().activeTabId).toBe('c');
    useApp.getState().closeTab('c');
    expect(useApp.getState().activeTabId).toBe('a');
    useApp.getState().closeTab('a');
    expect(useApp.getState().activeTabId).toBeNull();
  });

  it('关闭的标签进 closedTabs，最多保留 20 个', () => {
    const tabs = Array.from({ length: 25 }, (_, i) => mkTab({ id: `t${i}` }));
    useApp.setState({ tabs, activeTabId: 't0' });
    for (let i = 0; i < 25; i++) useApp.getState().closeTab(`t${i}`);
    expect(useApp.getState().closedTabs.length).toBe(20);
  });

  it('closeOtherTabs / closeAllTabs / closeTabsToRight 都进 closedTabs', () => {
    useApp.setState({
      tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' }), mkTab({ id: 'c' })],
      activeTabId: 'a',
    });
    useApp.getState().closeTabsToRight('a');
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a']);
    expect(useApp.getState().closedTabs.map((t) => t.id)).toEqual(['b', 'c']);

    useApp.getState().closeAllTabs();
    expect(useApp.getState().tabs).toHaveLength(0);
    expect(useApp.getState().closedTabs.map((t) => t.id)).toEqual(['b', 'c', 'a']);
  });

  it('reopenTab 恢复已关闭标签并激活', () => {
    useApp.setState({ tabs: [mkTab({ id: 'a' })], activeTabId: 'a' });
    useApp.getState().closeTab('a');
    const closed = useApp.getState().closedTabs[0];
    useApp.getState().reopenTab(closed);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a']);
    expect(useApp.getState().activeTabId).toBe('a');
    expect(useApp.getState().closedTabs).toHaveLength(0);
  });

  it('moveTab 越界不崩', () => {
    useApp.setState({
      tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' })],
      activeTabId: 'a',
    });
    expect(() => useApp.getState().moveTab(-1, 0)).not.toThrow();
    expect(() => useApp.getState().moveTab(0, 99)).not.toThrow();
    expect(() => useApp.getState().moveTab(0, 0)).not.toThrow();
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('moveTab 正常换位', () => {
    useApp.setState({
      tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' }), mkTab({ id: 'c' })],
      activeTabId: 'a',
    });
    useApp.getState().moveTab(0, 2);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b', 'c', 'a']);
  });

  it('关闭正在运行的查询会请求取消后端查询', async () => {
    useApp.setState({
      tabs: [mkTab({ id: 'a', running: true, queryId: 'q-1' })],
      activeTabId: 'a',
    });
    useApp.getState().closeTab('a');
    await Promise.resolve();
    expect(calls.some((c) => c.name === 'queryCancel')).toBe(true);
  });
});

describe('数据加载', () => {
  beforeEach(reset);

  it('没有会话时 loadData 直接返回，不发请求', async () => {
    useApp.setState({
      sessions: {},
      activeConnId: null,
      session: null,
      tabs: [mkDataTab()],
      activeTabId: 't1',
    });
    await useApp.getState().loadData('t1');
    expect(calls.filter((c) => c.name === 'dataPage')).toHaveLength(0);
  });

  it('没有 data 的标签 loadData 直接返回', async () => {
    useApp.setState({ tabs: [mkTab({ id: 't1' })], activeTabId: 't1' });
    await useApp.getState().loadData('t1');
    expect(calls.filter((c) => c.name === 'dataPage')).toHaveLength(0);
  });

  it('竞态：慢请求的结果被丢弃，只保留最后一次', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });

    let resolveFirst: (v: unknown) => void = () => {};
    let n = 0;
    dataPageImpl = () => {
      n += 1;
      if (n === 1) {
        // 第一次请求故意挂起
        return new Promise((r) => {
          resolveFirst = r;
        });
      }
      return Promise.resolve({
        columns: COLUMNS,
        rows: [[{ t: 'Int', v: 2 }]],
        total: 1,
        sql: 'second',
      });
    };

    const p1 = useApp.getState().loadData('t1');
    const p2 = useApp.getState().loadData('t1', { offset: 200 });
    await p2;
    // 现在才让第一次请求返回
    resolveFirst({ columns: COLUMNS, rows: [[{ t: 'Int', v: 1 }]], total: 1, sql: 'first' });
    await p1;

    const d = useApp.getState().tabs[0].data!;
    expect(d.sql).toBe('second');
    expect(d.offset).toBe(200);
  });

  it('筛选三路合并：手写 WHERE + 列筛选 + 高级筛选', async () => {
    useApp.setState({
      tabs: [
        mkDataTab({
          data: {
            ...mkDataTab().data!,
            filter: 'a = 1 OR b = 2',
            filters: [{ column: 'name', op: 'LIKE', value: 'x' }],
            advFilter: {
              type: 'group',
              id: 'root',
              join: 'AND',
              children: [
                { type: 'cond', id: 'c1', column: 'id', op: '>', value: '5' },
              ],
            },
          },
        }),
      ],
      activeTabId: 't1',
    });
    await useApp.getState().loadData('t1');
    const call = calls.find((c) => c.name === 'dataPage');
    const where = (call?.args[0] as { filter: string }).filter;
    // 每一路都要有括号，避免 OR 优先级错乱
    expect(where).toContain('(a = 1 OR b = 2)');
    expect(where).toContain("(`name` LIKE");
    expect(where).toContain('(`id` > 5)');
    expect(where.split(' AND ').length).toBe(3);
  });

  it('加载失败时写入 error 且 loading 复位', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    dataPageImpl = () => Promise.reject(new Error('boom'));
    await useApp.getState().loadData('t1');
    const t = useApp.getState().tabs[0];
    expect(t.error).toContain('boom');
    expect(t.data?.loading).toBe(false);
  });

  it('setColumnFilter 会清掉同列的旧条件并重新加载', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    useApp.getState().setColumnFilter('t1', 'name', { column: 'name', op: '=', value: 'a' });
    useApp.getState().setColumnFilter('t1', 'name', { column: 'name', op: '=', value: 'b' });
    const f = useApp.getState().tabs[0].data!.filters;
    expect(f).toHaveLength(1);
    expect(f[0].value).toBe('b');
  });

  it('setColumnFilter(null) 清除该列', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    useApp.getState().setColumnFilter('t1', 'name', { column: 'name', op: '=', value: 'a' });
    useApp.getState().setColumnFilter('t1', 'name', null);
    expect(useApp.getState().tabs[0].data!.filters).toHaveLength(0);
  });

  it('clearColumnFilters 清空全部', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    useApp.getState().setColumnFilter('t1', 'name', { column: 'name', op: '=', value: 'a' });
    useApp.getState().setColumnFilter('t1', 'id', { column: 'id', op: '>', value: '1' });
    useApp.getState().clearColumnFilters('t1');
    expect(useApp.getState().tabs[0].data!.filters).toHaveLength(0);
  });

  it('setAdvFilter 设置与清除', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    const g = {
      type: 'group' as const,
      id: 'root',
      join: 'AND' as const,
      children: [{ type: 'cond' as const, id: 'c1', column: 'id', op: '>' as const, value: '1' }],
    };
    useApp.getState().setAdvFilter('t1', g);
    expect(useApp.getState().tabs[0].data!.advFilter).toEqual(g);
    useApp.getState().setAdvFilter('t1', null);
    expect(useApp.getState().tabs[0].data!.advFilter).toBeNull();
  });
});

describe('expandDb 幂等性', () => {
  beforeEach(reset);

  it('连续调用两次只展开一次', async () => {
    await useApp.getState().expandDb('shop');
    expect(useApp.getState().expandedDbs).toEqual(['shop']);
    await useApp.getState().expandDb('shop');
    expect(useApp.getState().expandedDbs).toEqual(['shop']);
  });

  it('toggleDb 不幂等（对比）', async () => {
    await useApp.getState().toggleDb('shop');
    expect(useApp.getState().expandedDbs).toEqual(['shop']);
    await useApp.getState().toggleDb('shop');
    expect(useApp.getState().expandedDbs).toEqual([]);
  });
});

describe('主题', () => {
  beforeEach(reset);

  it('setTheme 写入 localStorage', () => {
    useApp.getState().setTheme('light');
    expect(localStorage.getItem('dbstudio.theme')).toBe('light');
    expect(useApp.getState().theme).toBe('light');
  });

  it('setResolvedTheme 值不变时不触发更新', () => {
    useApp.setState({ resolvedTheme: 'dark' });
    const before = useApp.getState();
    useApp.getState().setResolvedTheme('dark');
    expect(useApp.getState()).toBe(before);
  });
});

describe('错误与状态', () => {
  beforeEach(reset);

  it('clearError 清空错误', () => {
    useApp.setState({ error: 'boom' });
    useApp.getState().clearError();
    expect(useApp.getState().error).toBeNull();
  });

  it('patchTab 对不存在的 id 是 no-op', () => {
    useApp.setState({ tabs: [mkTab({ id: 'a' })] });
    expect(() => useApp.getState().patchTab('nope', { status: 'x' })).not.toThrow();
    expect(useApp.getState().tabs).toHaveLength(1);
  });

  it('setGridSelCount 更新状态栏计数', () => {
    useApp.getState().setGridSelCount(5);
    expect(useApp.getState().gridSelCount).toBe(5);
  });
});

describe('dirtyQueryTabs', () => {
  it('空 SQL 不算脏', () => {
    expect(dirtyQueryTabs([mkTab({ sql: '  ' })])).toHaveLength(0);
  });

  it('改过之后算脏', () => {
    expect(dirtyQueryTabs([mkTab({ sql: 'B', savedSql: 'A' })])).toHaveLength(1);
  });

  it('非查询标签不算脏', () => {
    expect(dirtyQueryTabs([mkTab({ kind: 'data', sql: 'x' })])).toHaveLength(0);
  });
});
