import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * DataView / MenuBar / QueryView 三个主视图。
 */

const { formatSql, loadDataSpy, fakeSel } = vi.hoisted(() => ({
  formatSql: vi.fn(),
  loadDataSpy: vi.fn(),
  /** 测试里控制「编辑器当前选区」：null = 无选区（返回全文） */
  fakeSel: { value: null as string | null },
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: () => Promise.resolve(() => {}),
    close: () => Promise.resolve(),
    destroy: () => Promise.resolve(),
    label: 'main',
  }),
}));

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    static getByLabel() {
      return Promise.resolve(null);
    }
    constructor() {
      return { once: () => {} };
    }
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.resolve(null),
  save: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    formatSql,
    api: new Proxy({}, { get: () => () => Promise.resolve(null) }),
  };
});

// SqlEditor 依赖 CodeMirror，测试里换成轻量替身
vi.mock('./SqlEditor', () => ({
  SqlEditor: ({
    value,
    onChange,
    onRun,
    handleRef,
  }: {
    value: string;
    onChange: (v: string) => void;
    onRun: (sql: string) => void;
    handleRef?: { current: unknown };
  }) => {
    if (handleRef) {
      handleRef.current = {
        getSelectionOrAll: () => fakeSel.value ?? value,
        replaceAll: (v: string) => onChange(v),
        find: () => {},
      };
    }
    return createElement('textarea', {
      className: 'fake-editor',
      value,
      onChange: (e: { target: { value: string } }) => onChange(e.target.value),
      onKeyDown: (e: { key: string; ctrlKey: boolean }) => {
        if (e.key === 'Enter' && e.ctrlKey) onRun(value);
      },
    });
  },
}));

import { DataView } from './DataView';
import { MenuBar } from './MenuBar';
import { QueryView } from './QueryView';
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
      columns: COLS,
      rows: ROWS,
      total: 2,
      sql: 'SELECT * FROM orders LIMIT 200',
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
    title: '查询 1',
    sql: 'SELECT 1',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...over,
  }) as Tab;

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLElement
    | undefined;

beforeEach(() => {
  fakeSel.value = null;
  formatSql.mockReset().mockResolvedValue('SELECT\n  1');
  loadDataSpy.mockReset();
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
    theme: 'dark',
    resolvedTheme: 'dark',
    schemaCache: {},
    // 用 spy 替换真实动作，避免真的发请求
    loadData: loadDataSpy,
    runTab: vi.fn(),
    cancelTab: vi.fn(),
    openPlanTab: vi.fn(),
    openQueryTab: vi.fn(),
    closeTab: vi.fn(),
    insertRow: vi.fn(),
    updateCell: vi.fn(),
    deleteRow: vi.fn(),
    deleteRows: vi.fn(),
    setColFilter: vi.fn(),
    setColumnFilter: vi.fn(),
    removeColumnFilter: vi.fn(),
    clearColumnFilters: vi.fn(),
    setAdvFilter: vi.fn(),
    setTabSql: vi.fn(),
    patchTab: vi.fn(),
    setActiveSet: vi.fn(),
    loadSchema: vi.fn(),
  } as never);
});

afterEach(cleanup);

