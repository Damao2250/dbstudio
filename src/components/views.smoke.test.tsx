import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 视图层冒烟 + 交互回归测试。
 *
 * 覆盖所有主视图（不只是对话框）：查询、数据、DDL、ER、执行计划、图表、
 * 侧栏、标签栏、菜单栏、网格、历史面板、分隔条。
 *
 * 目的：任何「一渲染就崩 / hook 顺序错 / 空数据没兜住」的问题都在 CI 里暴露，
 * 而不是等用户点出来。
 */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = () => Promise.resolve([]);
  const stub = new Proxy(
    {},
    { get: (_t, k) => (k === 'then' ? undefined : noop) },
  );
  const out: Record<string, unknown> = { ...actual, api: stub };
  for (const k of Object.keys(actual)) {
    if (k !== 'api' && typeof actual[k] === 'function') out[k] = noop;
  }
  return out;
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.resolve(null),
  Channel: class {
    onmessage: unknown = null;
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.resolve(null),
  save: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: () => Promise.resolve('0.3.0'),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: () => Promise.resolve(() => {}),
    close: () => Promise.resolve(),
    destroy: () => Promise.resolve(),
    label: 'main',
  }),
  WebviewWindow: class {
    static getByLabel() {
      return Promise.resolve(null);
    }
  },
}));

const SESSION = {
  session_id: 's1',
  kind: 'mysql' as const,
  version: '8.0.45',
  database: 'shop',
};

const CONN = {
  id: 's1',
  name: '本地 MySQL',
  kind: 'mysql' as const,
  host: '127.0.0.1',
  port: 3306,
  username: 'root',
  database: 'shop',
  ssl: false,
  ssl_mode: 'disable',
  ssl_ca: null,
  ssl_cert: null,
  ssl_key: null,
  charset: null,
  connect_timeout_secs: null,
  color: null,
  group_name: null,
  file: null,
  ssh: null,
  proxy: null,
  created_at: 0,
};

const COLUMNS = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
  { name: 'amount', type_name: 'decimal(10,2)', nullable: true },
  { name: 'memo', type_name: 'text', nullable: true },
  { name: 'blob_col', type_name: 'blob', nullable: true },
];

const ROWS = [
  [
    { t: 'Int', v: 1 },
    { t: 'Text', v: '张伟' },
    { t: 'Text', v: '100.00' },
    { t: 'Null' },
    { t: 'Bytes', v: { preview: '89504E47', len: 4 } },
  ],
  [
    { t: 'Int', v: 2 },
    { t: 'Text', v: 'Alice' },
    { t: 'Text', v: '250.50' },
    { t: 'Text', v: '备注' },
    { t: 'Null' },
  ],
  [
    { t: 'Int', v: 3 },
    { t: 'Null' },
    { t: 'Text', v: '0' },
    { t: 'Text', v: 'x' },
    { t: 'Null' },
  ],
];

function baseTab(over: Record<string, unknown> = {}) {
  return {
    id: 't1',
    kind: 'query',
    title: '查询 1',
    sql: 'SELECT * FROM orders',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...over,
  } as never;
}

