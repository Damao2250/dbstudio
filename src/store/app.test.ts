import { beforeEach, describe, expect, it, vi } from 'vitest';

// store 会 import api（依赖 Tauri），测试里整体打桩
vi.mock('../lib/api', () => ({
  api: {
    connectionsList: vi.fn(async () => []),
    metaDatabases: vi.fn(async () => []),
    metaTables: vi.fn(async () => []),
    metaColumns: vi.fn(async () => []),
    schemaSnapshot: vi.fn(async () => []),
  },
}));

import { dirtyQueryTabs, useApp } from './app';
import type { Tab } from './app';

const tab = (id: string, title = id): Tab => ({
  id,
  kind: 'query',
  title,
  sql: '',
  resultSets: [],
  activeSet: 0,
  running: false,
  queryId: null,
  status: '',
  error: null,
});

const reset = (tabs: Tab[], activeTabId: string | null) =>
  useApp.setState({ tabs, activeTabId, closedTabs: [] });

describe('标签关闭', () => {
  beforeEach(() => reset([tab('a'), tab('b'), tab('c')], 'b'));

  it('关闭非当前标签，当前不变', () => {
    useApp.getState().closeTab('a');
    const s = useApp.getState();
    expect(s.tabs.map((t) => t.id)).toEqual(['b', 'c']);
    expect(s.activeTabId).toBe('b');
  });

  it('关闭当前标签，优先激活右边', () => {
    useApp.getState().closeTab('b');
    const s = useApp.getState();
    expect(s.tabs.map((t) => t.id)).toEqual(['a', 'c']);
    expect(s.activeTabId).toBe('c');
  });

  it('关闭最后一个标签，激活左边', () => {
    useApp.getState().closeTab('c');
    expect(useApp.getState().activeTabId).toBe('b');
  });

  it('关闭唯一标签后没有活动标签', () => {
    reset([tab('a')], 'a');
    useApp.getState().closeTab('a');
    const s = useApp.getState();
    expect(s.tabs).toEqual([]);
    expect(s.activeTabId).toBeNull();
  });

  it('关闭的标签进入 closedTabs', () => {
    useApp.getState().closeTab('b');
    expect(useApp.getState().closedTabs.map((t) => t.id)).toEqual(['b']);
  });

  it('closedTabs 最多保留 20 个', () => {
    const many = Array.from({ length: 30 }, (_, i) => tab(`t${i}`));
    reset(many, 't0');
    for (let i = 0; i < 30; i++) useApp.getState().closeTab(`t${i}`);
    expect(useApp.getState().closedTabs.length).toBe(20);
  });
});

