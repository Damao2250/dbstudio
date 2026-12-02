import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 多连接并行：同时连上多个库，切换时各自的树状态原样恢复，
 * 断开一个不影响其他连接。
 */

const calls: { name: string; args: unknown[] }[] = [];
let impls: Record<string, (...a: unknown[]) => Promise<unknown>> = {};

vi.mock('../lib/api', () => {
  const rec = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args });
    const fn = impls[name];
    return fn ? fn(...args) : Promise.resolve(null);
  };
  const stub = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? rec(k) : undefined) });
  return {
    api: stub,
    queryParamsScan: async () => [],
    queryParamsApply: async (_sid: string, sql: string) => sql,
    favoriteList: async () => [],
    favoriteSave: async () => null,
    favoriteDelete: async () => undefined,
  };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.resolve(null),
  Channel: class {
    onmessage: unknown = null;
  },
}));

import { useApp, EMPTY_TREE } from './app';

const sess = (id: string, db: string, version = '8.0.45') => ({
  session_id: id,
  kind: 'mysql' as const,
  version,
  database: db,
});

const TABLES = {
  shop: [{ name: 'orders', kind: 'table', rows: 1, comment: null }],
  analytics: [{ name: 'events', kind: 'table', rows: 2, comment: null }],
};

function reset() {
  calls.length = 0;
  impls = {
    sessionOpen: async (id) => (id === 'c1' ? sess('s1', 'shop') : sess('s2', 'analytics', '8.0.36')),
    sessionClose: async () => undefined,
    metaDatabases: async (sid) => (sid === 's1' ? ['shop', 'other'] : ['analytics']),
    metaTables: async (_sid: unknown, db: unknown) =>
      TABLES[db as keyof typeof TABLES] ?? [],
    metaColumns: async () => [
      { name: 'id', type_name: 'int', key: 'PRI', nullable: false, default: null, extra: '', comment: null },
    ],
    schemaSnapshot: async () => [{ name: 'orders', columns: ['id'] }],
    dataPage: async () => ({ columns: [], rows: [], total: 0, sql: 'SELECT 1' }),
    metaPrimaryKey: async () => ['id'],
  };
  useApp.setState({
    connections: [],
    sessions: {},
    activeConnId: null,
    connectingIds: [],
    session: null,
    connecting: false,
    ...EMPTY_TREE,
    treeByConn: {},
    schemaCacheByConn: {},
    schemaCache: {},
    tabs: [],
    activeTabId: null,
    closedTabs: [],
    error: null,
    version: 0,
    gridSelCount: 0,
    status: '未连接',
  });
}

beforeEach(reset);

describe('并行连接', () => {
  it('可以同时连上两个连接', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    const st = useApp.getState();
    expect(Object.keys(st.sessions).sort()).toEqual(['c1', 'c2']);
    expect(st.sessions.c1.session_id).toBe('s1');
    expect(st.sessions.c2.session_id).toBe('s2');
  });

  it('后连的成为活动连接', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    expect(useApp.getState().activeConnId).toBe('c2');
    expect(useApp.getState().session?.session_id).toBe('s2');
  });

  it('并行连接时两个请求都会发出', async () => {
    await Promise.all([
      useApp.getState().connect('c1'),
      useApp.getState().connect('c2'),
    ]);
    expect(calls.filter((c) => c.name === 'sessionOpen')).toHaveLength(2);
    expect(Object.keys(useApp.getState().sessions).sort()).toEqual(['c1', 'c2']);
  });

  it('重复 connect 同一个连接不会重连', async () => {
    await useApp.getState().connect('c1');
    const n = calls.filter((c) => c.name === 'sessionOpen').length;
    await useApp.getState().connect('c1');
    expect(calls.filter((c) => c.name === 'sessionOpen')).toHaveLength(n);
  });

  it('connect 已连接的连接只是切过去', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    expect(useApp.getState().activeConnId).toBe('c2');
    await useApp.getState().connect('c1');
    expect(useApp.getState().activeConnId).toBe('c1');
  });

  it('isConnected 反映真实状态', async () => {
    expect(useApp.getState().isConnected('c1')).toBe(false);
    await useApp.getState().connect('c1');
    expect(useApp.getState().isConnected('c1')).toBe(true);
    expect(useApp.getState().isConnected('c2')).toBe(false);
  });

  it('连接中时 connectingIds 有值，完成后清掉', async () => {
    let release: (v: unknown) => void = () => {};
    impls.sessionOpen = () => new Promise((r) => (release = r));
    const p = useApp.getState().connect('c1');
    expect(useApp.getState().connectingIds).toContain('c1');
    expect(useApp.getState().connecting).toBe(true);
    release(sess('s1', 'shop'));
    await p;
    expect(useApp.getState().connectingIds).not.toContain('c1');
    expect(useApp.getState().connecting).toBe(false);
  });

  it('一个连接失败不影响另一个', async () => {
    impls.sessionOpen = async (id) => {
      if (id === 'c2') throw new Error('拒绝连接');
      return sess('s1', 'shop');
    };
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    const st = useApp.getState();
    expect(Object.keys(st.sessions)).toEqual(['c1']);
    expect(st.error).toContain('拒绝连接');
    // 活动连接仍是 c1
    expect(st.activeConnId).toBe('c1');
  });
});

