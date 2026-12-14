import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * store/app.ts 全动作回归（第二批）。
 *
 * 覆盖第一批没测到的：连接/断开、库表展开、各类标签打开、
 * 行增删改、导出、schema 缓存、runTab 流式事件。
 */

const calls: { name: string; args: unknown[] }[] = [];
let impls: Record<string, (a?: unknown) => Promise<unknown>> = {};

vi.mock('../lib/api', () => {
  const rec = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args });
    const fn = impls[name];
    return fn ? fn(args[0]) : Promise.resolve(null);
  };
  const stub = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? rec(k) : undefined) });
  const mod: Record<string, unknown> = { api: stub };
  for (const n of [
    'formatSql',
    'saveTextFile',
    'dictionaryExport',
    'backupStart',
    'restoreStart',
    'backupCancel',
    'taskList',
    'taskSave',
    'taskDelete',
    'taskRunNow',
    'importSheets',
    'importPreview',
    'importRun',
    'serverProcesses',
    'serverKill',
    'serverStatus',
    'serverVariables',
    'dataDictionary',
    'usersList',
    'userGrants',
    'userCreate',
    'userDrop',
    'userSetPassword',
    'userGrant',
    'userRevoke',
    'userPrivileges',
    'dataSyncKeyCandidates',
    'dataSyncPlan',
    'dataSyncApply',
    'pluginList',
    'pluginSave',
    'pluginDelete',
    'pluginTest',
    'pluginQuery',
    'queryParamsScan',
    'queryParamsApply',
    'favoriteList',
    'favoriteSave',
    'favoriteDelete',
  ]) {
    mod[n] = rec(n);
  }
  return mod;
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.resolve(null),
  Channel: class {
    onmessage: unknown = null;
  },
}));

import { useUi } from '../lib/ui';
import { useApp } from './app';
import type { Tab } from './app';
import type { CellValue } from '../lib/types';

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

const ROWS = [
  [{ t: 'Int', v: 1 }, { t: 'Text', v: 'a' }],
  [{ t: 'Int', v: 2 }, { t: 'Text', v: 'b' }],
] as unknown as CellValue[][];

