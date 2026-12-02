import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';
import { DEFAULT_SETTINGS } from '../lib/settings';

/**
 * Sidebar 深度测试：连接分组 / 对象树右键菜单 / 键盘导航 / 删除清空。
 */

const {
  connectionDelete,
  tableDrop,
  tableTruncate,
  objectDrop,
  metaTables,
  metaColumns,
} = vi.hoisted(() => ({
  connectionDelete: vi.fn(),
  tableDrop: vi.fn(),
  tableTruncate: vi.fn(),
  objectDrop: vi.fn(),
  metaTables: vi.fn(),
  metaColumns: vi.fn(),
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
    connectionDelete,
    tableDrop,
    tableTruncate,
    objectDrop,
    metaTables,
    metaColumns,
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

import { Sidebar } from './Sidebar';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';

const mkConn = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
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
  ...over,
});

const TABLES = [
  { name: 'orders', kind: 'table', rows: 10, comment: null },
  { name: 'users', kind: 'table', rows: 5, comment: null },
  { name: 'v_orders', kind: 'view', rows: 0, comment: null },
  { name: 'fn_calc', kind: 'function', rows: null, comment: null },
  { name: 'sp_sync', kind: 'procedure', rows: null, comment: null },
  { name: 'trg_audit', kind: 'trigger', rows: null, comment: null },
  { name: 'ev_clean', kind: 'event', rows: null, comment: null },
  { name: 'seq_x', kind: 'sequence', rows: null, comment: null },
  { name: 'idx_y', kind: 'index', rows: null, comment: null },
];

const COLS = [
  { name: 'id', type_name: 'int', nullable: false, key: 'PRI', default: null, extra: '', comment: null },
  { name: 'name', type_name: 'varchar(50)', nullable: true, key: '', default: null, extra: '', comment: null },
];

function seed(over: Record<string, unknown> = {}) {
  useApp.setState({
    // 这些用例验证树本身，默认筛选放开成「全部」
    settings: { ...DEFAULT_SETTINGS, objectFilter: [] },
    connections: [mkConn()],
    sessions: { c1: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    session: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    databases: ['shop'],
    tablesByDb: { shop: TABLES },
    columnsByTable: { 'shop.orders': COLS },
    expandedDbs: ['shop'],
    expandedTables: [],
    tabs: [],
    activeTabId: null,
    newConnectionOpen: false,
    historyOpen: false,
    ...over,
  } as never);
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
}

/** 按 .label 精确匹配，避免 'orders' 命中 'v_orders' */
const row = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('.tree-row')].find(
    (r) => r.querySelector('.label')?.textContent === label,
  ) as HTMLElement | undefined;

const ctxItem = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('.ctx-menu > div')].find((d) => d.textContent?.trim() === label) as
    | HTMLElement
    | undefined;

beforeEach(() => {
  writeText.mockClear();
  connectionDelete.mockReset().mockResolvedValue(undefined);
  tableDrop.mockReset().mockResolvedValue(undefined);
  tableTruncate.mockReset().mockResolvedValue(undefined);
  objectDrop.mockReset().mockResolvedValue(undefined);
  metaTables.mockReset().mockResolvedValue(TABLES);
  metaColumns.mockReset().mockResolvedValue(COLS);
  seed();
});

afterEach(cleanup);

