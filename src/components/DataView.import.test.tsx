import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * DataView 补充：列头筛选菜单回调（排序 / 清除排序 / 清除筛选）、
 * 高级筛选应用、导出回调。
 */

const { importPreview, importRun, importSheets, importCancel, openFile } = vi.hoisted(() => ({
  importPreview: vi.fn(),
  importRun: vi.fn(),
  importSheets: vi.fn(),
  importCancel: vi.fn(),
  openFile: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...a: unknown[]) => openFile(...a),
  save: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.resolve(null),
  Channel: class {
    onmessage: ((e: unknown) => void) | null = null;
  },
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const overrides: Record<string, unknown> = { importPreview, importRun, importSheets, importCancel };
  return {
    ...actual,
    ...overrides,
    api: new Proxy(
      {},
      { get: (_t, k) => (typeof k === 'string' && k in overrides ? overrides[k] : () => Promise.resolve(null)) },
    ),
  };
});

import { DataView } from './DataView';
import { ImportDialog } from './ImportDialog';
import { useApp, type Tab } from '../store/app';
import { useUi } from '../lib/ui';
import type { CellValue, ColumnMeta } from '../lib/types';

const COLS: ColumnMeta[] = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
];

const ROWS = [
  [{ t: 'Int', v: 1 }, { t: 'Text', v: 'a' }],
  [{ t: 'Int', v: 2 }, { t: 'Text', v: 'b' }],
] as unknown as CellValue[][];

/** 取最近一次 importPreview 的 options 参数 */
const lastOpts = () =>
  (importPreview.mock.calls[importPreview.mock.calls.length - 1] as unknown[])[4] as Record<
    string,
    unknown
  >;

const loadData = vi.fn();
const setColumnFilter = vi.fn();
const removeColumnFilter = vi.fn();
const clearColumnFilters = vi.fn();
const setAdvFilter = vi.fn();
const exportTab = vi.fn();

const mkTab = (over: Partial<Tab> = {}): Tab =>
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
      columns: COLS,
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

beforeEach(() => {
  loadData.mockReset();
  setColumnFilter.mockReset();
  removeColumnFilter.mockReset();
  clearColumnFilters.mockReset();
  setAdvFilter.mockReset();
  exportTab.mockReset();
  importPreview.mockReset().mockResolvedValue({
    source_columns: ['id', 'name'],
    target_columns: ['id', 'name'],
    total_rows: 10,
    rows: [['1', 'a']],
  });
  importRun.mockReset().mockResolvedValue(10);
  importCancel.mockReset().mockResolvedValue(undefined);
  importSheets.mockReset().mockResolvedValue([]);
  openFile.mockReset().mockResolvedValue('/tmp/a.csv');
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    session: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    connections: [],
    databases: ['shop'],
    tabs: [],
    activeTabId: null,
    version: 0,
    loadData,
    setColumnFilter,
    removeColumnFilter,
    clearColumnFilters,
    setAdvFilter,
    exportTab,
    importOpen: false,
    importTarget: null,
  } as never);
});

afterEach(cleanup);