function reset() {
  calls.length = 0;
  impls = {
    dataPage: async () => ({ columns: COLUMNS, rows: ROWS, total: 2, sql: 'SELECT 1' }),
    metaPrimaryKey: async () => ['id'],
    metaTables: async () => [{ name: 'orders', kind: 'table', rows: 2, comment: null }],
    metaColumns: async () => COLUMNS.map((c) => ({ ...c, key: '', default: null, extra: '', comment: null })),
    metaDatabases: async () => ['shop', 'other'],
    metaDdl: async () => 'CREATE TABLE `orders` (`id` int)',
    metaObjectDdl: async () => 'CREATE VIEW v AS SELECT 1',
    metaForeignKeys: async () => [],
    schemaSnapshot: async () => [],
    sessionOpen: async () => SESSION,
    sessionClose: async () => undefined,
    connectionsList: async () => [],
    rowInsert: async () => ({ affected: 1, sql: 'INSERT' }),
    rowUpdate: async () => ({ affected: 1, sql: 'UPDATE' }),
    rowDelete: async () => ({ affected: 1, sql: 'DELETE' }),
    rowBatch: async () => 2,
    exportQuery: async () => 42,
    explainSql: async () => ({ rows: [], warnings: [], sql: '', analyze: false }),
    queryExecute: async () => ({ rows: 0, affected: 0, truncated: false }),
    // 默认没有 :param，参数对话框不会弹
    queryParamsScan: async () => [],
    queryParamsApply: async () => '',
    queryCancel: async () => undefined,
  };
  useApp.setState({
    sessions: { c1: SESSION },
    activeConnId: 'c1',
    session: SESSION,
    connectingIds: [],
    treeByConn: {},
    schemaCacheByConn: {},
    schemaCache: {},
    connections: [],
    databases: ['shop', 'other'],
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

const mkDataTab = (over: Partial<Tab> = {}): Tab =>
  ({
    id: 't1',
    kind: 'data',
    title: 'shop.orders',
    sql: '',
    resultSets: [],
    activeSet: 0,
    db: 'shop',
    table: 'orders',
    data: {
      columns: COLUMNS,
      rows: ROWS,
      total: 2,
      sql: 'SELECT 1',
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
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...over,
  }) as Tab;

const mkQueryTab = (over: Partial<Tab> = {}): Tab =>
  ({
    id: 'q1',
    kind: 'query',
    title: 'q',
    sql: 'SELECT 1',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...over,
  }) as Tab;

beforeEach(reset);

/** 清掉已有会话，让 connect 真的走连接流程 */
const noSession = () =>
  useApp.setState({ sessions: {}, activeConnId: null, session: null, treeByConn: {} });

describe('连接 / 断开', () => {
  it('connect 成功后写入 session 并加载库列表', async () => {
    noSession();
    await useApp.getState().connect('c1');
    expect(useApp.getState().session?.session_id).toBe('s1');
    expect(useApp.getState().databases).toEqual(['shop', 'other']);
    expect(calls.some((c) => c.name === 'metaDatabases')).toBe(true);
  });

  it('connect 保留已有标签（多连接下标签不该被清掉）', async () => {
    noSession();
    useApp.setState({ tabs: [mkQueryTab()], expandedDbs: [] });
    await useApp.getState().connect('c1');
    expect(useApp.getState().tabs).toHaveLength(1);
    // 自动展开默认库
    expect(useApp.getState().expandedDbs).toEqual(['shop']);
  });

  it('connect 失败时写 error 且 connecting 复位', async () => {
    noSession();
    impls.sessionOpen = async () => {
      throw new Error('拒绝连接');
    };
    await useApp.getState().connect('c1');
    expect(useApp.getState().error).toContain('拒绝连接');
    expect(useApp.getState().connecting).toBe(false);
    expect(useApp.getState().session).toBeNull();
  });

  it('connect 后自动展开默认库', async () => {
    noSession();
    await useApp.getState().connect('c1');
    expect(useApp.getState().expandedDbs).toContain('shop');
  });

  it('disconnect 清空会话和树，并关掉属于它的标签', async () => {
    useApp.setState({
      sessions: { c1: SESSION },
      activeConnId: 'c1',
      session: SESSION,
      databases: ['shop'],
      tablesByDb: { shop: [] },
      expandedDbs: ['shop'],
      tabs: [mkQueryTab({ connId: 'c1' }), mkQueryTab({ id: 'q2', connId: 'other' })],
    });
    await useApp.getState().disconnect('c1');
    expect(useApp.getState().session).toBeNull();
    expect(useApp.getState().databases).toEqual([]);
    // 只关掉属于 c1 的标签
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['q2']);
  });

  it('没有会话时 disconnect 不崩', async () => {
    useApp.setState({ session: null });
    await expect(useApp.getState().disconnect()).resolves.toBeUndefined();
  });
});

describe('库 / 表展开', () => {
  it('toggleDb 展开并拉表', async () => {
    await useApp.getState().toggleDb('shop');
    expect(useApp.getState().expandedDbs).toContain('shop');
    expect(useApp.getState().tablesByDb.shop).toHaveLength(1);
  });

  it('toggleDb 再次调用折叠', async () => {
    await useApp.getState().toggleDb('shop');
    await useApp.getState().toggleDb('shop');
    expect(useApp.getState().expandedDbs).not.toContain('shop');
  });

  it('toggleDb 拉表失败时写 error', async () => {
    impls.metaTables = async () => {
      throw new Error('权限不足');
    };
    await useApp.getState().toggleDb('shop');
    expect(useApp.getState().error).toContain('权限不足');
  });

  it('refreshTables 强制刷新表清单', async () => {
    useApp.setState({ tablesByDb: { shop: [] } });
    await useApp.getState().refreshTables('shop');
    expect(useApp.getState().tablesByDb.shop).toHaveLength(1);
  });

  it('toggleTable 展开表并拉列', async () => {
    await useApp.getState().toggleTable('shop', 'orders');
    expect(useApp.getState().expandedTables).toContain('shop.orders');
    expect(useApp.getState().columnsByTable['shop.orders']).toHaveLength(2);
  });

  it('toggleTable 再次调用折叠', async () => {
    await useApp.getState().toggleTable('shop', 'orders');
    await useApp.getState().toggleTable('shop', 'orders');
    expect(useApp.getState().expandedTables).not.toContain('shop.orders');
  });

  it('没有会话时 toggleDb / toggleTable 不崩', async () => {
    useApp.setState({ session: null });
    await expect(useApp.getState().toggleDb('shop')).resolves.toBeUndefined();
    await expect(useApp.getState().toggleTable('shop', 'orders')).resolves.toBeUndefined();
  });
});

describe('打开各类标签', () => {
  it('openDataTab 创建数据标签并加载', async () => {
    await useApp.getState().openDataTab('shop', 'orders');
    const t = useApp.getState().tabs[0];
    expect(t.kind).toBe('data');
    expect(t.title).toBe('shop.orders');
    expect(t.data?.rows).toHaveLength(2);
  });

  it('openDataTab 同名复用', async () => {
    await useApp.getState().openDataTab('shop', 'orders');
    await useApp.getState().openDataTab('shop', 'orders');
    expect(useApp.getState().tabs).toHaveLength(1);
  });

  it('openDdlTab 加载 DDL', async () => {
    await useApp.getState().openDdlTab('shop', 'orders');
    const t = useApp.getState().tabs[0];
    expect(t.kind).toBe('ddl');
    expect(t.ddl).toContain('CREATE TABLE');
  });

  it('openDdlTab 失败时 ddl 里写错误', async () => {
    impls.metaDdl = async () => {
      throw new Error('表不存在');
    };
    await useApp.getState().openDdlTab('shop', 'nope');
    expect(useApp.getState().tabs[0].ddl).toContain('加载失败');
  });

  it('openObjectDdlTab 按类型生成标题', async () => {
    const cases: [string, string][] = [
      ['function', '函数'],
      ['procedure', '存储过程'],
      ['trigger', '触发器'],
      ['event', '事件'],
      ['sequence', '序列'],
      ['other', '对象'],
    ];
    for (const [kind, label] of cases) {
      reset();
      await useApp.getState().openObjectDdlTab('shop', 'x', kind);
      expect(useApp.getState().tabs[0].title).toBe(`${label} · x`);
    }
  });

  it('openObjectDdlTab 同名复用', async () => {
    await useApp.getState().openObjectDdlTab('shop', 'fn1', 'function');
    await useApp.getState().openObjectDdlTab('shop', 'fn1', 'function');
    expect(useApp.getState().tabs).toHaveLength(1);
  });

  it('openErTab 加载节点', async () => {
    impls.metaTables = async () => [
      { name: 'orders', kind: 'table', rows: 1, comment: null },
      { name: 'users', kind: 'table', rows: 1, comment: null },
    ];
    impls.metaColumns = async () => [
      { name: 'id', type_name: 'int', key: 'PRI', nullable: false, default: null, extra: '', comment: null },
    ];
    await useApp.getState().openErTab('shop');
    const t = useApp.getState().tabs[0];
    expect(t.kind).toBe('er');
    expect(t.er?.nodes).toHaveLength(2);
  });

  it('openPlanTab 加载执行计划', async () => {
    impls.explainSql = async () => ({
      rows: [{ depth: 0, label: 't', detail: 'ALL', cost: 1, rows: 1, warnings: [] }],
      warnings: [],
      sql: 'SELECT 1',
      analyze: false,
    });
    await useApp.getState().openPlanTab('SELECT 1');
    const t = useApp.getState().tabs[0];
    expect(t.kind).toBe('plan');
    expect(t.plan?.rows).toHaveLength(1);
  });

  it('openPlanTab 失败时写 error', async () => {
    impls.explainSql = async () => {
      throw new Error('语法错误');
    };
    await useApp.getState().openPlanTab('SELEC 1');
    expect(useApp.getState().tabs[0].error).toContain('语法错误');
  });

  it('没有会话时所有 open* 都不崩', async () => {
    useApp.setState({ session: null });
    await expect(useApp.getState().openDataTab('a', 'b')).resolves.toBeUndefined();
    await expect(useApp.getState().openDdlTab('a', 'b')).resolves.toBeUndefined();
    await expect(useApp.getState().openObjectDdlTab('a', 'b', 'c')).resolves.toBeUndefined();
    await expect(useApp.getState().openErTab('a')).resolves.toBeUndefined();
    await expect(useApp.getState().openPlanTab('SELECT 1')).resolves.toBeUndefined();
    expect(useApp.getState().tabs).toHaveLength(0);
  });
});

describe('大表分页', () => {
  it('翻页及排序保留已知总数，筛选后重新计数', async () => {
    const tab = mkDataTab();
    tab.data!.total = 1_000_000;
    useApp.setState({ tabs: [tab] });
    impls.dataPage = async (args: unknown) => ({
      columns: COLUMNS, rows: ROWS, sql: 'SELECT 1',
      total: (args as { withTotal: boolean }).withTotal ? 2 : null,
    });
    await useApp.getState().loadData('t1', { offset: 200 });
    expect(useApp.getState().tabs[0].data!.total).toBe(1_000_000);
    await useApp.getState().loadData('t1', { orderBy: 'id DESC' });
    expect(useApp.getState().tabs[0].data!.total).toBe(1_000_000);
    await useApp.getState().loadData('t1', { filter: 'id < 3', offset: 0 });
    expect(useApp.getState().tabs[0].data!.total).toBe(2);
  });
});

describe('行编辑', () => {
  it('保留大整数主键和编辑前字段值', async () => {
    const tab = mkDataTab();
    const key: CellValue = { t: 'UInt', v: '18446744073709551615' };
    tab.data!.rows = [[key, { t: 'Text', v: 'before' }]];
    useApp.setState({ tabs: [tab] });
    await useApp.getState().updateCell('t1', 0, 1, 'new');
    const call = calls.find((c) => c.name === 'rowUpdate')!;
    expect(call.args[4]).toEqual([['id', key]]);
    expect(call.args[5]).toEqual([['name', { t: 'Text', v: 'before' }]]);
  });

  it('批量删除预检全部记录，空主键不会产生部分写入', async () => {
    const tab = mkDataTab();
    tab.data!.rows = [ROWS[0], [{ t: 'Null' }, ROWS[1][1]]];
    useApp.setState({ tabs: [tab] });
    await useApp.getState().deleteRows('t1', [0, 1]);
    expect(calls.some((c) => c.name === 'rowDelete')).toBe(false);
    expect(calls.some((c) => c.name === 'rowBatch')).toBe(false);
    expect(useApp.getState().tabs[0].error).toContain('主键');
  });

  it('粘贴前显示原值，取消后不写入', async () => {
    useApp.setState({ tabs: [mkDataTab()] });
    const done = useApp.getState().pasteCells('t1', [{ row: 0, col: 1, text: 'new' }]);
    expect(useUi.getState().confirmReq?.message).toContain('"a" → "new"');
    useUi.getState().resolveConfirm(false);
    await done;
    expect(calls.some((c) => c.name === 'rowUpdate' || c.name === 'rowBatch')).toBe(false);
  });

  it('粘贴预览时翻页，不能按旧行号写入', async () => {
    useApp.setState({ tabs: [mkDataTab()] });
    const done = useApp.getState().pasteCells('t1', [{ row: 0, col: 1, text: 'new' }]);
    await useApp.getState().loadData('t1', { offset: 10 });
    useUi.getState().resolveConfirm(true);
    await done;
    expect(calls.some((c) => c.name === 'rowUpdate' || c.name === 'rowBatch')).toBe(false);
    expect(useApp.getState().tabs[0].error).toContain('已变化');
  });

  it('粘贴用一个事务提交，冲突刷新并显示回滚状态', async () => {
    useApp.setState({ tabs: [mkDataTab()] });
    impls.rowBatch = async () => { throw new Error('事务已回滚：冲突'); };
    const done = useApp.getState().pasteCells('t1', [
      { row: 0, col: 1, text: 'x' }, { row: 1, col: 1, text: 'y' },
    ]);
    useUi.getState().resolveConfirm(true);
    await done;
    const batches = calls.filter((c) => c.name === 'rowBatch');
    expect(batches).toHaveLength(1);
    expect(batches[0].args[3]).toHaveLength(2);
    expect(calls.some((c) => c.name === 'rowUpdate')).toBe(false);
    expect(useApp.getState().tabs[0].error).toContain('事务已回滚');
    expect(calls.filter((c) => c.name === 'dataPage')).toHaveLength(1);
  });

  it('updateCell 发 UPDATE 并重新加载', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().updateCell('t1', 0, 1, 'new');
    const call = calls.find((c) => c.name === 'rowUpdate');
    expect(call).toBeTruthy();
    // 签名：rowUpdate(sessionId, db, table, changes, pkValues)
    expect(call!.args[1]).toBe('shop');
    expect(call!.args[2]).toBe('orders');
    expect(call!.args[3]).toEqual([['name', { t: 'Text', v: 'new' }]]);
    expect(call!.args[4]).toEqual([['id', { t: 'Int', v: 1 }]]);
  });

  it('updateCell 无主键时拒绝并提示', async () => {
    useApp.setState({
      tabs: [mkDataTab({ data: { ...mkDataTab().data!, pk: [] } })],
      activeTabId: 't1',
    });
    await useApp.getState().updateCell('t1', 0, 1, 'x');
    expect(useApp.getState().tabs[0].error).toContain('没有主键');
    expect(calls.some((c) => c.name === 'rowUpdate')).toBe(false);
  });

  it('updateCell 行下标越界时静默返回', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().updateCell('t1', 99, 0, 'x');
    expect(calls.some((c) => c.name === 'rowUpdate')).toBe(false);
  });

  it('updateCell 失败时写 error', async () => {
    impls.rowUpdate = async () => {
      throw new Error('约束冲突');
    };
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().updateCell('t1', 0, 1, 'x');
    expect(useApp.getState().tabs[0].error).toContain('约束冲突');
  });

  it('deleteRow 发 DELETE', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().deleteRow('t1', 0);
    const call = calls.find((c) => c.name === 'rowDelete');
    expect(call).toBeTruthy();
    expect(call!.args[3]).toEqual([['id', { t: 'Int', v: 1 }]]);
    // loadData 会把 status 重置，所以断言「重新加载过」
    expect(calls.filter((c) => c.name === 'dataPage').length).toBeGreaterThan(0);
  });

  it('deleteRow 无主键时拒绝', async () => {
    useApp.setState({
      tabs: [mkDataTab({ data: { ...mkDataTab().data!, pk: [] } })],
      activeTabId: 't1',
    });
    await useApp.getState().deleteRow('t1', 0);
    expect(useApp.getState().tabs[0].error).toContain('没有主键');
  });

  it('deleteRows 批量删除', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().deleteRows('t1', [0, 1, 0]);
    const batches = calls.filter((c) => c.name === 'rowBatch');
    expect(batches).toHaveLength(1);
    expect(batches[0].args[3]).toEqual([
      { op: 'delete', pk: [['id', { t: 'Int', v: 1 }]] },
      { op: 'delete', pk: [['id', { t: 'Int', v: 2 }]] },
    ]);
    expect(calls.some((c) => c.name === 'rowDelete')).toBe(false);
  });

  it('deleteRows 失败时重新加载并显示事务结果', async () => {
    impls.rowBatch = async () => { throw new Error('事务已回滚：第二行失败'); };
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    const before = calls.filter((c) => c.name === 'dataPage').length;
    await useApp.getState().deleteRows('t1', [0, 1]);
    const after = calls.filter((c) => c.name === 'dataPage').length;
    expect(after).toBeGreaterThan(before);
    expect(useApp.getState().tabs[0].error).toContain('事务已回滚：第二行失败');
  });

  it('insertRow 过滤空值并发 INSERT', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().insertRow('t1', { name: 'x', id: '' });
    const call = calls.find((c) => c.name === 'rowInsert');
    // 签名：rowInsert(sessionId, db, table, entries)
    expect(call!.args[3]).toEqual([['name', { t: 'Text', v: 'x' }]]);
  });

  it('insertRow 全空时不发请求', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().insertRow('t1', { name: '', id: '' });
    expect(calls.some((c) => c.name === 'rowInsert')).toBe(false);
  });

  it('insertRow 失败时写 error', async () => {
    impls.rowInsert = async () => {
      throw new Error('非空约束');
    };
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().insertRow('t1', { name: 'x' });
    expect(useApp.getState().tabs[0].error).toContain('非空约束');
  });
});

