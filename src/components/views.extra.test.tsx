import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 图表 / 高级筛选 / 查询生成器 / 服务器监控 / 历史 / DDL 视图。
 */

const {
  historyList,
  metaDatabases,
  metaTables,
  metaColumns,
  serverProcesses,
  serverStatus,
  serverVariables,
  serverKill,
} = vi.hoisted(() => ({
  historyList: vi.fn(),
  metaDatabases: vi.fn(),
  metaTables: vi.fn(),
  metaColumns: vi.fn(),
  serverProcesses: vi.fn(),
  serverStatus: vi.fn(),
  serverVariables: vi.fn(),
  serverKill: vi.fn(),
}));

const writeText = vi.fn((_t: string) => Promise.resolve());

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (t: string) => writeText(t),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.resolve(null),
  save: () => Promise.resolve(null),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const overrides: Record<string, unknown> = {
    historyList,
    metaDatabases,
    metaTables,
    metaColumns,
    serverProcesses,
    serverStatus,
    serverVariables,
    serverKill,
  };
  return {
    ...actual,
    ...overrides,
    api: new Proxy(
      {},
      {
        get: (_t, k) => {
          if (typeof k === 'string' && k in overrides) return overrides[k];
          return () => Promise.resolve(null);
        },
      },
    ),
  };
});

import { ChartView } from './ChartView';
import { AdvancedFilterDialog } from './AdvancedFilterDialog';
import { QueryBuilderDialog } from './QueryBuilderDialog';
import { ServerMonitorDialog } from './ServerMonitorDialog';
import { HistoryPanel } from './HistoryPanel';
import { DdlView } from './DdlView';
import { useApp, type Tab } from '../store/app';
import { useUi } from '../lib/ui';
import type { CellValue, ColumnMeta } from '../lib/types';

const COLS: ColumnMeta[] = [
  { name: 'month', type_name: 'varchar(10)', nullable: true },
  { name: 'amount', type_name: 'int', nullable: true },
  { name: 'qty', type_name: 'decimal(10,2)', nullable: true },
];

const ROWS = [
  [{ t: 'Text', v: '1月' }, { t: 'Int', v: 100 }, { t: 'Float', v: 5 }],
  [{ t: 'Text', v: '2月' }, { t: 'Int', v: 200 }, { t: 'Float', v: 8 }],
  [{ t: 'Text', v: '3月' }, { t: 'Int', v: 150 }, { t: 'Float', v: 6 }],
] as unknown as CellValue[][];

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLElement
    | undefined;

beforeEach(() => {
  writeText.mockClear();
  historyList.mockReset().mockResolvedValue([
    {
      id: 1,
      sql: 'SELECT * FROM orders',
      started_at: 1700000000,
      duration_ms: 12,
      row_count: 5,
      success: true,
      error: null,
    },
    {
      id: 2,
      sql: 'SELEC bad',
      started_at: 1700000100,
      duration_ms: 3,
      row_count: 0,
      success: false,
      error: 'syntax error',
    },
  ]);
  metaDatabases.mockReset().mockResolvedValue(['shop', 'other']);
  metaTables.mockReset().mockResolvedValue([
    { name: 'orders', kind: 'table', rows: 10, comment: null },
    { name: 'users', kind: 'table', rows: 5, comment: null },
    { name: 'v_x', kind: 'view', rows: 0, comment: null },
  ]);
  metaColumns.mockReset().mockResolvedValue([
    { name: 'id', type_name: 'int', nullable: false, key: 'PRI', default: null, extra: '', comment: null },
    { name: 'user_id', type_name: 'int', nullable: true, key: '', default: null, extra: '', comment: null },
  ]);
  serverProcesses.mockReset().mockResolvedValue([
    { id: '1', user: 'root', host: 'localhost', database: 'shop', command: 'Query', time: 2, state: 'executing', info: 'SELECT 1' },
    { id: '2', user: 'app', host: '10.0.0.1', database: 'other', command: 'Sleep', time: 30, state: '', info: '' },
  ]);
  serverStatus.mockReset().mockResolvedValue([
    ['Uptime', '12345'],
    ['Threads_connected', '3'],
  ]);
  serverVariables.mockReset().mockResolvedValue([
    ['max_connections', '151'],
    ['version', '8.0.45'],
  ]);
  serverKill.mockReset().mockResolvedValue(undefined);
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    session: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    connections: [],
    databases: ['shop', 'other'],
    tabs: [],
    activeTabId: null,
    monitorOpen: false,
    qbOpen: false,
    openQueryTab: vi.fn(),
  } as never);
});

