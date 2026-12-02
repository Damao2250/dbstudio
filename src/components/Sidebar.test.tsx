import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';
import { DEFAULT_SETTINGS } from '../lib/settings';

/**
 * Sidebar：连接列表 + 对象树。
 *
 * 覆盖：连接分组折叠、双击连接、右键菜单、树展开/折叠、键盘导航、
 * 过滤、列节点双击复制、分组标题。
 */

const metaTables = vi.fn();
const metaColumns = vi.fn();
const sessionOpen = vi.fn();
const sessionClose = vi.fn();
const metaDatabases = vi.fn();

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    api: new Proxy(
      {},
      {
        get: (_t, k) => {
          const map: Record<string, unknown> = {
            metaTables,
            metaColumns,
            sessionOpen,
            sessionClose,
            metaDatabases,
          };
          return map[k as string] ?? (() => Promise.resolve(null));
        },
      },
    ),
  };
});

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

import { Sidebar } from './Sidebar';
import { useApp } from '../store/app';

const CONN = (over: Record<string, unknown> = {}) => ({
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

const SESSION = {
  session_id: 'c1',
  kind: 'mysql' as const,
  version: '8.0.45',
  database: 'shop',
};

function seed(over: Record<string, unknown> = {}) {
  useApp.setState({
    // 这些用例验证树本身，默认筛选放开成「全部」
    settings: { ...DEFAULT_SETTINGS, objectFilter: [] },
    connections: [CONN()],
    sessions: { c1: SESSION },
    activeConnId: 'c1',
    session: SESSION,
    databases: ['shop', 'other'],
    tablesByDb: {
      shop: [
        { name: 'orders', kind: 'table', rows: 10, comment: null },
        { name: 'users', kind: 'table', rows: 0, comment: null },
        { name: 'v_orders', kind: 'view', rows: null, comment: null },
        { name: 'fn_x', kind: 'function', rows: null, comment: null },
      ],
    },
    columnsByTable: {
      'shop.orders': [
        { name: 'id', type_name: 'int', key: 'PRI', nullable: false, default: null, extra: '', comment: null },
        { name: 'amount', type_name: 'decimal', key: '', nullable: true, default: null, extra: '', comment: null },
      ],
    },
    expandedDbs: ['shop'],
    expandedTables: [],
    error: null,
    ...over,
  });
}

const rows = () => [...document.querySelectorAll('.tree-row')] as HTMLElement[];
const findRow = (text: string) =>
  rows().find((r) => r.textContent?.includes(text)) as HTMLElement | undefined;
/** 按 label 精确匹配（避免 orders 命中 v_orders） */
const findLabel = (text: string) =>
  rows().find((r) => r.querySelector('.label')?.textContent === text) as
    | HTMLElement
    | undefined;

beforeEach(() => {
  metaTables.mockReset().mockResolvedValue([]);
  metaColumns.mockReset().mockResolvedValue([]);
  sessionOpen.mockReset().mockResolvedValue(SESSION);
  sessionClose.mockReset().mockResolvedValue(undefined);
  metaDatabases.mockReset().mockResolvedValue(['shop', 'other']);
  seed();
});

afterEach(cleanup);

describe('连接列表', () => {
  it('渲染连接名和主机', () => {
    const { container } = render(createElement(Sidebar, { width: 252 }));
    expect(container.textContent).toContain('本地 MySQL');
    expect(container.textContent).toContain('127.0.0.1:3306');
  });

  it('SQLite 连接副标题显示 file（不是主机端口）', () => {
    seed({
      connections: [CONN({ id: 'c2', kind: 'sqlite', name: '演示 SQLite', file: '/tmp/a.db' })],
      session: null,
    });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    expect(container.querySelector('.conn-sub')?.textContent).toBe('file');
  });

  it('当前会话的连接高亮', () => {
    const { container } = render(createElement(Sidebar, { width: 252 }));
    const item = container.querySelector('.conn-item') as HTMLElement;
    expect(item.className).toContain('active');
  });

  it('单击未连接的连接只选中，不发起连接', async () => {
    seed({ sessions: {}, activeConnId: null, session: null });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    fireEvent.click(container.querySelector('.conn-main')!);
    expect(sessionOpen).not.toHaveBeenCalled();
    expect(container.querySelector('.conn-item')!.className).toContain('selected');
  });

  it('选中后按 Enter 才连接', async () => {
    seed({ sessions: {}, activeConnId: null, session: null });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    const main = container.querySelector('.conn-main')!;
    fireEvent.click(main);
    fireEvent.keyDown(main, { key: 'Enter' });
    await waitFor(() => expect(sessionOpen).toHaveBeenCalledWith('c1'));
  });

  it('单击已连接的连接只切换，不重连', async () => {
    seed({
      connections: [CONN({ id: 'c1' }), CONN({ id: 'c2', name: 'B' })],
      sessions: { c1: SESSION, c2: { ...SESSION, session_id: 'c2' } },
      activeConnId: 'c2',
      session: { ...SESSION, session_id: 'c2' },
    });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    fireEvent.click(container.querySelectorAll('.conn-main')[0]);
    expect(sessionOpen).not.toHaveBeenCalled();
    expect(useApp.getState().activeConnId).toBe('c1');
  });

  it('单击已连接的连接只切换，不断开', async () => {
    const { container } = render(createElement(Sidebar, { width: 252 }));
    fireEvent.click(container.querySelector('.conn-main')!);
    expect(sessionClose).not.toHaveBeenCalled();
  });

  it('双击已连接的连接刷新对象树', async () => {
    const { container } = render(createElement(Sidebar, { width: 252 }));
    fireEvent.doubleClick(container.querySelector('.conn-main')!);
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    expect(sessionClose).not.toHaveBeenCalled();
  });

  it('双击未连接的连接建立会话', async () => {
    seed({ sessions: {}, activeConnId: null, session: null });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    fireEvent.doubleClick(container.querySelector('.conn-main')!);
    await waitFor(() => expect(sessionOpen).toHaveBeenCalledWith('c1'));
  });

  it('右键菜单可断开连接', async () => {
    const { container } = render(createElement(Sidebar, { width: 252 }));
    fireEvent.contextMenu(container.querySelector('.conn-main')!);
    const item = [...container.querySelectorAll('.ctx-menu > div')].find(
      (d) => d.textContent?.trim() === '断开连接',
    )!;
    fireEvent.click(item);
    await waitFor(() => expect(sessionClose).toHaveBeenCalledWith('c1'));
  });

  it('未连接时右键菜单显示「连接」', () => {
    seed({ sessions: {}, activeConnId: null, session: null });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    fireEvent.contextMenu(container.querySelector('.conn-main')!);
    const labels = [...container.querySelectorAll('.ctx-menu > div')].map((d) =>
      d.textContent?.trim(),
    );
    expect(labels).toContain('连接');
    expect(labels).not.toContain('断开连接');
  });

  it('按 group_name 分组显示', () => {
    seed({
      connections: [
        CONN({ id: 'c1', name: 'A', group_name: '生产' }),
        CONN({ id: 'c2', name: 'B', group_name: '生产' }),
        CONN({ id: 'c3', name: 'C', group_name: null }),
      ],
      session: null,
    });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    expect(container.textContent).toContain('生产');
    expect(container.querySelectorAll('.conn-group').length).toBe(1);
  });

  it('点分组标题折叠/展开', () => {
    seed({
      connections: [CONN({ id: 'c1', name: 'A', group_name: '生产' })],
      session: null,
    });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    const head = container.querySelector('.conn-group') as HTMLElement;
    expect(container.textContent).toContain('A');
    fireEvent.click(head);
    expect(container.textContent).not.toContain('A');
    fireEvent.click(head);
    expect(container.textContent).toContain('A');
  });
});

describe('对象树', () => {
  it('默认只显示表（选项里的默认筛选）', () => {
    seed({ settings: { ...DEFAULT_SETTINGS, objectFilter: ['table'] } });
    render(createElement(Sidebar, { width: 252 }));
    expect(findRow('表')).toBeTruthy();
    expect(findRow('视图')).toBeUndefined();
    expect(findRow('函数')).toBeUndefined();
    expect(findLabel('orders')).toBeTruthy();
    expect(findLabel('v_orders')).toBeUndefined();
  });

  it('选项里改成全部后立即显示所有分组', async () => {
    seed({ settings: { ...DEFAULT_SETTINGS, objectFilter: ['table'] } });
    render(createElement(Sidebar, { width: 252 }));
    expect(findRow('视图')).toBeUndefined();
    act(() => useApp.getState().setSettings({ objectFilter: [] }));
    await waitFor(() => expect(findRow('视图')).toBeTruthy());
    expect(findRow('函数')).toBeTruthy();
  });

  it('展开的库显示分组', () => {
    render(createElement(Sidebar, { width: 252 }));
    expect(findRow('表')).toBeTruthy();
    expect(findRow('视图')).toBeTruthy();
    expect(findRow('函数')).toBeTruthy();
  });

  it('分组显示数量', () => {
    render(createElement(Sidebar, { width: 252 }));
    const tableGroup = findRow('表')!;
    expect(tableGroup.textContent).toContain('2');
  });

  it('表节点显示行数', () => {
    render(createElement(Sidebar, { width: 252 }));
    expect(findLabel('orders')!.textContent).toContain('10');
  });

  it('点库节点折叠', async () => {
    render(createElement(Sidebar, { width: 252 }));
    fireEvent.click(findLabel('shop')!);
    await waitFor(() => expect(useApp.getState().expandedDbs).not.toContain('shop'));
  });

  it('点分组标题折叠该分组', () => {
    render(createElement(Sidebar, { width: 252 }));
    expect(findLabel('orders')).toBeTruthy();
    fireEvent.click(findLabel('表')!);
    expect(findLabel('orders')).toBeUndefined();
    // 视图分组不受影响
    expect(findLabel('v_orders')).toBeTruthy();
  });

  it('展开表后显示列', async () => {
    metaTables.mockResolvedValue([
      { name: 'orders', kind: 'table', rows: 10, comment: null },
    ]);
    render(createElement(Sidebar, { width: 252 }));
    fireEvent.click(findLabel('orders')!);
    await waitFor(() => expect(useApp.getState().expandedTables).toContain('shop.orders'));
  });

  it('主键列有 key 图标', () => {
    seed({ expandedTables: ['shop.orders'] });
    render(createElement(Sidebar, { width: 252 }));
    expect(findLabel('id')!.querySelector('.ico-pk')).toBeTruthy();
    expect(findLabel('amount')!.querySelector('.ico-column')).toBeTruthy();
  });

  it('列节点显示类型', () => {
    seed({ expandedTables: ['shop.orders'] });
    render(createElement(Sidebar, { width: 252 }));
    expect(findLabel('id')!.textContent).toContain('int');
  });
});

describe('过滤', () => {
  it('按表名过滤', () => {
    render(createElement(Sidebar, { width: 252 }));
    const input = document.querySelector('.tree-filter input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'order' } });
    expect(findLabel('orders')).toBeTruthy();
    expect(findLabel('users')).toBeUndefined();
  });

  it('按库名过滤保留整库', () => {
    render(createElement(Sidebar, { width: 252 }));
    const input = document.querySelector('.tree-filter input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'sho' } });
    expect(findLabel('orders')).toBeTruthy();
    expect(findLabel('users')).toBeTruthy();
  });

  it('无匹配时提示', () => {
    render(createElement(Sidebar, { width: 252 }));
    const input = document.querySelector('.tree-filter input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(document.querySelector('.hint')?.textContent).toContain('没有匹配');
  });

  it('清空过滤恢复全部', () => {
    render(createElement(Sidebar, { width: 252 }));
    const input = document.querySelector('.tree-filter input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.change(input, { target: { value: '' } });
    expect(findLabel('orders')).toBeTruthy();
  });
});

describe('键盘导航', () => {
  it('ArrowDown 移动焦点', () => {
    render(createElement(Sidebar, { width: 252 }));
    const tree = document.querySelector('.tree') as HTMLElement;
    fireEvent.keyDown(tree, { key: 'ArrowDown' });
    expect(document.querySelector('.tree-row.focused')).toBeTruthy();
  });

  it('ArrowRight 展开折叠的库', async () => {
    seed({ expandedDbs: [] });
    render(createElement(Sidebar, { width: 252 }));
    const tree = document.querySelector('.tree') as HTMLElement;
    fireEvent.keyDown(tree, { key: 'ArrowRight' });
    await waitFor(() => expect(useApp.getState().expandedDbs).toContain('shop'));
  });

  it('ArrowLeft 折叠已展开的库', async () => {
    render(createElement(Sidebar, { width: 252 }));
    const tree = document.querySelector('.tree') as HTMLElement;
    fireEvent.keyDown(tree, { key: 'ArrowLeft' });
    await waitFor(() => expect(useApp.getState().expandedDbs).not.toContain('shop'));
  });

  it('Home / End 跳到首尾', () => {
    render(createElement(Sidebar, { width: 252 }));
    const tree = document.querySelector('.tree') as HTMLElement;
    fireEvent.keyDown(tree, { key: 'End' });
    const all = rows();
    expect(all[all.length - 1].className).toContain('focused');
    fireEvent.keyDown(tree, { key: 'Home' });
    expect(rows()[0].className).toContain('focused');
  });

  it('空树时按键不崩', () => {
    seed({ databases: [], tablesByDb: {} });
    render(createElement(Sidebar, { width: 252 }));
    const tree = document.querySelector('.tree') as HTMLElement;
    for (const k of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter']) {
      expect(() => fireEvent.keyDown(tree, { key: k }), k).not.toThrow();
    }
  });
});

describe('展开/折叠全部', () => {
  it('全部展开按钮展开所有库并加载表清单', async () => {
    seed({ expandedDbs: [], tablesByDb: {} });
    metaTables.mockResolvedValue([{ name: 'orders', kind: 'table', rows: 1, comment: null }]);
    const { container } = render(createElement(Sidebar, { width: 252 }));
    const btns = [...container.querySelectorAll('.sidebar-head .icon-btn')] as HTMLElement[];
    fireEvent.click(btns[0]);
    await waitFor(() =>
      expect(useApp.getState().expandedDbs.sort()).toEqual(['other', 'shop']),
    );
    // 关键：表清单也要被拉下来（之前 toggleDb 会把它折叠回去）
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    expect(Object.keys(useApp.getState().tablesByDb).sort()).toEqual(['other', 'shop']);
  });

  it('全部折叠按钮清空展开状态', () => {
    const { container } = render(createElement(Sidebar, { width: 252 }));
    const btns = [...container.querySelectorAll('.sidebar-head .icon-btn')] as HTMLElement[];
    fireEvent.click(btns[1]);
    expect(useApp.getState().expandedDbs).toEqual([]);
  });
});

describe('空状态', () => {
  it('没有连接时显示提示', () => {
    seed({ connections: [], session: null });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    expect(container.querySelector('.conn-list')?.textContent).toContain('还没有连接');
  });

  it('未连接时对象树为空', () => {
    seed({ session: null, databases: [], tablesByDb: {} });
    render(createElement(Sidebar, { width: 252 }));
    expect(rows()).toHaveLength(0);
  });
});

describe('表节点的引擎与注释（对齐 Navicat）', () => {
  it('表节点显示存储引擎标记', () => {
    seed({
      tablesByDb: {
        shop: [
          { name: 'orders', kind: 'table', rows: 10, comment: null, engine: 'InnoDB' },
        ],
      },
    });
    render(createElement(Sidebar, { width: 252 }));
    const row = findLabel('orders')!;
    expect(row.querySelector('.engine')?.textContent).toBe('InnoDB');
  });

  it('视图没有引擎标记', () => {
    seed({
      tablesByDb: {
        shop: [{ name: 'v_orders', kind: 'view', rows: null, comment: null, engine: null }],
      },
    });
    render(createElement(Sidebar, { width: 252 }));
    expect(findLabel('v_orders')!.querySelector('.engine')).toBeNull();
  });

  it('有注释时悬停提示带出注释', () => {
    seed({
      tablesByDb: {
        shop: [
          { name: 'orders', kind: 'table', rows: 10, comment: '订单主表', engine: 'InnoDB' },
        ],
      },
    });
    render(createElement(Sidebar, { width: 252 }));
    expect(findLabel('orders')!.getAttribute('title')).toContain('订单主表');
  });

  it('没有注释时提示退回默认文案', () => {
    render(createElement(Sidebar, { width: 252 }));
    expect(findLabel('orders')!.getAttribute('title')).toContain('双击打开');
  });
});

describe('导航与连接搜索', () => {
  it('连接 / 收藏 tab 可以切换', () => {
    seed();
    const { container } = render(createElement(Sidebar, { width: 252 }));
    expect(container.querySelector('.conn-list')).toBeTruthy();
    const tabs = [...container.querySelectorAll('.sidebar-nav button')] as HTMLElement[];
    fireEvent.click(tabs[1]);
    expect(container.querySelector('.fav-pane')).toBeTruthy();
    expect(container.querySelector('.conn-list')).toBeNull();
    fireEvent.click(tabs[0]);
    expect(container.querySelector('.conn-list')).toBeTruthy();
  });

  it('连接搜索按名称过滤', () => {
    seed({
      connections: [
        CONN({ id: 'c1', name: '本地 MySQL' }),
        CONN({ id: 'c2', name: '远程 PG', kind: 'postgres' }),
      ],
    });
    const { container } = render(createElement(Sidebar, { width: 252 }));
    const input = container.querySelector('.conn-search input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '远程' } });
    const text = container.querySelector('.conn-list')?.textContent ?? '';
    expect(text).toContain('远程 PG');
    expect(text).not.toContain('本地 MySQL');
  });

  it('对象类型筛选 chips 可以多选', () => {
    seed();
    const { container } = render(createElement(Sidebar, { width: 252 }));
    const chips = [...container.querySelectorAll('.tree-kind-chips button')] as HTMLElement[];
    // 全部 + 13 个类型
    expect(chips.length).toBe(14);
    fireEvent.click(chips.find((b) => b.textContent === '表')!);
    expect(useApp.getState().databases).toEqual(['shop', 'other']);
    expect(chips.find((b) => b.textContent === '表')?.className).toContain('active');
  });
});