describe('导出', () => {
  it('数据标签用 data.sql + table', async () => {
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().exportTab('t1', '/tmp/a.csv', 'csv');
    const call = calls.find((c) => c.name === 'exportQuery');
    expect((call!.args[0] as { table: string }).table).toBe('orders');
    expect(useApp.getState().tabs[0].status).toContain('已导出 42 行');
  });

  it('查询标签用当前结果集的 sql', async () => {
    useApp.setState({
      tabs: [
        mkQueryTab({
          resultSets: [
            { stmtIndex: 0, sql: 'SELECT 1', columns: COLUMNS, rows: ROWS, done: true },
          ],
        }),
      ],
      activeTabId: 'q1',
    });
    await useApp.getState().exportTab('q1', '/tmp/a.csv', 'csv');
    const call = calls.find((c) => c.name === 'exportQuery');
    expect((call!.args[0] as { sql: string }).sql).toBe('SELECT 1');
  });

  it('查询标签没有结果集时报错', async () => {
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });
    await useApp.getState().exportTab('q1', '/tmp/a.csv', 'csv');
    expect(useApp.getState().tabs[0].error).toContain('没有可导出的结果集');
  });

  it('不支持的标签类型报错', async () => {
    useApp.setState({
      tabs: [mkQueryTab({ kind: 'ddl', ddl: 'x' })],
      activeTabId: 'q1',
    });
    await useApp.getState().exportTab('q1', '/tmp/a.csv', 'csv');
    expect(useApp.getState().tabs[0].error).toContain('不支持导出');
  });

  it('导出失败时写 error', async () => {
    impls.exportQuery = async () => {
      throw new Error('磁盘满');
    };
    useApp.setState({ tabs: [mkDataTab()], activeTabId: 't1' });
    await useApp.getState().exportTab('t1', '/tmp/a.csv', 'csv');
    expect(useApp.getState().tabs[0].error).toContain('磁盘满');
  });
});