afterEach(cleanup);

describe('ChartView', () => {
  it('渲染四种图表类型按钮', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    const labels = [...container.querySelectorAll('.chart-kinds button')].map((b) => b.textContent);
    expect(labels).toEqual(['柱状图', '折线图', '面积图', '饼图']);
  });

  it('默认柱状图并渲染 SVG', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    expect(container.querySelector('svg.chart-svg')).toBeTruthy();
  });

  it('切到折线图', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    fireEvent.click(btn(container, '折线图')!);
    expect(btn(container, '折线图')!.className).toContain('active');
  });

  it('切到面积图', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    fireEvent.click(btn(container, '面积图')!);
    expect(container.querySelector('svg.chart-svg')).toBeTruthy();
  });

  it('切到饼图', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    fireEvent.click(btn(container, '饼图')!);
    expect(container.querySelector('svg.chart-svg')).toBeTruthy();
  });

  it('X 轴下拉含所有列', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    const selects = container.querySelectorAll('.chart-field select');
    const opts = [...selects[0].querySelectorAll('option')].map((o) => o.textContent);
    expect(opts).toEqual(['month', 'amount', 'qty']);
  });

  it('切换 X 轴', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    const selects = container.querySelectorAll('.chart-field select');
    fireEvent.change(selects[0], { target: { value: 'amount' } });
    expect((selects[0] as HTMLSelectElement).value).toBe('amount');
  });

  it('切换 Y 轴', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    const selects = container.querySelectorAll('.chart-field select');
    fireEvent.change(selects[1], { target: { value: 'qty' } });
    expect((selects[1] as HTMLSelectElement).value).toBe('qty');
  });

  it('Y 轴清空后显示无法出图', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    const selects = container.querySelectorAll('.chart-field select');
    fireEvent.change(selects[1], { target: { value: '' } });
    expect(container.textContent).toContain('无法出图');
  });

  it('聚合方式可切换', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    const selects = container.querySelectorAll('.chart-field select');
    const aggOpts = [...selects[2].querySelectorAll('option')].map((o) => o.textContent);
    expect(aggOpts).toEqual(['不聚合', '求和', '平均', '计数', '最小', '最大']);
    fireEvent.change(selects[2], { target: { value: 'avg' } });
    expect((selects[2] as HTMLSelectElement).value).toBe('avg');
  });

  it('空结果时显示无法出图', () => {
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: [], onClose: vi.fn() }),
    );
    expect(container.textContent).toContain('无法出图');
  });

  it('无列时显示无法出图', () => {
    const { container } = render(
      createElement(ChartView, { columns: [], rows: [], onClose: vi.fn() }),
    );
    expect(container.textContent).toContain('无法出图');
  });

  it('列就绪后自动补齐配置（空列 -> 有列）', () => {
    const { container, rerender } = render(
      createElement(ChartView, { columns: [], rows: [], onClose: vi.fn() }),
    );
    expect(container.textContent).toContain('无法出图');
    rerender(createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }));
    expect(container.querySelector('svg.chart-svg')).toBeTruthy();
  });

  it('关闭按钮回调', () => {
    const onClose = vi.fn();
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose }),
    );
    fireEvent.click(btn(container, '关闭')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('导出 SVG 触发下载', () => {
    const clickSpy = vi.fn();
    const origCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'a') (el as HTMLAnchorElement).click = clickSpy;
      return el;
    });
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => 'blob:x');
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: ROWS, onClose: vi.fn() }),
    );
    fireEvent.click(btn(container, 'SVG')!);
    expect(clickSpy).toHaveBeenCalled();
    createSpy.mockRestore();
  });

  it('X 轴标签过长时旋转', () => {
    const longRows = [
      [{ t: 'Text', v: 'a-very-long-label-name' }, { t: 'Int', v: 1 }, { t: 'Float', v: 1 }],
      [{ t: 'Text', v: 'another-long-label' }, { t: 'Int', v: 2 }, { t: 'Float', v: 2 }],
    ] as unknown as CellValue[][];
    const { container } = render(
      createElement(ChartView, { columns: COLS, rows: longRows, onClose: vi.fn() }),
    );
    const rotated = [...container.querySelectorAll('.chart-tick')].some((t) =>
      t.getAttribute('transform')?.includes('rotate'),
    );
    expect(rotated).toBe(true);
  });
});