function dataTab(over: Record<string, unknown> = {}) {
  return baseTab({
    kind: 'data',
    title: 'shop.orders',
    db: 'shop',
    table: 'orders',
    data: {
      columns: COLUMNS,
      rows: ROWS,
      total: 3,
      sql: 'SELECT * FROM `shop`.`orders` LIMIT 200 OFFSET 0',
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
}

async function seedStore() {
  const { useApp } = await import('../store/app');
  useApp.setState({
    sessions: { c1: SESSION },
    activeConnId: 'c1',
    session: SESSION,
    connections: [CONN],
    databases: ['shop', 'other'],
    tablesByDb: {
      shop: [
        { name: 'orders', kind: 'table', rows: 3, comment: null },
        { name: 'users', kind: 'table', rows: 0, comment: null },
        { name: 'v_orders', kind: 'view', rows: null, comment: null },
      ],
    },
    columnsByTable: {
      'shop.orders': COLUMNS.map((c) => ({ ...c, key: '', default: null, extra: '', comment: null })),
    },
    expandedDbs: ['shop'],
    expandedTables: [],
    tabs: [],
    activeTabId: null,
    error: null,
    gridSelCount: 0,
    version: 0,
  });
  return useApp;
}

describe('视图冒烟：每个主视图都能渲染', () => {
  let errors: unknown[] = [];
  const origError = console.error;

  beforeEach(async () => {
    errors = [];
    console.error = (...a: unknown[]) => {
      errors.push(a);
    };
    await seedStore();
  });

  afterEach(() => {
    console.error = origError;
    cleanup();
  });

  // 全量跑时 jsdom 环境创建很慢，这个用例要动态 import + 渲染 5 次，
  // 默认 5s 超时在并发下会偶发超时，所以单独放宽。
  it('QueryView（空结果 / 有结果 / 报错 / 运行中）', async () => {
    const { QueryView } = await import('../components/QueryView');
    const cases = [
      baseTab(),
      baseTab({
        resultSets: [
          {
            stmtIndex: 0,
            sql: 'SELECT 1',
            columns: COLUMNS,
            rows: ROWS,
            done: true,
            summary: { rows: 3, affected: 0, truncated: false },
          },
        ],
      }),
      baseTab({ error: 'Table not found' }),
      baseTab({ running: true }),
      baseTab({ resultSets: [{ stmtIndex: 0, sql: 'a', columns: COLUMNS, rows: [], done: true }, { stmtIndex: 1, sql: 'b', columns: COLUMNS, rows: [], done: true }] }),
    ];
    for (const tab of cases) {
      expect(() => render(createElement(QueryView, { tab })), 'QueryView 渲染崩溃').not.toThrow();
      cleanup();
    }
  }, 20000);

  it('DataView（有数据 / 空表 / 系统库只读 / 无主键）', async () => {
    const { DataView } = await import('../components/DataView');
    const cases = [
      dataTab(),
      dataTab({ data: { ...(dataTab() as never as { data: object }).data, rows: [], total: 0 } }),
      dataTab({ db: 'information_schema' }),
      dataTab({ data: { ...(dataTab() as never as { data: object }).data, pk: [] } }),
      dataTab({ error: '查询失败' }),
      dataTab({ data: { ...(dataTab() as never as { data: object }).data, loading: true } }),
    ];
    for (const tab of cases) {
      expect(() => render(createElement(DataView, { tab })), 'DataView 渲染崩溃').not.toThrow();
      cleanup();
    }
  });

  it('DdlView', async () => {
    const { DdlView } = await import('../components/DdlView');
    for (const tab of [
      baseTab({ kind: 'ddl', ddl: 'CREATE TABLE `t` (`id` int);' }),
      baseTab({ kind: 'ddl', ddl: '' }),
      baseTab({ kind: 'ddl', ddl: '-- 加载失败: timeout' }),
    ]) {
      expect(() => render(createElement(DdlView, { tab })), 'DdlView 渲染崩溃').not.toThrow();
      cleanup();
    }
  });

  it('ErView（有节点 / 无节点）', async () => {
    const { ErView } = await import('../components/ErView');
    const nodes = [
      { name: 'orders', x: 40, y: 40, columns: [{ name: 'id', type_name: 'int', pk: true }] },
      { name: 'users', x: 320, y: 40, columns: [{ name: 'id', type_name: 'int', pk: true }] },
    ];
    const edges = [{ from: 'orders', to: 'users', fromCol: 'user_id', toCol: 'id' }];
    for (const tab of [
      baseTab({ kind: 'er', er: { nodes, edges } }),
      baseTab({ kind: 'er', er: { nodes: [], edges: [] }, status: '没有可展示的表' }),
    ]) {
      expect(() => render(createElement(ErView, { tab })), 'ErView 渲染崩溃').not.toThrow();
      cleanup();
    }
  });

  it('PlanView（有计划 / 无计划 / 有告警）', async () => {
    const { PlanView } = await import('../components/PlanView');
    const plan = {
      rows: [
        { depth: 0, label: 'orders', detail: 'ALL', cost: 100, rows: 1000, warnings: ['全表扫描'] },
        { depth: 1, label: 'users', detail: 'ref', cost: 10, rows: 10, warnings: [] },
      ],
      warnings: ['全表扫描'],
      sql: 'SELECT * FROM orders',
      analyze: false,
    };
    for (const tab of [
      baseTab({ kind: 'plan', plan }),
      baseTab({ kind: 'plan', plan: null, status: '解析中…' }),
      baseTab({ kind: 'plan', plan: { ...plan, warnings: [] } }),
    ]) {
      expect(() => render(createElement(PlanView, { tab })), 'PlanView 渲染崩溃').not.toThrow();
      cleanup();
    }
  });

  it('ChartView（各图表类型 / 空数据 / 无数字列）', async () => {
    const { ChartView } = await import('../components/ChartView');
    const cases = [
      { columns: COLUMNS, rows: ROWS },
      { columns: COLUMNS, rows: [] },
      { columns: [{ name: 'a', type_name: 'text', nullable: true }], rows: [[{ t: 'Text', v: 'x' }]] },
    ];
    for (const c of cases) {
      expect(
        () => render(createElement(ChartView, { ...c, onClose: () => {} } as never)),
        'ChartView 渲染崩溃',
      ).not.toThrow();
      cleanup();
    }
  });

  it('Sidebar（已连接 / 未连接 / 有分组 / 有筛选词）', async () => {
    const { Sidebar } = await import('../components/Sidebar');
    const { useApp } = await import('../store/app');
    const cases = [
      {},
      { session: null },
      { connections: [{ ...CONN, group_name: '生产' }, { ...CONN, id: 's2', group_name: '生产' }] },
      { connections: [] },
    ];
    for (const patch of cases) {
      useApp.setState(patch as never);
      expect(() => render(createElement(Sidebar, { width: 252 })), 'Sidebar 渲染崩溃').not.toThrow();
      cleanup();
      await seedStore();
    }
  });

  it('TabBar（无标签 / 多标签 / 运行中）', async () => {
    const { TabBar } = await import('../components/TabBar');
    const { useApp } = await import('../store/app');
    for (const tabs of [
      [],
      [baseTab({ id: 'a', title: 'A' })],
      [
        baseTab({ id: 'a', title: 'A' }),
        baseTab({ id: 'b', title: 'B', running: true }),
        baseTab({ id: 'c', title: 'C', kind: 'data' }),
      ],
    ]) {
      const first = tabs[0] as { id?: string } | undefined;
      useApp.setState({ tabs: tabs as never, activeTabId: first?.id ?? null });
      expect(() => render(createElement(TabBar)), 'TabBar 渲染崩溃').not.toThrow();
      cleanup();
    }
  });

  it('MenuBar', async () => {
    const { MenuBar } = await import('../components/MenuBar');
    expect(() => render(createElement(MenuBar)), 'MenuBar 渲染崩溃').not.toThrow();
  });

  it('HistoryPanel', async () => {
    const { HistoryPanel } = await import('../components/HistoryPanel');
    expect(
      () => render(createElement(HistoryPanel, { onClose: () => {} })),
      'HistoryPanel 渲染崩溃',
    ).not.toThrow();
  });

  it('Splitter', async () => {
    const { Splitter } = await import('../components/Splitter');
    expect(
      () =>
        render(
          createElement(Splitter, { value: 252, min: 180, max: 520, onChange: () => {} }),
        ),
      'Splitter 渲染崩溃',
    ).not.toThrow();
    cleanup();
    expect(
      () =>
        render(
          createElement(Splitter, {
            value: 280,
            min: 80,
            max: 600,
            onChange: () => {},
            vertical: true,
          }),
        ),
      'Splitter(vertical) 渲染崩溃',
    ).not.toThrow();
  });

  it('渲染过程中没有 React 警告（key / 受控组件 / 未知属性）', async () => {
    const { QueryView } = await import('../components/QueryView');
    const { DataView } = await import('../components/DataView');
    const { Sidebar } = await import('../components/Sidebar');
    const { TabBar } = await import('../components/TabBar');
    render(createElement(Sidebar, { width: 252 }));
    render(createElement(TabBar));
    render(createElement(QueryView, { tab: baseTab() }));
    render(createElement(DataView, { tab: dataTab() }));

    const msgs = errors
      .map((a) => (Array.isArray(a) ? String(a[0]) : String(a)))
      .filter((s) => s.includes('Warning:') || s.includes('Each child'));
    expect(msgs, `出现 React 警告:\n${msgs.join('\n')}`).toEqual([]);
  });
});

describe('ResultGrid 交互回归', () => {
  let errors: unknown[] = [];
  const origError = console.error;

  beforeEach(async () => {
    errors = [];
    console.error = (...a: unknown[]) => {
      errors.push(a);
    };
    await seedStore();
  });

  afterEach(() => {
    console.error = origError;
    cleanup();
  });

  async function renderGrid(over: Record<string, unknown> = {}) {
    const { ResultGrid } = await import('../components/ResultGrid');
    const props = {
      columns: COLUMNS,
      rows: ROWS,
      version: 1,
      quote: (s: string) => `\`${s}\``,
      ...over,
    };
    const r = render(createElement(ResultGrid, props as never));
    return { ...r, props };
  }

  it('空列时显示提示而不是崩溃', async () => {
    const { ResultGrid } = await import('../components/ResultGrid');
    const { container } = render(
      createElement(ResultGrid, { columns: [], rows: [], version: 0 } as never),
    );
    expect(container.textContent).toContain('执行 SQL');
  });

  it('渲染所有列 + 行号 + 列类型', async () => {
    const { container } = await renderGrid();
    const heads = container.querySelectorAll('.cell.head');
    expect(heads.length).toBe(COLUMNS.length);
    // 表头第二行是列类型
    expect(container.textContent).toContain('varchar(50)');
    expect(container.textContent).toContain('decimal(10,2)');
  });

  it('NULL / BLOB / 数字有各自的样式类', async () => {
    const { container } = await renderGrid();
    expect(container.querySelectorAll('.cell.null').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.cell.blob').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.cell.num').length).toBeGreaterThan(0);
  });

  it('点击表头触发排序（普通 / Ctrl 多列）', async () => {
    const onSort = vi.fn();
    const { container } = await renderGrid({ onSort });
    const head = container.querySelector('.cell.head.sortable') as HTMLElement;
    expect(head).toBeTruthy();
    fireEvent.click(head);
    expect(onSort).toHaveBeenCalledWith('id', false);
    fireEvent.click(head, { ctrlKey: true });
    expect(onSort).toHaveBeenCalledWith('id', true);
  });

  it('排序指示器按列精确匹配（不会把 id 认成 order_id）', async () => {
    const { container } = await renderGrid({ orderBy: '`amount` DESC, `name` ASC' });
    const marks = [...container.querySelectorAll('.sort-mark')].map((e) => e.textContent);
    expect(marks).toEqual(['▲', '▼']); // name 升序在前，amount 降序在后
  });

  it('点击行号选中整行，Ctrl 点击多选', async () => {
    const { container } = await renderGrid();
    const idxs = container.querySelectorAll('.cell.idx');
    // 第一个是表头 #，跳过
    fireEvent.click(idxs[1]);
    expect(container.querySelectorAll('.grid-row.sel').length).toBe(1);
    fireEvent.click(idxs[2], { ctrlKey: true });
    expect(container.querySelectorAll('.grid-row.sel').length).toBe(2);
  });

  it('右键菜单能打开并包含复制项', async () => {
    const { container } = await renderGrid({ tableName: 'orders' });
    const row = container.querySelector('.grid-row') as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 100, clientY: 100 });
    const menu = document.querySelector('.ctx-menu');
    expect(menu).toBeTruthy();
    expect(menu?.textContent).toContain('复制为 INSERT');
    expect(menu?.textContent).toContain('复制为 CSV');
    expect(menu?.textContent).toContain('查看单元格内容');
  });

  it('没有表名时「复制为 INSERT」被禁用', async () => {
    const { container } = await renderGrid();
    const row = container.querySelector('.grid-row') as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 100, clientY: 100 });
    const disabled = document.querySelector('.ctx-menu .disabled');
    expect(disabled?.textContent).toContain('复制为 INSERT');
  });

  it('列头右键能打开显示/隐藏菜单', async () => {
    const { container } = await renderGrid();
    const head = container.querySelector('.cell.head') as HTMLElement;
    fireEvent.contextMenu(head, { clientX: 100, clientY: 100 });
    expect(document.querySelector('.col-menu')).toBeTruthy();
    expect(document.querySelector('.col-menu')?.textContent).toContain('显示列');
  });

  it('有 filterMenu 时表头出现漏斗按钮', async () => {
    const { container } = await renderGrid({
      filterMenu: {
        sessionId: 's1',
        db: 'shop',
        table: 'orders',
        filters: [],
        onApply: () => {},
        onRemove: () => {},
        onClearAll: () => {},
        onSort: () => {},
        onClearSort: () => {},
        advCount: 0,
        onOpenAdvanced: () => {},
        onClearAdvanced: () => {},
      },
    });
    expect(container.querySelectorAll('.col-funnel').length).toBe(COLUMNS.length);
  });

  it('有筛选条件时显示 chips 栏', async () => {
    const { container } = await renderGrid({
      filterMenu: {
        sessionId: 's1',
        db: 'shop',
        table: 'orders',
        filters: [{ column: 'name', op: 'LIKE', value: 'ab' }],
        onApply: () => {},
        onRemove: () => {},
        onClearAll: () => {},
        onSort: () => {},
        onClearSort: () => {},
        advCount: 2,
        onOpenAdvanced: () => {},
        onClearAdvanced: () => {},
      },
    });
    const chips = container.querySelector('.filter-chips');
    expect(chips?.textContent).toContain('name 包含 ab');
    expect(chips?.textContent).toContain('嵌套条件组（2 个条件）');
  });

  it('Ctrl+A 全选不崩', async () => {
    const { container } = await renderGrid();
    const scroll = container.querySelector('.grid-scroll') as HTMLElement;
    expect(() => fireEvent.keyDown(scroll, { key: 'a', ctrlKey: true })).not.toThrow();
  });

  it('方向键移动光标不崩', async () => {
    const { container } = await renderGrid();
    const scroll = container.querySelector('.grid-scroll') as HTMLElement;
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End', 'PageDown', 'PageUp']) {
      expect(() => fireEvent.keyDown(scroll, { key }), `${key} 崩溃`).not.toThrow();
    }
  });

  it('渲染无 React 警告', async () => {
    await renderGrid({ tableName: 'orders' });
    const msgs = errors
      .map((a) => (Array.isArray(a) ? String(a[0]) : String(a)))
      .filter((s) => s.includes('Warning:'));
    expect(msgs, `出现 React 警告:\n${msgs.join('\n')}`).toEqual([]);
  });
});