describe('schema 缓存', () => {
  it('loadSchema 拉取并缓存', async () => {
    impls.schemaSnapshot = async () => [
      { table: 'orders', columns: [{ name: 'id', type_name: 'int' }] },
    ];
    await useApp.getState().loadSchema('shop');
    expect(useApp.getState().schemaCache.shop).toBeTruthy();
  });

  it('loadSchema 已缓存时不重复请求', async () => {
    impls.schemaSnapshot = async () => [];
    await useApp.getState().loadSchema('shop');
    const n = calls.filter((c) => c.name === 'schemaSnapshot').length;
    await useApp.getState().loadSchema('shop');
    expect(calls.filter((c) => c.name === 'schemaSnapshot').length).toBe(n);
  });

  it('loadSchema 失败时静默（不阻塞补全）', async () => {
    impls.schemaSnapshot = async () => {
      throw new Error('boom');
    };
    await expect(useApp.getState().loadSchema('shop')).resolves.toBeUndefined();
  });

  it('没有会话时 loadSchema 直接返回', async () => {
    noSession();
    await useApp.getState().loadSchema('shop');
    expect(calls.some((c) => c.name === 'schemaSnapshot')).toBe(false);
  });
});

describe('runTab 查询参数', () => {
  it('参数扫描期间取消，即使扫描完成也不再提交 SQL', async () => {
    let release!: () => void;
    impls.queryParamsScan = () => new Promise((resolve) => {
      release = () => resolve([]);
    });
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });
    const pending = useApp.getState().runTab('q1', 'SELECT 1');
    await useApp.getState().cancelTab('q1');
    release();
    await pending;
    expect(calls.some((c) => c.name === 'queryExecute' || c.name === 'queryCancel')).toBe(false);
    expect(useApp.getState().tabs[0]).toMatchObject({ running: false, queryId: null, status: '已取消' });
  });

  it('参数扫描期间重复提交只执行一次，普通查询不刷新表', async () => {
    useApp.setState({ tabs: [mkQueryTab({ db: 'test' })], activeTabId: 'q1' });
    const run = () => useApp.getState().runTab('q1', 'SELECT 1;');
    await Promise.all([run(), run()]);
    expect(calls.filter((c) => c.name === 'queryExecute')).toHaveLength(1);
    expect(calls.some((c) => c.name === 'metaTables')).toBe(false);
    await useApp.getState().runTab('q1', 'SELECT 1; CREATE TABLE t(id int)');
    expect(calls.some((c) => c.name === 'metaTables')).toBe(true);
  });
  it('没有参数时直接执行，不弹框', async () => {
    impls.queryParamsScan = async () => [];
    impls.queryExecute = async () => ({ rows: 0, affected: 0, truncated: false });
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });

    await useApp.getState().runTab('q1', 'SELECT 1');
    expect(calls.some((c) => c.name === 'queryParamsApply')).toBe(false);
    expect(calls.some((c) => c.name === 'queryExecute')).toBe(true);
  });

  it('有参数时弹框，确认后替换再执行', async () => {
    impls.queryParamsScan = async () => [{ name: 'id', pos: 7 }];
    impls.queryParamsApply = async () => 'SELECT * FROM t WHERE id = 7';
    impls.queryExecute = async () => ({ rows: 0, affected: 0, truncated: false });
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });

    const p = useApp.getState().runTab('q1', 'SELECT * FROM t WHERE id = :id');
    // 等对话框出现
    await vi.waitFor(() => expect(useUi.getState().queryParamsReq).toBeTruthy());
    useUi.getState().resolveQueryParams([{ name: 'id', value: '7', type: 'auto' }]);
    await p;

    const apply = calls.find((c) => c.name === 'queryParamsApply');
    // queryParamsApply(sessionId, sql, values) —— 位置参数
    expect(apply?.args).toEqual([
      's1',
      'SELECT * FROM t WHERE id = :id',
      [{ name: 'id', value: '7', type: 'auto' }],
    ]);
    const exec = calls.find((c) => c.name === 'queryExecute');
    expect((exec?.args[0] as { sql: string }).sql).toBe('SELECT * FROM t WHERE id = 7');
  });

  it('取消参数框则不执行', async () => {
    impls.queryParamsScan = async () => [{ name: 'id', pos: 7 }];
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });

    const p = useApp.getState().runTab('q1', 'SELECT :id');
    await vi.waitFor(() => expect(useUi.getState().queryParamsReq).toBeTruthy());
    useUi.getState().resolveQueryParams(null);
    await p;
    expect(useApp.getState().tabs[0]).toMatchObject({ running: false, queryId: null });

    expect(calls.some((c) => c.name === 'queryExecute')).toBe(false);
  });

  it('参数替换失败时把错误写进标签', async () => {
    impls.queryParamsScan = async () => [{ name: 'id', pos: 7 }];
    impls.queryParamsApply = async () => {
      throw new Error('以下参数没有填值：id');
    };
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });

    const p = useApp.getState().runTab('q1', 'SELECT :id');
    await vi.waitFor(() => expect(useUi.getState().queryParamsReq).toBeTruthy());
    useUi.getState().resolveQueryParams([{ name: 'id', value: '', type: 'auto' }]);
    await p;

    const tab = useApp.getState().tabs.find((t) => t.id === 'q1');
    expect(tab?.error).toContain('没有填值');
    expect(tab?.running).toBe(false);
    expect(calls.some((c) => c.name === 'queryExecute')).toBe(false);
  });
});