describe('AdvancedFilterDialog', () => {
  const props = (over: Record<string, unknown> = {}) => ({
    columns: COLS,
    kind: 'mysql',
    initial: null,
    db: 'shop',
    table: 'orders',
    onApply: vi.fn(),
    onClose: vi.fn(),
    ...over,
  });

  it('初始带一个空条件行', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    expect(container.querySelectorAll('.af-cond')).toHaveLength(1);
    // 空条件（未选列）不参与筛选
    expect(container.querySelector('.af-preview')?.textContent).toContain('添加条件');
  });

  it('空条件时应用按钮禁用', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    expect(btn(container, '应用筛选')!.hasAttribute('disabled')).toBe(true);
  });

  it('添加条件后多一行', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    fireEvent.click(btn(container, '+ 条件')!);
    expect(container.querySelectorAll('.af-cond')).toHaveLength(2);
  });

  it('添加分组', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    fireEvent.click(btn(container, '+ 分组')!);
    expect(container.querySelectorAll('.af-group').length).toBeGreaterThan(1);
  });

  it('嵌套到第 3 层后不再显示「+ 分组」', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    fireEvent.click(btn(container, '+ 分组')!);
    const inner = container.querySelectorAll('.af-group')[1];
    fireEvent.click([...inner.querySelectorAll('button')].find((b) => b.textContent === '+ 分组')!);
    const deepest = container.querySelectorAll('.af-group')[2];
    expect([...deepest.querySelectorAll('button')].some((b) => b.textContent === '+ 分组')).toBe(
      false,
    );
  });

  it('切换 AND / OR', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    const join = container.querySelector('.af-join') as HTMLElement;
    expect(join.textContent).toBe('AND');
    fireEvent.click(join);
    expect(container.querySelector('.af-join')?.textContent).toBe('OR');
    expect(container.querySelector('.af-join')?.className).toContain('or');
  });

  it('填条件后 SQL 预览更新', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    const selects = container.querySelectorAll('.af-cond select');
    fireEvent.change(selects[0], { target: { value: 'amount' } });
    fireEvent.change(selects[1], { target: { value: '>' } });
    const input = container.querySelector('.af-cond input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '100' } });
    expect(container.querySelector('.af-preview')?.textContent).toContain('amount');
    expect(container.querySelector('.af-preview')?.textContent).toContain('100');
  });

  it('IS NULL 时不显示值输入', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    const selects = container.querySelectorAll('.af-cond select');
    fireEvent.change(selects[0], { target: { value: 'amount' } });
    fireEvent.change(selects[1], { target: { value: 'IS NULL' } });
    expect(container.querySelector('.af-cond input')).toBeNull();
  });

  it('BETWEEN 显示两个输入框', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    const selects = container.querySelectorAll('.af-cond select');
    fireEvent.change(selects[0], { target: { value: 'amount' } });
    fireEvent.change(selects[1], { target: { value: 'BETWEEN' } });
    expect(container.querySelectorAll('.af-cond input')).toHaveLength(2);
  });

  it('删除条件', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    fireEvent.click(btn(container, '+ 条件')!);
    expect(container.querySelectorAll('.af-cond')).toHaveLength(2);
    fireEvent.click(container.querySelector('.af-cond .af-del')!);
    expect(container.querySelectorAll('.af-cond')).toHaveLength(1);
  });

  it('删除嵌套分组', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    fireEvent.click(btn(container, '+ 分组')!);
    const inner = container.querySelectorAll('.af-group')[1];
    fireEvent.click(inner.querySelector('.af-del')!);
    expect(container.querySelectorAll('.af-group')).toHaveLength(1);
  });

  it('条件数显示在预览头', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    const selects = container.querySelectorAll('.af-cond select');
    fireEvent.change(selects[0], { target: { value: 'amount' } });
    fireEvent.click(btn(container, '+ 条件')!);
    const s2 = container.querySelectorAll('.af-cond select');
    fireEvent.change(s2[2], { target: { value: 'qty' } });
    expect(container.querySelector('.af-count')?.textContent).toContain('2');
  });

  it('应用回调传 root', () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    const { container } = render(
      createElement(AdvancedFilterDialog, props({ onApply, onClose })),
    );
    const selects = container.querySelectorAll('.af-cond select');
    fireEvent.change(selects[0], { target: { value: 'amount' } });
    fireEvent.change(selects[1], { target: { value: '>' } });
    fireEvent.change(container.querySelector('.af-cond input')!, { target: { value: '1' } });
    fireEvent.click(btn(container, '应用筛选')!);
    expect(onApply).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('重置回到单个空条件', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    fireEvent.click(btn(container, '+ 条件')!);
    expect(container.querySelectorAll('.af-cond')).toHaveLength(2);
    fireEvent.click(btn(container, '重置')!);
    expect(container.querySelectorAll('.af-cond')).toHaveLength(1);
  });

  it('取消关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(AdvancedFilterDialog, props({ onClose })));
    fireEvent.click(btn(container, '取消')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('初始条件回填', () => {
    const initial = {
      id: 'g1',
      type: 'group' as const,
      join: 'OR' as const,
      children: [
        { id: 'c1', type: 'cond' as const, column: 'amount', op: 'gt' as const, value: '5' },
      ],
    };
    const { container } = render(createElement(AdvancedFilterDialog, props({ initial })));
    expect(container.querySelector('.af-join')?.textContent).toBe('OR');
    expect(container.querySelectorAll('.af-cond')).toHaveLength(1);
  });

  it('显示目标库表', () => {
    const { container } = render(createElement(AdvancedFilterDialog, props()));
    expect(container.textContent).toContain('shop');
    expect(container.textContent).toContain('orders');
  });
});