describe('DataView 列头筛选回调', () => {
  const withFilters = (): Tab => {
    const t = mkTab();
    t.data!.filters = [{ column: 'name', op: '=', value: 'a' }];
    return t;
  };

  it('漏斗菜单排序 ASC 写入 orderBy', () => {
    const { container } = render(createElement(DataView, { tab: withFilters() }));
    fireEvent.click(container.querySelector('.col-funnel')!);
    const item = [...container.querySelectorAll('.ctx-menu > div, .ctx-menu div')].find((d) =>
      d.textContent?.includes('升序'),
    );
    if (item) fireEvent.click(item);
    expect(loadData).toHaveBeenCalled();
  });

  it('chips 上的 × 调用 removeColumnFilter', () => {
    const { container } = render(createElement(DataView, { tab: withFilters() }));
    fireEvent.click(container.querySelector('.fc-x')!);
    expect(removeColumnFilter).toHaveBeenCalledWith('t1', 'name');
  });

  it('全部清除调用 clearColumnFilters', () => {
    const { container } = render(createElement(DataView, { tab: withFilters() }));
    fireEvent.click(container.querySelector('.fc-clear')!);
    expect(clearColumnFilters).toHaveBeenCalledWith('t1');
  });

  it('高级筛选 chip 的 × 清除高级筛选', () => {
    const t = mkTab();
    t.data!.advFilter = {
      type: 'group',
      join: 'and',
      children: [{ type: 'cond', column: 'id', op: 'eq', value: '1' }],
    } as never;
    const { container } = render(createElement(DataView, { tab: t }));
    fireEvent.click(container.querySelector('.fc-adv .fc-x')!);
    expect(setAdvFilter).toHaveBeenCalledWith('t1', null);
  });

  it('高级筛选对话框应用后写回', async () => {
    const { container } = render(createElement(DataView, { tab: mkTab() }));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent?.includes('高级筛选'))!);
    await waitFor(() => expect(container.querySelector('.af-modal')).toBeTruthy());
    const selects = container.querySelectorAll('.af-cond select');
    fireEvent.change(selects[0], { target: { value: 'id' } });
    fireEvent.change(selects[1], { target: { value: '>' } });
    fireEvent.change(container.querySelector('.af-cond input')!, { target: { value: '5' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '应用筛选')!);
    await waitFor(() => expect(setAdvFilter).toHaveBeenCalled());
    expect(setAdvFilter.mock.calls[0][0]).toBe('t1');
  });

  it('高级筛选对话框取消不写回', async () => {
    const { container } = render(createElement(DataView, { tab: mkTab() }));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent?.includes('高级筛选'))!);
    await waitFor(() => expect(container.querySelector('.af-modal')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '取消')!);
    expect(setAdvFilter).not.toHaveBeenCalled();
  });

  it('导出对话框确认后调用 exportTab', async () => {
    const { container } = render(createElement(DataView, { tab: mkTab() }));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent?.includes('导出'))!);
    await waitFor(() => expect(container.textContent).toContain('导出结果'));
    // 导出对话框里的路径输入是最后一个 input
    const inputs = container.querySelectorAll('.dialog input');
    fireEvent.change(inputs[inputs.length - 1], { target: { value: '/tmp/a.csv' } });
    const exportBtn = [...container.querySelectorAll('.dialog button')].find(
      (b) => b.textContent === '导出',
    )!;
    fireEvent.click(exportBtn);
    await waitFor(() => expect(exportTab).toHaveBeenCalledWith('t1', '/tmp/a.csv', 'csv'));
  });

  it('筛选行输入调用 setColFilter', () => {
    const setColFilter = vi.fn();
    useApp.setState({ setColFilter } as never);
    const { container } = render(createElement(DataView, { tab: mkTab() }));
    const input = container.querySelector('.filter-cell input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '>1' } });
    expect(setColFilter).toHaveBeenCalledWith('t1', 'id', '>1');
  });

  it('筛选行回车触发 loadData', () => {
    const { container } = render(createElement(DataView, { tab: mkTab() }));
    const input = container.querySelector('.filter-cell input') as HTMLInputElement;
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(loadData).toHaveBeenCalledWith('t1', { offset: 0 });
  });

  it('列头 Ctrl+点击追加多列排序', () => {
    const t = mkTab();
    t.data!.orderBy = '`id` ASC';
    const { container } = render(createElement(DataView, { tab: t }));
    fireEvent.click(container.querySelectorAll('.cell.head')[1], { ctrlKey: true });
    expect(loadData).toHaveBeenCalled();
    expect(loadData.mock.calls[0][1].orderBy).toContain('`id` ASC');
    expect(loadData.mock.calls[0][1].orderBy).toContain('`name` ASC');
  });

  it('PostgreSQL 方言排序用双引号', () => {
    useApp.setState({
      sessions: { c1: { session_id: 's1', kind: 'postgres', version: '16', database: 'shop' } },
      activeConnId: 'c1',
      session: { session_id: 's1', kind: 'postgres', version: '16', database: 'shop' },
    });
    const { container } = render(createElement(DataView, { tab: mkTab() }));
    fireEvent.click(container.querySelectorAll('.cell.head')[0]);
    expect(loadData.mock.calls[0][1].orderBy).toContain('"id"');
  });
});