describe('切换连接保持状态', () => {
  it('切换后树状态原样恢复', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().expandDb('shop');
    expect(useApp.getState().databases).toEqual(['shop', 'other']);
    expect(useApp.getState().tablesByDb.shop).toHaveLength(1);

    await useApp.getState().connect('c2');
    expect(useApp.getState().databases).toEqual(['analytics']);
    expect(useApp.getState().tablesByDb.shop).toBeUndefined();

    // 切回 c1，之前的展开状态和表清单都还在
    useApp.getState().setActiveConn('c1');
    const st = useApp.getState();
    expect(st.databases).toEqual(['shop', 'other']);
    expect(st.expandedDbs).toContain('shop');
    expect(st.tablesByDb.shop).toHaveLength(1);
  });

  it('切换不会重新请求元数据', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().expandDb('shop');
    await useApp.getState().connect('c2');
    const n = calls.filter((c) => c.name === 'metaTables').length;
    useApp.getState().setActiveConn('c1');
    expect(calls.filter((c) => c.name === 'metaTables')).toHaveLength(n);
  });

  it('切换不会关闭会话', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    useApp.getState().setActiveConn('c1');
    useApp.getState().setActiveConn('c2');
    expect(calls.filter((c) => c.name === 'sessionClose')).toHaveLength(0);
  });

  it('切换后 session 指向对应会话', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    useApp.getState().setActiveConn('c1');
    expect(useApp.getState().session?.session_id).toBe('s1');
    useApp.getState().setActiveConn('c2');
    expect(useApp.getState().session?.session_id).toBe('s2');
  });

  it('切到同一个连接是空操作', async () => {
    await useApp.getState().connect('c1');
    const before = useApp.getState();
    useApp.getState().setActiveConn('c1');
    expect(useApp.getState().activeConnId).toBe(before.activeConnId);
  });

  it('列的展开状态也按连接隔离', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().expandDb('shop');
    await useApp.getState().toggleTable('shop', 'orders');
    expect(useApp.getState().columnsByTable['shop.orders']).toHaveLength(1);

    await useApp.getState().connect('c2');
    expect(useApp.getState().columnsByTable['shop.orders']).toBeUndefined();

    useApp.getState().setActiveConn('c1');
    expect(useApp.getState().expandedTables).toContain('shop.orders');
    expect(useApp.getState().columnsByTable['shop.orders']).toHaveLength(1);
  });

  it('schema 补全缓存按连接隔离', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().loadSchema('shop');
    expect(useApp.getState().schemaCache.shop).toBeTruthy();

    await useApp.getState().connect('c2');
    expect(useApp.getState().schemaCache.shop).toBeUndefined();

    useApp.getState().setActiveConn('c1');
    expect(useApp.getState().schemaCache.shop).toBeTruthy();
  });
});