describe('QueryBuilderDialog', () => {
  const open = () => useApp.setState({ qbOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(QueryBuilderDialog));
    expect(container.querySelector('.qb-modal')).toBeNull();
  });

  it('打开时加载库和表', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
  });

  it('只列 table 不列 view', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    expect(container.textContent).not.toContain('v_x');
  });

  it('未选表时 SQL 为空且按钮禁用', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    expect(container.querySelector('.qb-preview')?.textContent).toContain('选择表');
    expect(btn(container, '打开为查询')!.hasAttribute('disabled')).toBe(true);
  });

  it('勾选表生成 SQL', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(container.querySelectorAll('.qb-table-item input')[0]);
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    await waitFor(() =>
      expect(container.querySelector('.qb-preview')?.textContent).toContain('SELECT'),
    );
  });

  it('取消勾选表移除', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    const cb = container.querySelectorAll('.qb-table-item input')[0];
    fireEvent.click(cb);
    await waitFor(() => expect(container.querySelector('.qb-preview')?.textContent).toContain('SELECT'));
    fireEvent.click(cb);
    await waitFor(() =>
      expect(container.querySelector('.qb-preview')?.textContent).toContain('选择表'),
    );
  });

  it('DISTINCT 开关影响 SQL', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(container.querySelectorAll('.qb-table-item input')[0]);
    await waitFor(() => expect(container.querySelector('.qb-preview')?.textContent).toContain('SELECT'));
    const distinct = container.querySelector('.qb-toolbar input[type="checkbox"]')!;
    fireEvent.click(distinct);
    await waitFor(() =>
      expect(container.querySelector('.qb-preview')?.textContent).toContain('DISTINCT'),
    );
  });

  it('LIMIT 输入影响 SQL', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(container.querySelectorAll('.qb-table-item input')[0]);
    await waitFor(() => expect(container.querySelector('.qb-preview')?.textContent).toContain('LIMIT'));
    fireEvent.change(container.querySelector('.qb-num')!, { target: { value: '10' } });
    await waitFor(() =>
      expect(container.querySelector('.qb-preview')?.textContent).toContain('LIMIT 10'),
    );
  });

  it('LIMIT 清空后不生成 LIMIT', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(container.querySelectorAll('.qb-table-item input')[0]);
    fireEvent.change(container.querySelector('.qb-num')!, { target: { value: '' } });
    await waitFor(() =>
      expect(container.querySelector('.qb-preview')?.textContent).not.toContain('LIMIT'),
    );
  });

  it('打开为查询调用 openQueryTab', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(container.querySelectorAll('.qb-table-item input')[0]);
    await waitFor(() => expect(btn(container, '打开为查询')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '打开为查询')!);
    expect(useApp.getState().openQueryTab).toHaveBeenCalled();
    expect(useApp.getState().qbOpen).toBe(false);
  });

  it('切换数据库重置已选表', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(container.querySelectorAll('.qb-table-item input')[0]);
    await waitFor(() => expect(container.querySelector('.qb-preview')?.textContent).toContain('SELECT'));
    fireEvent.change(container.querySelector('.qb-toolbar select')!, {
      target: { value: 'other' },
    });
    await waitFor(() =>
      expect(container.querySelector('.qb-preview')?.textContent).toContain('选择表'),
    );
  });

  it('取消按钮关闭', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(btn(container, '取消')!);
    expect(useApp.getState().qbOpen).toBe(false);
  });

  it('关闭图标关闭', async () => {
    open();
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    fireEvent.click(container.querySelector('.dialog-header .icon-btn')!);
    expect(useApp.getState().qbOpen).toBe(false);
  });
});