describe('ImportDialog 选项', () => {
  const openImport = () =>
    useApp.setState({ importOpen: true, importTarget: { db: 'shop', table: 'orders' } });

  it('切换 JSON 格式', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    const radios = container.querySelectorAll('.check-row input[type="radio"]');
    fireEvent.click(radios[1]);
    await waitFor(() => expect(lastOpts().format).toBe('json'));
  });

  it('首行是表头勾选影响预览', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    const boxes = container.querySelectorAll('.check-row input[type="checkbox"]');
    fireEvent.click(boxes[0]);
    await waitFor(() => expect(lastOpts().hasHeader).toBe(false));
  });

  it('空串当 NULL 勾选影响预览', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    const boxes = container.querySelectorAll('.check-row input[type="checkbox"]');
    fireEvent.click(boxes[1]);
    await waitFor(() => expect(lastOpts().emptyAsNull).toBe(true));
  });

  it('导入前清空表勾选影响预览', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    const boxes = container.querySelectorAll('.check-row input[type="checkbox"]');
    fireEvent.click(boxes[2]);
    await waitFor(() => expect(lastOpts().truncateFirst).toBe(true));
  });

  it('跳过行数影响预览', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    fireEvent.change(container.querySelector('.mini-num')!, { target: { value: '2' } });
    await waitFor(() => expect(lastOpts().skipRows).toBe(2));
  });

  it('Excel 工作表下拉可切换', async () => {
    openFile.mockResolvedValue('/tmp/a.xlsx');
    importSheets.mockResolvedValue(['Sheet1', 'Sheet2']);
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.textContent).toContain('工作表'));
    const sheetSel = [...container.querySelectorAll('select')].find((s) =>
      [...s.querySelectorAll('option')].some((o) => o.textContent === 'Sheet2'),
    ) as HTMLSelectElement;
    fireEvent.change(sheetSel, { target: { value: 'Sheet2' } });
    await waitFor(() => expect(lastOpts().sheet).toBe('Sheet2'));
  });

  it('工作表读取失败不崩', async () => {
    openFile.mockResolvedValue('/tmp/a.xlsx');
    importSheets.mockRejectedValue(new Error('boom'));
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(importSheets).toHaveBeenCalled());
    expect(container.querySelector('.import-modal')).toBeTruthy();
  });

  it('导入时 Channel 事件写日志', async () => {
    importRun.mockImplementation(async (_spec: unknown, ch: { onmessage: (e: unknown) => void }) => {
      ch.onmessage({ event: 'log', message: '读取第 1 批' });
      ch.onmessage({ event: 'progress', rows: 5, total: 10 });
      ch.onmessage({ event: 'done', rows: 10 });
      return 10;
    });
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '开始导入')!);
    await waitFor(() => expect(container.textContent).toContain('读取第 1 批'));
    await waitFor(() => expect(container.textContent).toContain('完成：导入 10 行'));
  });

  it('导入中可取消', async () => {
    const finishRef: { current: ((n: number) => void) | null } = { current: null };
    importRun.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finishRef.current = resolve;
        }),
    );
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '开始导入')!);
    await waitFor(() => expect(container.textContent).toContain('取消'));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '取消')!);
    await waitFor(() => expect(importCancel).toHaveBeenCalledWith('s1'));
    finishRef.current?.(0);
  });

  it('error 事件写错误日志', async () => {
    importRun.mockImplementation(async (_spec: unknown, ch: { onmessage: (e: unknown) => void }) => {
      ch.onmessage({ event: 'error', message: '第 3 行格式错误' });
      return 0;
    });
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '开始导入')!);
    await waitFor(() => expect(container.textContent).toContain('第 3 行格式错误'));
  });

  it('导入时目标表正开着会刷新它', async () => {
    const loadDataSpy = vi.fn();
    useApp.setState({
      importOpen: true,
      importTarget: { db: 'shop', table: 'orders' },
      tabs: [
        {
          id: 'd1',
          kind: 'data',
          db: 'shop',
          table: 'orders',
          data: { columns: [], rows: [], total: 0, sql: '', limit: 200, offset: 0, orderBy: '', filter: '', colFilters: {}, filters: [], advFilter: null, pk: [], loading: false },
        },
      ],
      loadData: loadDataSpy,
    } as never);
    const { container } = render(createElement(ImportDialog));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '开始导入')!);
    await waitFor(() => expect(loadDataSpy).toHaveBeenCalledWith('d1', { offset: 0 }));
  });

  it('遮罩点击关闭', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.mouseDown(container.querySelector('.dialog-overlay')!);
    expect(useApp.getState().importOpen).toBe(false);
  });

  it('关闭图标关闭', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(container.querySelector('.dialog-header .icon-btn')!);
    expect(useApp.getState().importOpen).toBe(false);
  });
});