describe('连接列表', () => {
  it('无连接时显示提示', () => {
    seed({ connections: [] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.textContent).toContain('还没有连接');
  });

  it('显示连接名和主机端口', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.textContent).toContain('本地 MySQL');
    expect(container.textContent).toContain('127.0.0.1:3306');
  });

  it('SQLite 显示 file 而不是主机', () => {
    seed({ connections: [mkConn({ kind: 'sqlite', file: '/tmp/a.db' })] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.querySelector('.conn-sub')?.textContent).toBe('file');
  });

  it('活动连接有 active 样式和亮灯', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.querySelector('.conn-item')!.className).toContain('active');
    expect(container.querySelector('.dot')!.className).toContain('on');
  });

  it('连接颜色应用到圆点', () => {
    seed({ connections: [mkConn({ color: '#e06c75' })] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect((container.querySelector('.dot') as HTMLElement).style.background).toBe(
      'rgb(224, 108, 117)',
    );
  });

  it('四种数据库类型徽标', () => {
    const kinds: [string, string][] = [
      ['mysql', 'My'],
      ['mariadb', 'Ma'],
      ['postgres', 'Pg'],
      ['sqlite', 'SL'],
    ];
    for (const [kind, text] of kinds) {
      seed({ connections: [mkConn({ kind })] });
      const { container, unmount } = render(createElement(Sidebar, { width: 260 }));
      expect(container.querySelector('.db-badge')?.textContent).toBe(text);
      unmount();
    }
  });

  it('分组可折叠', () => {
    seed({ connections: [mkConn({ group_name: '生产' })] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.querySelector('.conn-group')).toBeTruthy();
    expect(container.querySelector('.conn-item')).toBeTruthy();
    fireEvent.click(container.querySelector('.conn-group')!);
    expect(container.querySelector('.conn-item')).toBeNull();
  });

  it('分组再次点击展开', () => {
    seed({ connections: [mkConn({ group_name: '生产' })] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    const g = container.querySelector('.conn-group')!;
    fireEvent.click(g);
    fireEvent.click(g);
    expect(container.querySelector('.conn-item')).toBeTruthy();
  });

  it('无分组的连接排在分组之后', () => {
    seed({
      connections: [mkConn({ id: 'a', name: 'A', group_name: '生产' }), mkConn({ id: 'b', name: 'B' })],
    });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    const names = [...container.querySelectorAll('.conn-name')].map((n) => n.textContent);
    expect(names).toEqual(['A', 'B']);
  });

  it('编辑连接按钮打开对话框', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="编辑连接"]')!);
    expect(container.textContent).toContain('编辑连接');
  });

  it('删除连接需确认', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="删除连接"]')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.title).toBe('删除连接');
  });

  it('确认后删除连接', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="删除连接"]')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(connectionDelete).toHaveBeenCalledWith('c1'));
  });

  it('取消不删除', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="删除连接"]')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(false));
    expect(connectionDelete).not.toHaveBeenCalled();
  });

  it('新建连接按钮打开对话框', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="新建连接"]')!);
    expect(useApp.getState().newConnectionOpen).toBe(true);
  });

  it('查询历史按钮打开面板', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="查询历史"]')!);
    expect(useApp.getState().historyOpen).toBe(true);
  });
});