describe('断开连接', () => {
  it('断开非活动连接不影响活动连接', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    expect(useApp.getState().activeConnId).toBe('c2');
    await useApp.getState().disconnect('c1');
    const st = useApp.getState();
    expect(Object.keys(st.sessions)).toEqual(['c2']);
    expect(st.activeConnId).toBe('c2');
    expect(st.session?.session_id).toBe('s2');
  });

  it('断开活动连接会切到剩下的连接', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    await useApp.getState().disconnect('c2');
    const st = useApp.getState();
    expect(st.activeConnId).toBe('c1');
    expect(st.session?.session_id).toBe('s1');
    expect(st.databases).toEqual(['shop', 'other']);
  });

  it('断开最后一个连接回到未连接', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().disconnect('c1');
    const st = useApp.getState();
    expect(st.activeConnId).toBeNull();
    expect(st.session).toBeNull();
    expect(st.databases).toEqual([]);
    expect(st.status).toBe('未连接');
  });

  it('只关掉属于该连接的标签', async () => {
    await useApp.getState().connect('c1');
    useApp.getState().openQueryTab('SELECT 1');
    await useApp.getState().connect('c2');
    useApp.getState().openQueryTab('SELECT 2');
    expect(useApp.getState().tabs).toHaveLength(2);

    await useApp.getState().disconnect('c1');
    const tabs = useApp.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].connId).toBe('c2');
  });

  it('断开后清掉该连接的树缓存', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().expandDb('shop');
    await useApp.getState().disconnect('c1');
    expect(useApp.getState().treeByConn.c1).toBeUndefined();
    expect(useApp.getState().schemaCacheByConn.c1).toBeUndefined();
  });

  it('断开后重连会重新拉元数据', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().disconnect('c1');
    const n = calls.filter((c) => c.name === 'metaDatabases').length;
    await useApp.getState().connect('c1');
    expect(calls.filter((c) => c.name === 'metaDatabases').length).toBeGreaterThan(n);
  });

  it('没有连接时 disconnect 不崩', async () => {
    await expect(useApp.getState().disconnect()).resolves.toBeUndefined();
  });

  it('断开不存在的连接不崩', async () => {
    await expect(useApp.getState().disconnect('nope')).resolves.toBeUndefined();
  });
});

describe('标签绑定连接', () => {
  it('新标签记录当前连接 id', async () => {
    await useApp.getState().connect('c1');
    useApp.getState().openQueryTab('SELECT 1');
    expect(useApp.getState().tabs[0].connId).toBe('c1');
  });

  it('切换连接后新标签绑定新连接', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    useApp.getState().openQueryTab('SELECT 2');
    expect(useApp.getState().tabs[0].connId).toBe('c2');
  });

  it('切换连接后旧标签仍用自己的会话执行', async () => {
    await useApp.getState().connect('c1');
    useApp.getState().openQueryTab('SELECT 1');
    const tabId = useApp.getState().tabs[0].id;

    await useApp.getState().connect('c2');
    // 现在活动连接是 c2，但标签属于 c1
    impls.queryExecute = async () => ({ rows: 0, affected: 0, truncated: false });
    await useApp.getState().runTab(tabId);
    const call = calls.find((c) => c.name === 'queryExecute');
    expect((call!.args[0] as { sessionId: string }).sessionId).toBe('s1');
  });

  it('数据标签也绑定连接', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().openDataTab('shop', 'orders');
    expect(useApp.getState().tabs[0].connId).toBe('c1');
  });
});