describe('DataView', () => {
  it('无 data 时显示加载中', () => {
    const { container } = render(
      createElement(DataView, { tab: mkDataTab({ data: undefined }) }),
    );
    expect(container.textContent).toContain('加载中');
  });

  it('渲染工具栏、网格、记录条', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    expect(container.querySelector('.toolbar')).toBeTruthy();
    expect(container.querySelector('.result-pane')).toBeTruthy();
    expect(container.querySelector('.recordbar')).toBeTruthy();
  });

  it('刷新按钮调用 loadData', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '刷新')!);
    expect(loadDataSpy).toHaveBeenCalledWith('t1');
  });

  it('Redis 数据页显示「编辑键」入口', () => {
    useApp.setState({
      sessions: {
        c1: { session_id: 's1', kind: 'redis', version: 'Redis 7', database: '0' },
      },
      session: { session_id: 's1', kind: 'redis', version: 'Redis 7', database: '0' },
    });
    const { container } = render(
      createElement(DataView, { tab: mkDataTab({ table: 'user:1' }) }),
    );
    expect(btn(container, '编辑键')).toBeTruthy();
  });

  it('加载中时刷新按钮禁用', () => {
    const tab = mkDataTab();
    tab.data!.loading = true;
    const { container } = render(createElement(DataView, { tab }));
    expect(btn(container, '刷新')!.hasAttribute('disabled')).toBe(true);
  });

  it('显示 loading-bar', () => {
    const tab = mkDataTab();
    tab.data!.loading = true;
    const { container } = render(createElement(DataView, { tab }));
    expect(container.querySelector('.loading-bar')).toBeTruthy();
  });

  it('错误条点击清除', () => {
    const { container } = render(
      createElement(DataView, { tab: mkDataTab({ error: '查询失败' }) }),
    );
    const bar = container.querySelector('.error-bar') as HTMLElement;
    expect(bar.textContent).toBe('查询失败');
    fireEvent.click(bar);
    expect(useApp.getState().patchTab).toHaveBeenCalledWith('t1', { error: null });
  });

  it('显示 SQL 提示', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    expect(container.querySelector('.sql-hint')?.textContent).toContain('SELECT * FROM orders');
  });

  it('WHERE 输入回车应用', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    const input = container.querySelector('.filter-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'id > 1' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(loadDataSpy).toHaveBeenCalledWith('t1', { filter: 'id > 1', offset: 0 });
  });

  it('应用按钮应用 WHERE', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.change(container.querySelector('.filter-input')!, { target: { value: 'x=1' } });
    fireEvent.click(btn(container, '应用')!);
    expect(loadDataSpy).toHaveBeenCalledWith('t1', { filter: 'x=1', offset: 0 });
  });

  it('每页行数切换', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    const sel = container.querySelector('.filter-bar select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: '500' } });
    expect(loadDataSpy).toHaveBeenCalledWith('t1', { limit: 500, offset: 0 });
  });

  it('高级筛选按钮打开对话框', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '高级筛选')!);
    expect(container.textContent).toContain('高级筛选');
  });

  it('有高级筛选时显示角标', () => {
    const tab = mkDataTab();
    tab.data!.advFilter = {
      type: 'group',
      join: 'and',
      children: [
        { type: 'cond', column: 'id', op: 'eq', value: '1' },
        { type: 'cond', column: 'name', op: 'eq', value: 'a' },
      ],
    } as never;
    const { container } = render(createElement(DataView, { tab }));
    expect(container.querySelector('.tb-badge')?.textContent).toBe('2');
  });

  it('图表按钮切换 ChartView', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '图表')!);
    expect(container.querySelector('.chart-wrap')).toBeTruthy();
  });

  it('无数据时图表按钮禁用', () => {
    const tab = mkDataTab();
    tab.data!.rows = [];
    const { container } = render(createElement(DataView, { tab }));
    expect(btn(container, '图表')!.hasAttribute('disabled')).toBe(true);
  });

  it('导出按钮打开导出对话框', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '导出')!);
    expect(container.textContent).toContain('导出结果');
  });

  it('新增行对话框渲染所有列', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '新增行')!);
    expect(container.querySelectorAll('.insert-grid label')).toHaveLength(2);
  });

  it('新增行填写后插入', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '新增行')!);
    const inputs = container.querySelectorAll('.insert-grid input');
    fireEvent.change(inputs[0], { target: { value: '9' } });
    fireEvent.click(btn(container, '插入')!);
    expect(useApp.getState().insertRow).toHaveBeenCalledWith('t1', { id: '9' });
  });

  it('新增行回车插入', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '新增行')!);
    const inputs = container.querySelectorAll('.insert-grid input');
    fireEvent.change(inputs[0], { target: { value: '9' } });
    fireEvent.keyDown(inputs[0], { key: 'Enter' });
    expect(useApp.getState().insertRow).toHaveBeenCalled();
  });

  it('新增行取消关闭', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(btn(container, '新增行')!);
    fireEvent.click(btn(container, '取消')!);
    expect(container.querySelector('.insert-grid')).toBeNull();
  });

  it('记录条显示行范围', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    expect(container.querySelector('.recordbar')?.textContent).toContain('记录 1 - 2');
  });

  it('total 未知时页数显示 ?', () => {
    const tab = mkDataTab();
    tab.data!.total = null;
    const { container } = render(createElement(DataView, { tab }));
    expect(container.querySelector('.recordbar')?.textContent).toContain('/ ?');
  });

  it('total 未知但当前页满时下一页可用', () => {
    const tab = mkDataTab();
    tab.data!.total = null;
    tab.data!.rows = Array.from({ length: 200 }, () => ROWS[0]);
    const { container } = render(createElement(DataView, { tab }));
    const next = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '下一页',
    ) as HTMLButtonElement;
    expect(next.disabled).toBe(false);
  });

  it('total 未知且当前页不满时下一页禁用', () => {
    const tab = mkDataTab();
    tab.data!.total = null;
    const { container } = render(createElement(DataView, { tab }));
    const next = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '下一页',
    ) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
  });

  it('第一页时首页/上一页禁用', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    const first = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '第一页',
    ) as HTMLButtonElement;
    expect(first.disabled).toBe(true);
  });

  it('下一页按钮翻页', () => {
    const tab = mkDataTab();
    tab.data!.total = 1000;
    const { container } = render(createElement(DataView, { tab }));
    const next = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '下一页',
    )!;
    fireEvent.click(next);
    expect(loadDataSpy).toHaveBeenCalledWith('t1', { offset: 200 });
  });

  it('最后一页按钮跳末页', () => {
    const tab = mkDataTab();
    tab.data!.total = 1000;
    const { container } = render(createElement(DataView, { tab }));
    const last = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '最后一页',
    )!;
    fireEvent.click(last);
    expect(loadDataSpy).toHaveBeenCalledWith('t1', { offset: 800 });
  });

  it('页输入框跳页', () => {
    const tab = mkDataTab();
    tab.data!.total = 1000;
    const { container } = render(createElement(DataView, { tab }));
    const input = container.querySelector('.page-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '3' } });
    expect(loadDataSpy).toHaveBeenCalledWith('t1', { offset: 400 });
  });

  it('页输入非法值不跳', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    const input = container.querySelector('.page-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0' } });
    expect(loadDataSpy).not.toHaveBeenCalled();
  });

  it('系统库显示只读提示', () => {
    const tab = mkDataTab({ db: 'information_schema', table: 'tables' });
    const { container } = render(createElement(DataView, { tab }));
    expect(container.querySelector('.recordbar')?.textContent).toContain('系统库');
  });

  it('无主键时显示只读提示', () => {
    const tab = mkDataTab();
    tab.data!.pk = [];
    const { container } = render(createElement(DataView, { tab }));
    expect(container.querySelector('.recordbar')?.textContent).toContain('无主键');
  });

  it('有主键时显示主键列', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    expect(container.querySelector('.recordbar')?.textContent).toContain('主键：id');
  });

  it('列头排序调用 loadData', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    fireEvent.click(container.querySelectorAll('.cell.head')[0]);
    expect(loadDataSpy).toHaveBeenCalled();
    expect(loadDataSpy.mock.calls[0][1].orderBy).toContain('ASC');
  });

  it('再次点同一列切 DESC', () => {
    const tab = mkDataTab();
    tab.data!.orderBy = '`id` ASC';
    const { container } = render(createElement(DataView, { tab }));
    fireEvent.click(container.querySelectorAll('.cell.head')[0]);
    expect(loadDataSpy.mock.calls[0][1].orderBy).toContain('DESC');
  });

  it('单元格编辑提交调用 updateCell', () => {
    const { container } = render(createElement(DataView, { tab: mkDataTab() }));
    const cell = container.querySelectorAll('.grid-row')[0].querySelectorAll('.cell')[2];
    fireEvent.doubleClick(cell);
    const input = container.querySelector('.cell.editing input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useApp.getState().updateCell).toHaveBeenCalledWith('t1', 0, 1, 'zzz');
  });

  it('系统库不可编辑', () => {
    const tab = mkDataTab({ db: 'mysql', table: 'user' });
    const { container } = render(createElement(DataView, { tab }));
    const cell = container.querySelectorAll('.grid-row')[0].querySelectorAll('.cell')[2];
    fireEvent.doubleClick(cell);
    // 不可编辑 -> 打开查看器而不是编辑器
    expect(container.querySelector('.cell-viewer')).toBeTruthy();
  });
});