describe('重开标签', () => {
  beforeEach(() => reset([tab('a'), tab('b')], 'a'));

  it('Ctrl+Shift+T 恢复刚关闭的标签', () => {
    useApp.getState().closeTab('b');
    const closed = useApp.getState().closedTabs[0];
    useApp.getState().reopenTab(closed);
    const s = useApp.getState();
    expect(s.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    expect(s.activeTabId).toBe('b');
    expect(s.closedTabs).toEqual([]);
  });

  it('重开已存在的标签只切换不重复添加', () => {
    useApp.getState().reopenTab(tab('a'));
    expect(useApp.getState().tabs.length).toBe(2);
    expect(useApp.getState().activeTabId).toBe('a');
  });
});

describe('批量关闭', () => {
  beforeEach(() => reset([tab('a'), tab('b'), tab('c'), tab('d')], 'b'));

  it('关闭其他', () => {
    useApp.getState().closeOtherTabs('b');
    const s = useApp.getState();
    expect(s.tabs.map((t) => t.id)).toEqual(['b']);
    expect(s.activeTabId).toBe('b');
  });

  it('关闭右侧所有', () => {
    useApp.getState().closeTabsToRight('b');
    const s = useApp.getState();
    expect(s.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    expect(s.activeTabId).toBe('b');
  });

  it('关闭右侧时若当前在右侧，激活保留的最后一个', () => {
    reset([tab('a'), tab('b'), tab('c')], 'c');
    useApp.getState().closeTabsToRight('a');
    const s = useApp.getState();
    expect(s.tabs.map((t) => t.id)).toEqual(['a']);
    expect(s.activeTabId).toBe('a');
  });

  it('全部关闭', () => {
    useApp.getState().closeAllTabs();
    const s = useApp.getState();
    expect(s.tabs).toEqual([]);
    expect(s.activeTabId).toBeNull();
  });
});

describe('拖拽排序', () => {
  beforeEach(() => reset([tab('a'), tab('b'), tab('c')], 'a'));

  it('往后拖', () => {
    useApp.getState().moveTab(0, 2);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b', 'c', 'a']);
  });

  it('往前拖', () => {
    useApp.getState().moveTab(2, 0);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['c', 'a', 'b']);
  });

  it('活动标签不因排序改变', () => {
    useApp.getState().moveTab(0, 2);
    expect(useApp.getState().activeTabId).toBe('a');
  });

  it('越界或原地不动时忽略', () => {
    useApp.getState().moveTab(0, 0);
    useApp.getState().moveTab(-1, 1);
    useApp.getState().moveTab(1, 99);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('网格选中数', () => {
  it('可写入并清零', () => {
    useApp.getState().setGridSelCount(7);
    expect(useApp.getState().gridSelCount).toBe(7);
    useApp.getState().setGridSelCount(0);
    expect(useApp.getState().gridSelCount).toBe(0);
  });
});

describe('expandDb 幂等性', () => {
  beforeEach(() => {
    useApp.setState({
      sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0', database: 'shop' } },
      activeConnId: 'c1',
      session: { session_id: 's1', kind: 'mysql', version: '8.0', database: 'shop' },
      databases: ['shop', 'other'],
      tablesByDb: {},
      expandedDbs: [],
      error: null,
    });
  });

  it('连续调用两次只展开一次（StrictMode 双跑不折叠）', async () => {
    await useApp.getState().expandDb('shop');
    expect(useApp.getState().expandedDbs).toEqual(['shop']);
    await useApp.getState().expandDb('shop');
    expect(useApp.getState().expandedDbs).toEqual(['shop']);
  });

  it('已展开的库再调用不会折叠', async () => {
    useApp.setState({ expandedDbs: ['shop'] });
    await useApp.getState().expandDb('shop');
    expect(useApp.getState().expandedDbs).toContain('shop');
  });

  it('对比：toggleDb 是不幂等的（这正是不能拿它做自动展开的原因）', async () => {
    await useApp.getState().toggleDb('shop');
    expect(useApp.getState().expandedDbs).toEqual(['shop']);
    await useApp.getState().toggleDb('shop');
    expect(useApp.getState().expandedDbs).toEqual([]);
  });
});

describe('dirtyQueryTabs（关闭窗口前的未保存检测）', () => {
  const mk = (over: Partial<Tab>): Tab => ({
    id: 'x',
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
  });

  it('空 SQL 不算脏', () => {
    expect(dirtyQueryTabs([mk({ sql: '' })])).toHaveLength(0);
    expect(dirtyQueryTabs([mk({ sql: '   \n ' })])).toHaveLength(0);
  });

  it('新建标签的初始 SQL 视为已保存', () => {
    expect(dirtyQueryTabs([mk({ sql: 'SELECT 1', savedSql: 'SELECT 1' })])).toHaveLength(0);
  });

  it('改过之后算脏', () => {
    expect(dirtyQueryTabs([mk({ sql: 'SELECT 2', savedSql: 'SELECT 1' })])).toHaveLength(1);
  });

  it('从未保存过（savedSql 缺失）且非空 → 脏', () => {
    expect(dirtyQueryTabs([mk({ sql: 'SELECT 1' })])).toHaveLength(1);
  });

  it('非查询标签永远不算脏', () => {
    expect(
      dirtyQueryTabs([mk({ kind: 'data', sql: 'SELECT 1' }), mk({ kind: 'ddl', sql: 'x' })]),
    ).toHaveLength(0);
  });

  it('多个脏标签全部返回', () => {
    const tabs = [
      mk({ id: 'a', sql: 'A' }),
      mk({ id: 'b', sql: 'B', savedSql: 'B' }),
      mk({ id: 'c', sql: 'C' }),
    ];
    expect(dirtyQueryTabs(tabs).map((t) => t.id)).toEqual(['a', 'c']);
  });
});