describe('对象树', () => {
  it('未连接时不显示对象树', () => {
    seed({ session: null });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.querySelector('.tree')).toBeNull();
  });

  it('显示库节点和版本', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.querySelector('.ver')?.textContent).toBe('8.0.45');
    expect(row(container, 'shop')).toBeTruthy();
  });

  it('八种对象分组都显示', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    const labels = [...container.querySelectorAll('.tree-row.group .label')].map(
      (l) => l.textContent,
    );
    expect(labels).toEqual([
      '表',
      '视图',
      '函数',
      '存储过程',
      '触发器',
      '事件',
      '序列',
      '索引',
    ]);
  });

  it('分组显示对象数量', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    const tableGroup = row(container, '表');
    expect(tableGroup?.querySelector('.tree-count')?.textContent).toBe('2');
  });

  it('点击分组折叠', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(row(container, '表')!);
    expect(row(container, 'orders')).toBeFalsy();
  });

  it('点击分组再次展开', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    const g = row(container, '表')!;
    fireEvent.click(g);
    fireEvent.click(g);
    expect(row(container, 'orders')).toBeTruthy();
  });

  it('过滤数据库名', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.change(container.querySelector('.tree-filter input')!, {
      target: { value: 'shop' },
    });
    expect(row(container, 'shop')).toBeTruthy();
  });

  it('过滤表名', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.change(container.querySelector('.tree-filter input')!, {
      target: { value: 'orders' },
    });
    expect(row(container, 'orders')).toBeTruthy();
    expect(row(container, 'users')).toBeFalsy();
  });

  it('过滤无结果显示提示', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.change(container.querySelector('.tree-filter input')!, {
      target: { value: 'zzzz' },
    });
    expect(container.textContent).toContain('没有匹配的对象');
  });

  it('双击表打开数据标签', () => {
    const openDataTab = vi.fn();
    seed({ openDataTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.doubleClick(row(container, 'orders')!);
    expect(openDataTab).toHaveBeenCalledWith('shop', 'orders');
  });

  it('双击视图打开数据（视图和表一样可查询）', () => {
    const openDataTab = vi.fn();
    seed({ openDataTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.doubleClick(row(container, 'v_orders')!);
    expect(openDataTab).toHaveBeenCalledWith('shop', 'v_orders');
  });

  it('双击函数打开定义', () => {
    const openObjectDdlTab = vi.fn();
    seed({ openObjectDdlTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.doubleClick(row(container, 'fn_calc')!);
    expect(openObjectDdlTab).toHaveBeenCalledWith('shop', 'fn_calc', 'function');
  });

  it('单击表展开列（延后到双击判定窗口之后）', async () => {
    const toggleTable = vi.fn();
    seed({ toggleTable });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(row(container, 'orders')!);
    // 单击的展开动作延后 250ms，避免和双击冲突
    await waitFor(() => expect(toggleTable).toHaveBeenCalledWith('shop', 'orders'));
  });

  it('双击表只打开数据标签，不展开/折叠（否则滚动条会被顶到底部）', async () => {
    const toggleTable = vi.fn();
    const openDataTab = vi.fn();
    seed({ toggleTable, openDataTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    const el = row(container, 'orders')!;

    // 浏览器在 dblclick 之前会先发两次 click（detail 1、2）
    fireEvent.click(el, { detail: 1 });
    fireEvent.click(el, { detail: 2 });
    fireEvent.doubleClick(el);

    expect(openDataTab).toHaveBeenCalledWith('shop', 'orders');
    // 等过双击判定窗口，确认单击的展开被取消了
    await new Promise((r) => setTimeout(r, 350));
    expect(toggleTable).not.toHaveBeenCalled();
  });

  it('双击已展开的表也不会折叠', async () => {
    const toggleTable = vi.fn();
    seed({ toggleTable, expandedTables: ['shop.orders'] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    const el = row(container, 'orders')!;
    fireEvent.click(el, { detail: 1 });
    fireEvent.click(el, { detail: 2 });
    fireEvent.doubleClick(el);
    await new Promise((r) => setTimeout(r, 350));
    expect(toggleTable).not.toHaveBeenCalled();
  });

  it('展开表后显示列和类型', () => {
    seed({ expandedTables: ['shop.orders'] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(row(container, 'id')).toBeTruthy();
    expect(container.textContent).toContain('varchar(50)');
  });

  it('主键列有 pk 图标', () => {
    seed({ expandedTables: ['shop.orders'] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(container.querySelector('.ico-pk')).toBeTruthy();
  });

  it('双击列复制列名', async () => {
    seed({ expandedTables: ['shop.orders'] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.doubleClick(row(container, 'id')!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('id'));
  });

  it('库节点右键弹出菜单，点「查看 ER 图」打开 ER 图', () => {
    const openErTab = vi.fn();
    seed({ openErTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'shop')!);
    const item = Array.from(container.querySelectorAll('.ctx-menu div')).find(
      (d) => d.textContent === '查看 ER 图',
    );
    expect(item).toBeTruthy();
    fireEvent.click(item!);
    expect(openErTab).toHaveBeenCalledWith('shop');
  });

  it('库节点「+」新建表', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('.row-add')!);
    expect(container.textContent).toContain('新建表');
  });

  it('全部展开按钮', async () => {
    seed({ expandedDbs: [] });
    const expandDb = vi.fn();
    seed({ expandedDbs: [], expandDb });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="全部展开"]')!);
    expect(expandDb).toHaveBeenCalledWith('shop');
  });

  it('全部折叠按钮', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.click(container.querySelector('[title="全部折叠"]')!);
    expect(useApp.getState().expandedDbs).toEqual([]);
  });
});

describe('对象树键盘导航', () => {
  const tree = (c: HTMLElement) => c.querySelector('.tree') as HTMLElement;

  it('ArrowDown 下移焦点', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.keyDown(tree(container), { key: 'ArrowDown' });
    expect(container.querySelector('.tree-row.focused')).toBeTruthy();
  });

  it('ArrowUp 在顶部不越界', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.keyDown(tree(container), { key: 'ArrowUp' });
    expect(container.querySelectorAll('.tree-row.focused')).toHaveLength(1);
  });

  it('End 跳到末行', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.keyDown(tree(container), { key: 'End' });
    const focused = container.querySelector('.tree-row.focused') as HTMLElement;
    const all = container.querySelectorAll('.tree-row');
    expect(focused.getAttribute('data-tn')).toBe(String(all.length - 1));
  });

  it('Home 跳到首行', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.keyDown(tree(container), { key: 'End' });
    fireEvent.keyDown(tree(container), { key: 'Home' });
    expect(container.querySelector('.tree-row.focused')?.getAttribute('data-tn')).toBe('0');
  });

  it('ArrowRight 展开分组', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    // 先折叠表分组
    fireEvent.click(row(container, '表')!);
    fireEvent.keyDown(tree(container), { key: 'Home' });
    fireEvent.keyDown(tree(container), { key: 'ArrowDown' });
    fireEvent.keyDown(tree(container), { key: 'ArrowRight' });
    expect(row(container, 'orders')).toBeTruthy();
  });

  it('ArrowLeft 折叠分组', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.keyDown(tree(container), { key: 'Home' });
    fireEvent.keyDown(tree(container), { key: 'ArrowDown' });
    fireEvent.keyDown(tree(container), { key: 'ArrowLeft' });
    expect(row(container, 'orders')).toBeFalsy();
  });

  it('Enter 在表节点打开数据', () => {
    const openDataTab = vi.fn();
    seed({ openDataTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.keyDown(tree(container), { key: 'Home' });
    // 库 -> 表分组 -> orders
    fireEvent.keyDown(tree(container), { key: 'ArrowDown' });
    fireEvent.keyDown(tree(container), { key: 'ArrowDown' });
    fireEvent.keyDown(tree(container), { key: 'Enter' });
    expect(openDataTab).toHaveBeenCalled();
  });

  it('Enter 在列节点复制列名', async () => {
    seed({ expandedTables: ['shop.orders'] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    // 走到列节点
    const nodes = container.querySelectorAll('.tree-row');
    const colIdx = [...nodes].findIndex((n) => n.textContent?.includes('id'));
    fireEvent.keyDown(tree(container), { key: 'Home' });
    for (let i = 0; i < colIdx; i += 1) {
      fireEvent.keyDown(tree(container), { key: 'ArrowDown' });
    }
    fireEvent.keyDown(tree(container), { key: 'Enter' });
    await waitFor(() => expect(writeText).toHaveBeenCalled());
  });

  it('空树时按键不崩', () => {
    seed({ databases: [] });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    expect(() => fireEvent.keyDown(tree(container), { key: 'ArrowDown' })).not.toThrow();
  });
});

describe('对象树右键菜单', () => {
  it('表节点右键打开菜单', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    expect(container.querySelector('.ctx-menu')).toBeTruthy();
  });

  it('表菜单包含全部操作', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    const labels = [...container.querySelectorAll('.ctx-menu > div')]
      .map((d) => d.textContent?.trim())
      .filter(Boolean);
    expect(labels).toEqual([
      '打开数据',
      '设计表',
      '查看 DDL',
      '生成 SELECT',
      '加入收藏夹',
      '复制表名',
      '导入数据…',
      '数据传输到…',
      '数据生成器…',
      '数据分析…',
      '截断表',
      '删除表',
    ]);
  });

  it('打开数据', () => {
    const openDataTab = vi.fn();
    seed({ openDataTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '打开数据')!);
    expect(openDataTab).toHaveBeenCalledWith('shop', 'orders');
  });

  it('设计表打开设计器', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '设计表')!);
    expect(container.textContent).toContain('设计表');
  });

  it('查看 DDL', () => {
    const openDdlTab = vi.fn();
    seed({ openDdlTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '查看 DDL')!);
    expect(openDdlTab).toHaveBeenCalledWith('shop', 'orders');
  });

  it('生成 SELECT', () => {
    const openQueryTab = vi.fn();
    seed({ openQueryTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '生成 SELECT')!);
    expect(openQueryTab).toHaveBeenCalledWith(
      'SELECT * FROM shop.orders LIMIT 100;',
      '查询 · orders',
    );
  });

  it('复制表名', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '复制表名')!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('orders'));
  });

  it('导入数据', () => {
    const setImportOpen = vi.fn();
    seed({ setImportOpen });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '导入数据…')!);
    expect(setImportOpen).toHaveBeenCalledWith(true, { db: 'shop', table: 'orders' });
  });

  it('数据传输', () => {
    const setTransferOpen = vi.fn();
    seed({ setTransferOpen });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '数据传输到…')!);
    expect(setTransferOpen).toHaveBeenCalledWith(true, { db: 'shop', table: 'orders' });
  });

  it('截断表需确认，且提示会重置自增', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '截断表')!);
    await waitFor(() => expect(useUi.getState().confirmReq?.title).toBe('截断表'));
    expect(useUi.getState().confirmReq?.message).toContain('自增计数器会重置');
    expect(useUi.getState().confirmReq?.danger).toBe(true);
  });

  it('确认后截断表并给成功 toast', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '截断表')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(tableTruncate).toHaveBeenCalledWith('c1', 'shop', 'orders'));
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('已截断'));
  });

  it('截断失败给错误 toast', async () => {
    tableTruncate.mockRejectedValue(new Error('外键约束'));
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '截断表')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('取消截断不调用后端', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '截断表')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(false));
    expect(tableTruncate).not.toHaveBeenCalled();
  });

  it('删除表需确认', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '删除表')!);
    await waitFor(() => expect(useUi.getState().confirmReq?.title).toBe('删除表'));
  });

  it('确认后删除表', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '删除表')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(tableDrop).toHaveBeenCalledWith('c1', 'shop', 'orders'));
  });

  it('删除表失败给错误 toast', async () => {
    tableDrop.mockRejectedValue(new Error('外键约束'));
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(ctxItem(container, '删除表')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('外键约束'));
  });

  it('非表对象菜单只有三项', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'fn_calc')!);
    const labels = [...container.querySelectorAll('.ctx-menu > div')]
      .map((d) => d.textContent?.trim())
      .filter(Boolean);
    expect(labels).toEqual(['查看定义', '复制名称', '删除']);
  });

  it('查看定义', () => {
    const openObjectDdlTab = vi.fn();
    seed({ openObjectDdlTab });
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'fn_calc')!);
    fireEvent.click(ctxItem(container, '查看定义')!);
    expect(openObjectDdlTab).toHaveBeenCalledWith('shop', 'fn_calc', 'function');
  });

  it('复制名称', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'fn_calc')!);
    fireEvent.click(ctxItem(container, '复制名称')!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('fn_calc'));
  });

  it('视图走表菜单（可打开数据 / 查看 DDL）', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'v_orders')!);
    expect(ctxItem(container, '打开数据')).toBeTruthy();
    expect(ctxItem(container, '查看 DDL')).toBeTruthy();
  });

  it('删除函数标题正确', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'fn_calc')!);
    fireEvent.click(ctxItem(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq?.title).toBe('删除函数'));
  });

  it('删除存储过程标题正确', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'sp_sync')!);
    fireEvent.click(ctxItem(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq?.title).toBe('删除存储过程'));
  });

  it('删除触发器标题正确', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'trg_audit')!);
    fireEvent.click(ctxItem(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq?.title).toBe('删除触发器'));
  });

  it('删除事件标题正确', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'ev_clean')!);
    fireEvent.click(ctxItem(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq?.title).toBe('删除事件'));
  });

  it('删除序列标题正确', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'seq_x')!);
    fireEvent.click(ctxItem(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq?.title).toBe('删除序列'));
  });

  it('确认后删除对象', async () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'fn_calc')!);
    fireEvent.click(ctxItem(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() =>
      expect(objectDrop).toHaveBeenCalledWith('c1', 'shop', 'fn_calc', 'function'),
    );
  });

  it('遮罩点击关闭菜单', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.click(container.querySelector('.menu-mask')!);
    expect(container.querySelector('.ctx-menu')).toBeNull();
  });

  it('菜单上右键关闭', () => {
    const { container } = render(createElement(Sidebar, { width: 260 }));
    fireEvent.contextMenu(row(container, 'orders')!);
    fireEvent.contextMenu(container.querySelector('.menu-mask')!);
    expect(container.querySelector('.ctx-menu')).toBeNull();
  });
});