describe('ServerMonitorDialog', () => {
  const open = () => useApp.setState({ monitorOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(ServerMonitorDialog));
    expect(container.querySelector('.monitor-modal')).toBeNull();
  });

  it('打开时加载进程', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.monitor-table tbody tr')).toHaveLength(2));
  });

  it('三个页签', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    const tabs = [...container.querySelectorAll('.dialog-tabs button')].map((b) => b.textContent);
    expect(tabs[0]).toContain('进程');
    expect(tabs[1]).toBe('状态');
    expect(tabs[2]).toBe('变量');
  });

  it('切到状态页加载状态', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    fireEvent.click(btn(container, '状态')!);
    await waitFor(() => expect(serverStatus).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('Uptime'));
  });

  it('切到变量页加载变量', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    fireEvent.click(btn(container, '变量')!);
    await waitFor(() => expect(serverVariables).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('max_connections'));
  });

  it('过滤进程', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(container.querySelectorAll('.monitor-table tbody tr')).toHaveLength(2));
    fireEvent.change(container.querySelector('.monitor-filter')!, { target: { value: 'app' } });
    expect(container.querySelectorAll('.monitor-table tbody tr')).toHaveLength(1);
  });

  it('过滤状态键值', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    fireEvent.click(btn(container, '状态')!);
    await waitFor(() => expect(container.textContent).toContain('Uptime'));
    fireEvent.change(container.querySelector('.monitor-filter')!, { target: { value: 'threads' } });
    expect(container.textContent).not.toContain('Uptime');
  });

  it('刷新按钮重新加载', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    const n = serverProcesses.mock.calls.length;
    fireEvent.click(btn(container, '刷新')!);
    await waitFor(() => expect(serverProcesses.mock.calls.length).toBeGreaterThan(n));
  });

  it('加载失败显示错误条', async () => {
    serverProcesses.mockRejectedValue(new Error('权限不足'));
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() =>
      expect(container.querySelector('.error-bar')?.textContent).toContain('权限不足'),
    );
  });

  it('终止会话需确认', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(container.querySelectorAll('.kill-btn').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.kill-btn')[0]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.title).toBe('终止会话');
  });

  it('确认后终止会话', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(container.querySelectorAll('.kill-btn').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.kill-btn')[0]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(serverKill).toHaveBeenCalledWith('s1', '1'));
  });

  it('取消不终止', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(container.querySelectorAll('.kill-btn').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.kill-btn')[0]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(false));
    expect(serverKill).not.toHaveBeenCalled();
  });

  it('自动刷新开关', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    const auto = container.querySelector('.monitor-auto input') as HTMLInputElement;
    fireEvent.click(auto);
    expect(auto.checked).toBe(true);
    vi.useRealTimers();
  });

  it('关闭按钮关闭', async () => {
    open();
    const { container } = render(createElement(ServerMonitorDialog));
    await waitFor(() => expect(serverProcesses).toHaveBeenCalled());
    fireEvent.click(btn(container, '关闭')!);
    expect(useApp.getState().monitorOpen).toBe(false);
  });
});