describe('MenuBar', () => {
  it('渲染五个菜单', () => {
    const { container } = render(createElement(MenuBar));
    const titles = [...container.querySelectorAll('.menu-item')].map(
      (m) => m.textContent?.replace(/\(.*\)/, ''),
    );
    expect(titles).toEqual(['文件', '查看', '工具', '帮助']);
  });

  it('点击打开下拉', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    expect(container.querySelector('.menu-drop')).toBeTruthy();
  });

  it('再次点击关闭', () => {
    const { container } = render(createElement(MenuBar));
    const item = container.querySelectorAll('.menu-item')[0];
    fireEvent.mouseDown(item);
    fireEvent.mouseDown(item);
    expect(container.querySelector('.menu-drop')).toBeNull();
  });

  it('悬停切换菜单', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    fireEvent.mouseEnter(container.querySelectorAll('.menu-item')[1]);
    expect(container.querySelectorAll('.menu-item')[1].className).toContain('open');
  });

  it('未打开时悬停不切换', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseEnter(container.querySelectorAll('.menu-item')[1]);
    expect(container.querySelector('.menu-drop')).toBeNull();
  });

  it('「新建连接」打开对话框', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    const row = [...container.querySelectorAll('.menu-row')].find((r) =>
      r.textContent?.includes('新建连接'),
    )!;
    fireEvent.mouseDown(row);
    expect(useApp.getState().newConnectionOpen).toBe(true);
  });

  it('「新建查询」调用 openQueryTab', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    const row = [...container.querySelectorAll('.menu-row')].find((r) =>
      r.textContent?.includes('新建查询'),
    )!;
    fireEvent.mouseDown(row);
    expect(useApp.getState().openQueryTab).toHaveBeenCalledWith('');
  });

  it('主题菜单切换', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[1]);
    const row = [...container.querySelectorAll('.menu-row')].find((r) =>
      r.textContent?.includes('浅色'),
    )!;
    fireEvent.mouseDown(row);
    expect(useApp.getState().theme).toBe('light');
  });

  it('当前主题有勾选标记', () => {
    useApp.setState({ theme: 'light' });
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[1]);
    const row = [...container.querySelectorAll('.menu-row')].find((r) =>
      r.textContent?.includes('浅色'),
    )!;
    expect(row.textContent).toContain('✓');
  });

  it('工具菜单打开各对话框', () => {
    const cases: [string, string][] = [
      ['数据传输', 'transferOpen'],
      ['备份 / 还原', 'backupOpen'],
      ['用户与权限', 'usersOpen'],
      ['数据字典', 'dictOpen'],
      ['服务器监控', 'monitorOpen'],
      ['计划任务', 'scheduleOpen'],
      ['插件', 'pluginOpen'],
      ['查询生成器', 'qbOpen'],
      ['数据同步', 'dataSyncOpen'],
      ['结构同步', 'schemaSyncOpen'],
    ];
    for (const [label, key] of cases) {
      const { container, unmount } = render(createElement(MenuBar));
      fireEvent.mouseDown(container.querySelectorAll('.menu-item')[2]);
      const row = [...container.querySelectorAll('.menu-row')].find((r) =>
        r.textContent?.includes(label),
      )!;
      fireEvent.mouseDown(row);
      expect((useApp.getState() as unknown as Record<string, boolean>)[key]).toBe(true);
      unmount();
    }
  });

  it('帮助菜单打开快捷键面板', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[3]);
    const row = [...container.querySelectorAll('.menu-row')].find((r) =>
      r.textContent?.includes('快捷键'),
    )!;
    fireEvent.mouseDown(row);
    expect(useApp.getState().shortcutsOpen).toBe(true);
  });

  it('帮助菜单打开关于面板', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[3]);
    const row = [...container.querySelectorAll('.menu-row')].find((r) =>
      r.textContent?.includes('关于'),
    )!;
    fireEvent.mouseDown(row);
    expect(useUi.getState().aboutOpen).toBe(true);
  });

  it('Alt+字母 不再打开菜单（该功能已移除）', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.keyDown(window, { key: 'f', altKey: true });
    fireEvent.keyDown(window, { key: 'v', altKey: true });
    expect(container.querySelector('.menu-drop')).toBeNull();
    expect(container.querySelectorAll('.menu-item.open')).toHaveLength(0);
  });

  it('Esc 关闭菜单', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('.menu-drop')).toBeNull();
  });

  it('点击外部关闭菜单', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    fireEvent.mouseDown(document.body);
    expect(container.querySelector('.menu-drop')).toBeNull();
  });

  it('分隔线渲染', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    expect(container.querySelectorAll('.menu-sep').length).toBeGreaterThan(0);
  });

  it('快捷键提示显示', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    expect(container.querySelector('.menu-row .sc')?.textContent).toBe('Ctrl+N');
  });

  it('无活动标签时「关闭当前标签」不崩', () => {
    const { container } = render(createElement(MenuBar));
    fireEvent.mouseDown(container.querySelectorAll('.menu-item')[0]);
    const row = [...container.querySelectorAll('.menu-row')].find((r) =>
      r.textContent?.includes('关闭当前标签'),
    )!;
    expect(() => fireEvent.mouseDown(row)).not.toThrow();
  });
});