describe('分页边界', () => {
  beforeEach(async () => {
    await seedStore();
  });
  afterEach(cleanup);

  const mkData = (over: Record<string, unknown>) =>
    dataTab({
      data: {
        ...(dataTab() as never as { data: Record<string, unknown> }).data,
        ...over,
      },
    });

  it('total 已知：最后一页时下一页禁用', async () => {
    const { DataView } = await import('../components/DataView');
    const { container } = render(
      createElement(DataView, { tab: mkData({ total: 3, limit: 200, offset: 0 }) }),
    );
    const btns = [...container.querySelectorAll('.nav-btn')] as HTMLButtonElement[];
    // [首页, 上一页, 下一页, 最后一页]
    expect(btns[2].disabled).toBe(true);
    expect(btns[3].disabled).toBe(true);
  });

  it('total 未知但当前页满：下一页可用（不能因为 COUNT 失败就锁死翻页）', async () => {
    const { DataView } = await import('../components/DataView');
    const rows = Array.from({ length: 200 }, () => [
      { t: 'Int', v: 1 },
      { t: 'Text', v: 'x' },
      { t: 'Text', v: '0' },
      { t: 'Null' },
      { t: 'Null' },
    ]);
    const { container } = render(
      createElement(DataView, {
        tab: mkData({ total: null, limit: 200, offset: 0, rows }),
      }),
    );
    const btns = [...container.querySelectorAll('.nav-btn')] as HTMLButtonElement[];
    expect(btns[2].disabled).toBe(false);
    // 最后一页仍然禁用（不知道总页数）
    expect(btns[3].disabled).toBe(true);
  });

  it('total 未知且当前页不满：下一页禁用', async () => {
    const { DataView } = await import('../components/DataView');
    const { container } = render(
      createElement(DataView, {
        tab: mkData({ total: null, limit: 200, offset: 0, rows: ROWS }),
      }),
    );
    const btns = [...container.querySelectorAll('.nav-btn')] as HTMLButtonElement[];
    expect(btns[2].disabled).toBe(true);
  });

  it('第一页时首页/上一页禁用', async () => {
    const { DataView } = await import('../components/DataView');
    const { container } = render(
      createElement(DataView, { tab: mkData({ total: 500, limit: 200, offset: 0 }) }),
    );
    const btns = [...container.querySelectorAll('.nav-btn')] as HTMLButtonElement[];
    expect(btns[0].disabled).toBe(true);
    expect(btns[1].disabled).toBe(true);
  });

  it('中间页时四个按钮都可用', async () => {
    const { DataView } = await import('../components/DataView');
    const { container } = render(
      createElement(DataView, { tab: mkData({ total: 500, limit: 200, offset: 200 }) }),
    );
    const btns = [...container.querySelectorAll('.nav-btn')] as HTMLButtonElement[];
    expect(btns.every((b) => !b.disabled)).toBe(true);
  });

  it('记录区间显示正确（total 未知时也不显示 0）', async () => {
    const { DataView } = await import('../components/DataView');
    const { container } = render(
      createElement(DataView, {
        tab: mkData({ total: null, limit: 200, offset: 200, rows: ROWS }),
      }),
    );
    expect(container.textContent).toContain('记录 201 - 203');
  });
});