describe('HistoryPanel', () => {
  it('加载并显示历史', async () => {
    const { container } = render(createElement(HistoryPanel, { onClose: vi.fn() }));
    await waitFor(() => expect(container.querySelectorAll('.history-item')).toHaveLength(2));
    expect(container.querySelector('h3')?.textContent).toContain('2');
  });

  it('失败的记录有 failed 样式', async () => {
    const { container } = render(createElement(HistoryPanel, { onClose: vi.fn() }));
    await waitFor(() => expect(container.querySelectorAll('.history-item')).toHaveLength(2));
    expect(container.querySelectorAll('.history-item.failed')).toHaveLength(1);
    expect(container.textContent).toContain('syntax error');
  });

  it('搜索过滤', async () => {
    const { container } = render(createElement(HistoryPanel, { onClose: vi.fn() }));
    await waitFor(() => expect(container.querySelectorAll('.history-item')).toHaveLength(2));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'orders' } });
    expect(container.querySelectorAll('.history-item')).toHaveLength(1);
  });

  it('搜索大小写不敏感', async () => {
    const { container } = render(createElement(HistoryPanel, { onClose: vi.fn() }));
    await waitFor(() => expect(container.querySelectorAll('.history-item')).toHaveLength(2));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'ORDERS' } });
    expect(container.querySelectorAll('.history-item')).toHaveLength(1);
  });

  it('无结果显示提示', async () => {
    historyList.mockResolvedValue([]);
    const { container } = render(createElement(HistoryPanel, { onClose: vi.fn() }));
    await waitFor(() => expect(container.textContent).toContain('暂无历史'));
  });

  it('点击记录打开查询标签并关闭', async () => {
    const onClose = vi.fn();
    const { container } = render(createElement(HistoryPanel, { onClose }));
    await waitFor(() => expect(container.querySelectorAll('.history-item')).toHaveLength(2));
    fireEvent.click(container.querySelectorAll('.history-item')[0]);
    expect(useApp.getState().openQueryTab).toHaveBeenCalledWith(
      'SELECT * FROM orders',
      '历史查询',
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('加载失败不崩', async () => {
    historyList.mockRejectedValue(new Error('boom'));
    const { container } = render(createElement(HistoryPanel, { onClose: vi.fn() }));
    await waitFor(() => expect(container.textContent).toContain('暂无历史'));
  });

  it('关闭按钮关闭', async () => {
    const onClose = vi.fn();
    const { container } = render(createElement(HistoryPanel, { onClose }));
    await waitFor(() => expect(container.querySelectorAll('.history-item')).toHaveLength(2));
    fireEvent.click(btn(container, '关闭')!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('DdlView', () => {
  const tab = {
    id: 'd1',
    kind: 'ddl',
    title: 'DDL · orders',
    sql: '',
    resultSets: [],
    activeSet: 0,
    db: 'shop',
    table: 'orders',
    ddl: 'CREATE TABLE `orders` (`id` int)',
    running: false,
    queryId: null,
    status: '',
    error: null,
  } as Tab;

  it('渲染 DDL 内容', () => {
    const { container } = render(createElement(DdlView, { tab }));
    expect(container.querySelector('.ddl-view')?.textContent).toContain('CREATE TABLE');
  });

  it('显示库表名', () => {
    const { container } = render(createElement(DdlView, { tab }));
    expect(container.textContent).toContain('shop.orders');
  });

  it('在编辑器中打开', () => {
    const { container } = render(createElement(DdlView, { tab }));
    fireEvent.click(btn(container, '在编辑器中打开')!);
    expect(useApp.getState().openQueryTab).toHaveBeenCalledWith(
      'CREATE TABLE `orders` (`id` int)',
      '编辑 · orders',
    );
  });

  it('复制 DDL', async () => {
    const { container } = render(createElement(DdlView, { tab }));
    fireEvent.click(btn(container, '复制')!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('CREATE TABLE `orders` (`id` int)'));
  });

  it('ddl 为空时不崩', () => {
    const empty = { ...tab, ddl: undefined } as unknown as Tab;
    const { container } = render(createElement(DdlView, { tab: empty }));
    expect(container.querySelector('.ddl-view')).toBeTruthy();
  });
});