describe('QueryView', () => {
  it('渲染工具栏和编辑器', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    expect(container.querySelector('.toolbar')).toBeTruthy();
    expect(container.querySelector('.fake-editor')).toBeTruthy();
  });

  it('Redis 查询页显示命令模板下拉', () => {
    useApp.setState({
      sessions: {
        c1: { session_id: 's1', kind: 'redis', version: 'Redis 7', database: '0' },
      },
      session: { session_id: 's1', kind: 'redis', version: 'Redis 7', database: '0' },
    });
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    expect(container.querySelector('.tb-select')).toBeTruthy();
  });

  it('执行按钮调用 runTab（无选区时执行全文）', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '执行')!);
    // 无选区时 getSelectionOrAll 返回全文，等价于执行 tab.sql
    expect(useApp.getState().runTab).toHaveBeenCalledWith('q1', 'SELECT 1');
  });

  it('有选区时执行按钮只执行选区', () => {
    fakeSel.value = 'SELECT 2;';
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '执行')!);
    expect(useApp.getState().runTab).toHaveBeenCalledWith('q1', 'SELECT 2;');
  });

  it('选区只有空白时退回执行全文', () => {
    fakeSel.value = ' '.repeat(5);
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '执行')!);
    expect(useApp.getState().runTab).toHaveBeenCalledWith('q1', undefined);
  });

  it('执行计划也尊重选区', () => {
    fakeSel.value = 'SELECT 3;';
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '执行计划')!);
    expect(useApp.getState().openPlanTab).toHaveBeenCalledWith('SELECT 3;');
  });

  it('无会话时执行按钮禁用', () => {
    useApp.setState({ session: null });
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    expect(btn(container, '执行')!.hasAttribute('disabled')).toBe(true);
  });

  it('运行中执行按钮禁用、取消可用', () => {
    const { container } = render(
      createElement(QueryView, { tab: mkQueryTab({ running: true }) }),
    );
    expect(btn(container, '执行')!.hasAttribute('disabled')).toBe(true);
    expect(btn(container, '取消')!.hasAttribute('disabled')).toBe(false);
  });

  it('取消按钮调用 cancelTab', () => {
    const { container } = render(
      createElement(QueryView, { tab: mkQueryTab({ running: true }) }),
    );
    fireEvent.click(btn(container, '取消')!);
    expect(useApp.getState().cancelTab).toHaveBeenCalledWith('q1');
  });

  it('Ctrl+Enter 执行选中内容', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.keyDown(container.querySelector('.fake-editor')!, { key: 'Enter', ctrlKey: true });
    expect(useApp.getState().runTab).toHaveBeenCalledWith('q1', 'SELECT 1');
  });

  it('执行计划按钮打开 plan 标签', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '执行计划')!);
    expect(useApp.getState().openPlanTab).toHaveBeenCalledWith('SELECT 1');
  });

  it('空 SQL 时不打开执行计划', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab({ sql: '  ' }) }));
    fireEvent.click(btn(container, '执行计划')!);
    expect(useApp.getState().openPlanTab).not.toHaveBeenCalled();
  });

  it('格式化调用 formatSql 并写回', async () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '格式化')!);
    await waitFor(() => expect(formatSql).toHaveBeenCalledWith('SELECT 1'));
    await waitFor(() =>
      expect(useApp.getState().setTabSql).toHaveBeenCalledWith('q1', 'SELECT\n  1'),
    );
  });

  it('格式化结果相同时给提示', async () => {
    formatSql.mockResolvedValue('SELECT 1');
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '格式化')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('已经是格式化');
  });

  it('格式化失败给错误 toast', async () => {
    formatSql.mockRejectedValue(new Error('解析失败'));
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.click(btn(container, '格式化')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('空 SQL 不格式化', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab({ sql: '  ' }) }));
    fireEvent.click(btn(container, '格式化')!);
    expect(formatSql).not.toHaveBeenCalled();
  });

  it('无结果集时导出/图表禁用', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    expect(btn(container, '导出')!.hasAttribute('disabled')).toBe(true);
    expect(btn(container, '图表')!.hasAttribute('disabled')).toBe(true);
  });

  it('有结果集时导出可用', () => {
    const tab = mkQueryTab({
      resultSets: [{ stmtIndex: 0, sql: 'SELECT 1', columns: COLS, rows: ROWS, done: true }],
    });
    const { container } = render(createElement(QueryView, { tab }));
    expect(btn(container, '导出')!.hasAttribute('disabled')).toBe(false);
  });

  it('导出按钮打开导出对话框', () => {
    const tab = mkQueryTab({
      resultSets: [{ stmtIndex: 0, sql: 'SELECT 1', columns: COLS, rows: ROWS, done: true }],
    });
    const { container } = render(createElement(QueryView, { tab }));
    fireEvent.click(btn(container, '导出')!);
    expect(container.textContent).toContain('导出结果');
  });

  it('图表按钮打开 ChartView', () => {
    const tab = mkQueryTab({
      resultSets: [{ stmtIndex: 0, sql: 'SELECT 1', columns: COLS, rows: ROWS, done: true }],
    });
    const { container } = render(createElement(QueryView, { tab }));
    fireEvent.click(btn(container, '图表')!);
    expect(container.querySelector('.chart-wrap')).toBeTruthy();
  });

  it('多结果集显示结果页签', () => {
    const tab = mkQueryTab({
      resultSets: [
        { stmtIndex: 0, sql: 'SELECT 1', columns: COLS, rows: ROWS, done: true },
        { stmtIndex: 1, sql: 'SELECT 2', columns: COLS, rows: ROWS, done: true },
      ],
    });
    const { container } = render(createElement(QueryView, { tab }));
    expect(container.querySelectorAll('.set-tab')).toHaveLength(2);
  });

  it('单结果集不显示页签', () => {
    const tab = mkQueryTab({
      resultSets: [{ stmtIndex: 0, sql: 'SELECT 1', columns: COLS, rows: ROWS, done: true }],
    });
    const { container } = render(createElement(QueryView, { tab }));
    expect(container.querySelector('.set-tabs')).toBeNull();
  });

  it('点结果页签切换', () => {
    const tab = mkQueryTab({
      resultSets: [
        { stmtIndex: 0, sql: 'SELECT 1', columns: COLS, rows: ROWS, done: true },
        { stmtIndex: 1, sql: 'SELECT 2', columns: COLS, rows: ROWS, done: true },
      ],
    });
    const { container } = render(createElement(QueryView, { tab }));
    fireEvent.click(container.querySelectorAll('.set-tab')[1]);
    expect(useApp.getState().setActiveSet).toHaveBeenCalledWith('q1', 1);
  });

  it('运行中显示 loading-bar', () => {
    const { container } = render(
      createElement(QueryView, { tab: mkQueryTab({ running: true }) }),
    );
    expect(container.querySelector('.loading-bar')).toBeTruthy();
  });

  it('错误条点击清除', () => {
    const { container } = render(
      createElement(QueryView, { tab: mkQueryTab({ error: '语法错误' }) }),
    );
    fireEvent.click(container.querySelector('.error-bar')!);
    expect(useApp.getState().patchTab).toHaveBeenCalledWith('q1', { error: null });
  });

  it('编辑器输入写回 tab.sql', () => {
    const { container } = render(createElement(QueryView, { tab: mkQueryTab() }));
    fireEvent.change(container.querySelector('.fake-editor')!, { target: { value: 'SELECT 2' } });
    expect(useApp.getState().setTabSql).toHaveBeenCalledWith('q1', 'SELECT 2');
  });

  it('挂载时加载 schema 补全', () => {
    render(createElement(QueryView, { tab: mkQueryTab({ db: 'shop' }) }));
    expect(useApp.getState().loadSchema).toHaveBeenCalledWith('shop');
  });

  it('无库时不加载 schema', () => {
    useApp.setState({
      session: { session_id: 's1', kind: 'mysql', version: '8', database: '' },
      databases: [],
    });
    render(createElement(QueryView, { tab: mkQueryTab() }));
    expect(useApp.getState().loadSchema).not.toHaveBeenCalled();
  });

  it('标签没带库时回退到对象树第一个库（否则补全没数据）', () => {
    useApp.setState({
      session: { session_id: 's1', kind: 'mysql', version: '8', database: '' },
      databases: ['shop', 'other'],
    });
    render(createElement(QueryView, { tab: mkQueryTab() }));
    expect(useApp.getState().loadSchema).toHaveBeenCalledWith('shop');
  });
});