describe('runTab 流式事件', () => {
  it('started / page / finished 事件正确累积', async () => {
    impls.queryExecute = async () => {
      // 模拟后端通过 Channel 推事件
      const emit = (calls[calls.length - 1].args[0] as { onEvent: (e: unknown) => void })
        .onEvent;
      emit({ event: 'started', stmt_index: 0, sql: 'SELECT 1', columns: COLUMNS });
      emit({ event: 'page', stmt_index: 0, rows: [ROWS[0]] });
      emit({ event: 'page', stmt_index: 0, rows: [ROWS[1]] });
      emit({ event: 'finished', stmt_index: 0, summary: { rows: 2, affected: 0, truncated: false } });
      return { rows: 2, affected: 0, truncated: false };
    };
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });
    await useApp.getState().runTab('q1');
    const t = useApp.getState().tabs[0];
    expect(t.resultSets).toHaveLength(1);
    expect(t.resultSets[0].rows).toHaveLength(2);
    expect(t.resultSets[0].done).toBe(true);
    expect(t.running).toBe(false);
    expect(t.status).toContain('2 行');
  });

  it('error 事件写入 tab.error', async () => {
    impls.queryExecute = async () => {
      const emit = (calls[calls.length - 1].args[0] as { onEvent: (e: unknown) => void })
        .onEvent;
      emit({ event: 'error', message: '表不存在' });
      return { rows: 0, affected: 0, truncated: false };
    };
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });
    await useApp.getState().runTab('q1');
    expect(useApp.getState().tabs[0].error).toContain('表不存在');
  });

  it('空 SQL 不发请求', async () => {
    useApp.setState({ tabs: [mkQueryTab({ sql: '   ' })], activeTabId: 'q1' });
    await useApp.getState().runTab('q1');
    expect(calls.some((c) => c.name === 'queryExecute')).toBe(false);
  });

  it('sqlOverride 优先于 tab.sql', async () => {
    impls.queryExecute = async () => ({ rows: 0, affected: 0, truncated: false });
    useApp.setState({ tabs: [mkQueryTab({ sql: 'OLD' })], activeTabId: 'q1' });
    await useApp.getState().runTab('q1', 'NEW');
    const call = calls.find((c) => c.name === 'queryExecute');
    expect((call!.args[0] as { sql: string }).sql).toBe('NEW');
  });

  it('执行异常时 running 复位并写 error', async () => {
    impls.queryExecute = async () => {
      throw new Error('连接断开');
    };
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });
    await useApp.getState().runTab('q1');
    expect(useApp.getState().tabs[0].running).toBe(false);
    expect(useApp.getState().tabs[0].error).toContain('连接断开');
  });

  it('cancelTab 发取消请求', async () => {
    useApp.setState({
      tabs: [mkQueryTab({ running: true, queryId: 'q-1' })],
      activeTabId: 'q1',
    });
    await useApp.getState().cancelTab('q1');
    expect(calls.some((c) => c.name === 'queryCancel')).toBe(true);
    expect(useApp.getState().tabs[0].status).toContain('已请求取消');
  });

  it('没有 queryId 时 cancelTab 不发请求', async () => {
    useApp.setState({ tabs: [mkQueryTab()], activeTabId: 'q1' });
    await useApp.getState().cancelTab('q1');
    expect(calls.some((c) => c.name === 'queryCancel')).toBe(false);
  });
});