describe('折叠与缓存同步', () => {
  it('collapseAll 同步写入 treeByConn（切回来不会复活）', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().expandDb('shop');
    await useApp.getState().toggleTable('shop', 'orders');
    expect(useApp.getState().expandedDbs).toContain('shop');

    useApp.getState().collapseAll();
    expect(useApp.getState().expandedDbs).toEqual([]);
    expect(useApp.getState().expandedTables).toEqual([]);
    // 关键：缓存里也必须清掉
    expect(useApp.getState().treeByConn.c1.expandedDbs).toEqual([]);

    await useApp.getState().connect('c2');
    useApp.getState().setActiveConn('c1');
    expect(useApp.getState().expandedDbs).toEqual([]);
  });

  it('断开时取消该连接上运行中的查询', async () => {
    impls.queryCancel = async () => undefined;
    await useApp.getState().connect('c1');
    useApp.setState({
      tabs: [
        {
          id: 'q1',
          kind: 'query',
          title: 'q',
          sql: 'SELECT 1',
          resultSets: [],
          activeSet: 0,
          connId: 'c1',
          running: true,
          queryId: 'qid-1',
          status: '',
          error: null,
        },
      ],
    });
    await useApp.getState().disconnect('c1');
    expect(calls.some((c) => c.name === 'queryCancel')).toBe(true);
  });

  it('断开不影响其他连接上运行中的查询', async () => {
    impls.queryCancel = async () => undefined;
    await useApp.getState().connect('c1');
    await useApp.getState().connect('c2');
    useApp.setState({
      tabs: [
        {
          id: 'q2',
          kind: 'query',
          title: 'q',
          sql: 'SELECT 1',
          resultSets: [],
          activeSet: 0,
          connId: 'c2',
          running: true,
          queryId: 'qid-2',
          status: '',
          error: null,
        },
      ],
    });
    await useApp.getState().disconnect('c1');
    expect(calls.some((c) => c.name === 'queryCancel')).toBe(false);
    expect(useApp.getState().tabs).toHaveLength(1);
  });
});

describe('多连接下标签不串', () => {
  it('两个连接的同名表各自开标签', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().openDataTab('shop', 'orders');
    await useApp.getState().connect('c2');
    await useApp.getState().openDataTab('shop', 'orders');
    const tabs = useApp.getState().tabs;
    expect(tabs).toHaveLength(2);
    expect(tabs.map((t) => t.connId).sort()).toEqual(['c1', 'c2']);
  });

  it('同一连接重复打开同名表只复用', async () => {
    await useApp.getState().connect('c1');
    await useApp.getState().openDataTab('shop', 'orders');
    await useApp.getState().openDataTab('shop', 'orders');
    expect(useApp.getState().tabs).toHaveLength(1);
  });

  it('两个连接的同名 DDL 标签各自独立', async () => {
    impls.metaDdl = async () => 'CREATE TABLE t (id int)';
    await useApp.getState().connect('c1');
    await useApp.getState().openDdlTab('shop', 'orders');
    await useApp.getState().connect('c2');
    await useApp.getState().openDdlTab('shop', 'orders');
    expect(useApp.getState().tabs).toHaveLength(2);
  });

  it('两个连接的同名查询标题各自独立', async () => {
    await useApp.getState().connect('c1');
    useApp.getState().openQueryTab('SELECT 1', '查询 · orders');
    await useApp.getState().connect('c2');
    useApp.getState().openQueryTab('SELECT 2', '查询 · orders');
    const tabs = useApp.getState().tabs;
    expect(tabs).toHaveLength(2);
    expect(tabs.map((t) => t.sql).sort()).toEqual(['SELECT 1', 'SELECT 2']);
  });
});

describe('页面重载后认领会话', () => {
  it('sessionList 返回的会话会被认领并成为活动连接', async () => {
    impls.sessionList = async () => ['c1'];
    await useApp.getState().adoptSessions();
    const st = useApp.getState();
    expect(st.sessions.c1.session_id).toBe('s1');
    expect(st.activeConnId).toBe('c1');
    expect(st.session?.session_id).toBe('s1');
    expect(st.databases).toEqual(['shop', 'other']);
  });

  it('没有活会话时什么都不做', async () => {
    impls.sessionList = async () => [];
    await useApp.getState().adoptSessions();
    expect(useApp.getState().sessions).toEqual({});
    expect(useApp.getState().activeConnId).toBeNull();
  });

  it('后端返回非数组时忽略，不抛错', async () => {
    impls.sessionList = async () => null;
    await useApp.getState().adoptSessions();
    expect(useApp.getState().sessions).toEqual({});
  });

  it('已经在本地的会话不重复 open', async () => {
    await useApp.getState().connect('c1');
    calls.length = 0;
    impls.sessionList = async () => ['c1'];
    await useApp.getState().adoptSessions();
    expect(calls.filter((c) => c.name === 'sessionOpen')).toHaveLength(0);
  });
});