describe('UI 开关', () => {
  it('所有 setXxxOpen 都能切换', () => {
    const setters = [
      'setBackupOpen',
      'setScheduleOpen',
      'setShortcutsOpen',
      'setPluginOpen',
      'setQbOpen',
      'setMongoQbOpen',
      'setDataSyncOpen',
      'setUsersOpen',
      'setDictOpen',
      'setMonitorOpen',
      'setSchemaSyncOpen',
      'setNewConnectionOpen',
      'setHistoryOpen',
      'setTransferOpen',
    ] as const;
    for (const s of setters) {
      (useApp.getState() as unknown as Record<string, (v: boolean) => void>)[s](true);
    }
    const st = useApp.getState() as unknown as Record<string, boolean>;
    expect(st.backupOpen).toBe(true);
    expect(st.scheduleOpen).toBe(true);
    expect(st.shortcutsOpen).toBe(true);
    expect(st.pluginOpen).toBe(true);
    expect(st.qbOpen).toBe(true);
    expect(st.mongoQbOpen).toBe(true);
    expect(st.dataSyncOpen).toBe(true);
    expect(st.usersOpen).toBe(true);
    expect(st.dictOpen).toBe(true);
    expect(st.monitorOpen).toBe(true);
    expect(st.schemaSyncOpen).toBe(true);
    expect(st.newConnectionOpen).toBe(true);
    expect(st.historyOpen).toBe(true);
    expect(st.transferOpen).toBe(true);
  });

  it('setImportOpen 带目标表', () => {
    useApp.getState().setImportOpen(true, { db: 'shop', table: 'orders' });
    expect(useApp.getState().importOpen).toBe(true);
    expect(useApp.getState().importTarget).toEqual({ db: 'shop', table: 'orders' });
  });

  it('setTransferOpen 带来源', () => {
    useApp.getState().setTransferOpen(true, { db: 'shop', table: 'orders' });
    expect(useApp.getState().transferSource).toEqual({ db: 'shop', table: 'orders' });
  });
});
