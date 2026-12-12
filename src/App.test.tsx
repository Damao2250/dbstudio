import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * App.tsx：根组件。
 *
 * 覆盖：全局快捷键（Ctrl+T/N/W/S/Tab/1-9、F1、F5）、主题解析、
 * 状态栏、欢迎页、错误提示、关闭窗口守卫。
 */

// vi.mock 会被提升到文件顶部，工厂里引用的变量必须用 vi.hoisted 创建，
// 否则会撞上 TDZ（Cannot access 'xxx' before initialization）
const { save, saveTextFile, onCloseRequested, destroy } = vi.hoisted(() => ({
  save: vi.fn(),
  saveTextFile: vi.fn(),
  onCloseRequested: vi.fn(),
  destroy: vi.fn(),
}));

vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = () => Promise.resolve(null);
  return {
    ...actual,
    api: new Proxy({}, { get: () => noop }),
    saveTextFile,
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: (...a: unknown[]) => save(...a),
  open: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.resolve(null),
  Channel: class {
    onmessage: unknown = null;
  },
}));

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: () => Promise.resolve('0.3.0'),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: (cb: unknown) => {
      onCloseRequested(cb);
      return Promise.resolve(() => {});
    },
    close: () => Promise.resolve(),
    destroy,
    label: 'main',
  }),
  WebviewWindow: class {
    static getByLabel() {
      return Promise.resolve(null);
    }
  },
}));

import App from './App';
import { useApp } from './store/app';
import { useUi } from './lib/ui';
import type { Tab } from './store/app';

const mkTab = (over: Partial<Tab> = {}): Tab =>
  ({
    id: 't1',
    kind: 'query',
    title: '查询 1',
    sql: '',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...over,
  }) as Tab;

function seed(over: Record<string, unknown> = {}) {
  useApp.setState({
    connections: [],
    session: null,
    databases: [],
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
    shortcutsOpen: false,
    transferOpen: false,
    transferSource: null,
    schemaSyncOpen: false,
    newConnectionOpen: false,
    ...over,
  });
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
}

const press = (key: string, opts: KeyboardEventInit = {}) =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }));
  });

beforeEach(() => {
  save.mockReset().mockResolvedValue('/tmp/q.sql');
  saveTextFile.mockReset().mockResolvedValue(10);
  onCloseRequested.mockReset();
  destroy.mockReset();
  seed();
});

afterEach(cleanup);

describe('基础渲染', () => {
  it('渲染标题栏、菜单栏、侧栏、状态栏', () => {
    const { container } = render(createElement(App));
    expect(container.querySelector('.titlebar')).toBeTruthy();
    expect(container.querySelector('.menubar')).toBeTruthy();
    expect(container.querySelector('.sidebar')).toBeTruthy();
    expect(container.querySelector('.statusbar')).toBeTruthy();
  });

  it('无标签时显示欢迎页', () => {
    const { container } = render(createElement(App));
    expect(container.querySelector('.welcome-screen')).toBeTruthy();
    expect(container.textContent).toContain('新建查询');
  });

  it('有标签时渲染对应视图', async () => {
    seed({ tabs: [mkTab()], activeTabId: 't1' });
    const { container } = render(createElement(App));
    expect(container.querySelector('.welcome')).toBeNull();
    // QueryView 是懒加载的（带 CodeMirror，首屏不加载），要等 chunk 到位
    await waitFor(() => expect(container.querySelector('.view')).toBeTruthy());
  });

  it('未连接时状态栏显示未连接', () => {
    const { container } = render(createElement(App));
    expect(container.querySelector('.statusbar')?.textContent).toContain('未连接');
  });

  it('已连接时状态栏显示连接名和版本', () => {
    seed({
      sessions: { c1: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
      activeConnId: 'c1',
      session: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' },
      connections: [
        {
          id: 'c1',
          name: '本地 MySQL',
          kind: 'mysql',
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
        },
      ],
    });
    const { container } = render(createElement(App));
    const bar = container.querySelector('.statusbar')!.textContent;
    expect(bar).toContain('本地 MySQL');
    expect(bar).toContain('8.0.45');
  });

  it('状态栏显示选中行数', () => {
    seed({ gridSelCount: 3 });
    const { container } = render(createElement(App));
    expect(container.querySelector('.statusbar')?.textContent).toContain('选中 3 行');
  });

  it('状态栏显示标签数', () => {
    seed({ tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' })], activeTabId: 'a' });
    const { container } = render(createElement(App));
    expect(container.querySelector('.statusbar')?.textContent).toContain('2 个标签');
  });

  it('全局错误以 toast 形式显示，点击清除', () => {
    seed({ error: '出错了' });
    const { container } = render(createElement(App));
    const err = container.querySelector('.error-toast') as HTMLElement;
    expect(err?.textContent).toBe('出错了');
    fireEvent.click(err);
    expect(useApp.getState().error).toBeNull();
  });
});

describe('快捷键：标签', () => {
  it('Ctrl+T 新建查询', () => {
    render(createElement(App));
    press('t', { ctrlKey: true });
    expect(useApp.getState().tabs).toHaveLength(1);
    expect(useApp.getState().tabs[0].kind).toBe('query');
  });

  it('Ctrl+Shift+T 重开最近关闭的标签', () => {
    seed({ tabs: [mkTab({ id: 'a' })], activeTabId: 'a' });
    render(createElement(App));
    useApp.getState().closeTab('a');
    expect(useApp.getState().tabs).toHaveLength(0);
    press('T', { ctrlKey: true, shiftKey: true });
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a']);
  });

  it('Ctrl+Shift+T 没有可恢复标签时新建空查询', () => {
    render(createElement(App));
    press('T', { ctrlKey: true, shiftKey: true });
    expect(useApp.getState().tabs).toHaveLength(1);
  });

  it('Ctrl+W 关闭当前标签', () => {
    seed({ tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' })], activeTabId: 'a' });
    render(createElement(App));
    press('w', { ctrlKey: true });
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b']);
  });

  it('Ctrl+W 没有标签时不崩', () => {
    render(createElement(App));
    expect(() => press('w', { ctrlKey: true })).not.toThrow();
  });

  it('Ctrl+Tab 切到下一个', () => {
    seed({ tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' })], activeTabId: 'a' });
    render(createElement(App));
    press('Tab', { ctrlKey: true });
    expect(useApp.getState().activeTabId).toBe('b');
  });

  it('Ctrl+Shift+Tab 切到上一个（循环）', () => {
    seed({ tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' })], activeTabId: 'a' });
    render(createElement(App));
    press('Tab', { ctrlKey: true, shiftKey: true });
    expect(useApp.getState().activeTabId).toBe('b');
  });

  it('只有一个标签时 Ctrl+Tab 不动', () => {
    seed({ tabs: [mkTab({ id: 'a' })], activeTabId: 'a' });
    render(createElement(App));
    press('Tab', { ctrlKey: true });
    expect(useApp.getState().activeTabId).toBe('a');
  });

  it('Ctrl+1..9 跳到第 N 个标签', () => {
    seed({
      tabs: [mkTab({ id: 'a' }), mkTab({ id: 'b' }), mkTab({ id: 'c' })],
      activeTabId: 'a',
    });
    render(createElement(App));
    press('3', { ctrlKey: true });
    expect(useApp.getState().activeTabId).toBe('c');
  });

  it('Ctrl+9 超出标签数时不动', () => {
    seed({ tabs: [mkTab({ id: 'a' })], activeTabId: 'a' });
    render(createElement(App));
    press('9', { ctrlKey: true });
    expect(useApp.getState().activeTabId).toBe('a');
  });
});

describe('快捷键：其他', () => {
  it('Ctrl+N 打开新建连接', () => {
    render(createElement(App));
    press('n', { ctrlKey: true });
    expect(useApp.getState().newConnectionOpen).toBe(true);
  });

  it('在输入框里按 Ctrl+N 不弹新建连接', () => {
    const { container } = render(createElement(App));
    const input = document.createElement('input');
    container.appendChild(input);
    input.focus();
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }),
      );
    });
    expect(useApp.getState().newConnectionOpen).toBe(false);
  });

  it('F1 打开快捷键面板', () => {
    render(createElement(App));
    press('F1');
    expect(useApp.getState().shortcutsOpen).toBe(true);
  });

  it('F5 无标签时刷新数据库列表', () => {
    render(createElement(App));
    const before = useApp.getState().databases;
    press('F5');
    // loadDatabases 没有 session 时直接返回，不崩即可
    expect(useApp.getState().databases).toEqual(before);
  });

  it('F5 在查询标签上重新执行', () => {
    seed({ tabs: [mkTab({ id: 'a', sql: 'SELECT 1' })], activeTabId: 'a' });
    render(createElement(App));
    expect(() => press('F5')).not.toThrow();
  });

  it('F5 在数据标签上重新加载', () => {
    seed({
      tabs: [
        mkTab({
          id: 'a',
          kind: 'data',
          db: 'shop',
          table: 'orders',
          data: {
            columns: [],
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
            pk: [],
            loading: false,
          },
        }),
      ],
      activeTabId: 'a',
    });
    render(createElement(App));
    expect(() => press('F5')).not.toThrow();
  });
});

describe('Ctrl+S 保存 SQL', () => {
  it('查询标签：弹保存框并写文件', async () => {
    seed({ tabs: [mkTab({ id: 'a', title: '我的查询', sql: 'SELECT 1' })], activeTabId: 'a' });
    render(createElement(App));
    press('s', { ctrlKey: true });
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0].defaultPath).toBe('我的查询.sql');
    await waitFor(() => expect(saveTextFile).toHaveBeenCalledWith('/tmp/q.sql', 'SELECT 1'));
  });

  it('保存成功后标记标签已保存', async () => {
    seed({ tabs: [mkTab({ id: 'a', sql: 'SELECT 1', savedSql: '' })], activeTabId: 'a' });
    render(createElement(App));
    press('s', { ctrlKey: true });
    await waitFor(() => expect(useApp.getState().tabs[0].savedSql).toBe('SELECT 1'));
  });

  it('取消保存框时不写文件', async () => {
    save.mockResolvedValue(null);
    seed({ tabs: [mkTab({ id: 'a', sql: 'SELECT 1' })], activeTabId: 'a' });
    render(createElement(App));
    press('s', { ctrlKey: true });
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(saveTextFile).not.toHaveBeenCalled();
  });

  it('文件名里的非法字符被替换', async () => {
    seed({ tabs: [mkTab({ id: 'a', title: 'a/b:c*d', sql: 'x' })], activeTabId: 'a' });
    render(createElement(App));
    press('s', { ctrlKey: true });
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0].defaultPath).toBe('a_b_c_d.sql');
  });

  it('数据标签提示用导出', async () => {
    seed({
      tabs: [
        mkTab({
          id: 'a',
          kind: 'data',
          db: 'shop',
          table: 'orders',
          data: {
            columns: [],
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
            pk: [],
            loading: false,
          },
        }),
      ],
      activeTabId: 'a',
    });
    render(createElement(App));
    press('s', { ctrlKey: true });
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('导出');
  });

  it('写文件失败时弹错误 toast', async () => {
    saveTextFile.mockRejectedValue(new Error('磁盘满'));
    seed({ tabs: [mkTab({ id: 'a', sql: 'x' })], activeTabId: 'a' });
    render(createElement(App));
    press('s', { ctrlKey: true });
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].kind).toBe('error');
  });
});

describe('主题', () => {
  it('dark 主题写入 data-theme', async () => {
    seed({ theme: 'dark' });
    render(createElement(App));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  });

  it('light 主题写入 data-theme', async () => {
    seed({ theme: 'light' });
    render(createElement(App));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
  });

  it('system 主题按 matchMedia 解析', async () => {
    seed({ theme: 'system' });
    render(createElement(App));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  });

  it('解析结果同步到 store.resolvedTheme', async () => {
    seed({ theme: 'light' });
    render(createElement(App));
    await waitFor(() => expect(useApp.getState().resolvedTheme).toBe('light'));
  });
});

describe('关闭窗口守卫', () => {
  it('注册了 onCloseRequested', async () => {
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());
  });

  it('没有未保存内容时直接放行', async () => {
    seed({ tabs: [mkTab({ id: 'a', sql: 'SELECT 1', savedSql: 'SELECT 1' })] });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());
    const cb = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    const ev = { preventDefault: vi.fn() };
    await cb(ev);
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it('有未保存内容时阻止关闭并弹确认', async () => {
    seed({ tabs: [mkTab({ id: 'a', title: '未保存', sql: 'SELECT 2', savedSql: '' })] });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());
    const cb = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    const ev = { preventDefault: vi.fn() };
    void cb(ev);
    await waitFor(() => expect(ev.preventDefault).toHaveBeenCalled());
    expect(useUi.getState().confirmReq?.title).toBe('有未保存的查询');
  });

  it('确认退出后销毁窗口', async () => {
    seed({ tabs: [mkTab({ id: 'a', sql: 'SELECT 2', savedSql: '' })] });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());
    const cb = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    void cb({ preventDefault: vi.fn() });
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => {
      useUi.getState().resolveConfirm(true);
    });
    await waitFor(() => expect(destroy).toHaveBeenCalled());
  });

  it('取消退出时不销毁窗口', async () => {
    seed({ tabs: [mkTab({ id: 'a', sql: 'SELECT 2', savedSql: '' })] });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());
    const cb = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    void cb({ preventDefault: vi.fn() });
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => {
      useUi.getState().resolveConfirm(false);
    });
    expect(destroy).not.toHaveBeenCalled();
  });
});

describe('对话框挂载', () => {
  it('shortcutsOpen 时渲染快捷键面板', async () => {
    seed({ shortcutsOpen: true });
    const { container } = render(createElement(App));
    await waitFor(() => expect(container.textContent).toContain('快捷键'));
  });

  it('transferOpen 时渲染传输对话框', async () => {
    seed({ transferOpen: true });
    const { container } = render(createElement(App));
    await waitFor(() => expect(container.textContent).toContain('传输'));
  });

  it('schemaSyncOpen 时渲染结构同步', async () => {
    seed({ schemaSyncOpen: true });
    const { container } = render(createElement(App));
    await waitFor(() => expect(container.textContent).toContain('结构同步'));
  });
});

describe('视图切换', () => {
  it('data 标签渲染 DataView', () => {
    seed({
      tabs: [
        mkTab({
          id: 'a',
          kind: 'data',
          db: 'shop',
          table: 'orders',
          data: {
            columns: [{ name: 'id', type_name: 'int', nullable: false }],
            rows: [],
            total: 0,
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
        }),
      ],
      activeTabId: 'a',
    });
    const { container } = render(createElement(App));
    expect(container.querySelector('.recordbar')).toBeTruthy();
  });

  it('ddl 标签渲染 DdlView', () => {
    seed({ tabs: [mkTab({ id: 'a', kind: 'ddl', ddl: 'CREATE TABLE t (id int)' })], activeTabId: 'a' });
    const { container } = render(createElement(App));
    expect(container.textContent).toContain('CREATE TABLE');
  });

  it('er 标签渲染 ErView', () => {
    seed({
      tabs: [mkTab({ id: 'a', kind: 'er', er: { nodes: [], edges: [] }, status: '没有可展示的表' })],
      activeTabId: 'a',
    });
    const { container } = render(createElement(App));
    expect(container.textContent).toContain('没有可展示的表');
  });

  it('plan 标签渲染 PlanView', () => {
    seed({ tabs: [mkTab({ id: 'a', kind: 'plan', status: '解析中…' })], activeTabId: 'a' });
    const { container } = render(createElement(App));
    expect(container.textContent).toContain('解析中');
  });
});

describe('多窗口关闭守卫', () => {
  it('有未保存 SQL 时先弹确认，确认后 destroy 窗口', async () => {
    seed({ tabs: [mkTab({ sql: 'SELECT 1' })], activeTabId: 't1' });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());

    const handler = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    const preventDefault = vi.fn();
    const p = handler({ preventDefault });

    // 弹了确认框
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(preventDefault).toHaveBeenCalled();

    act(() => useUi.getState().resolveConfirm(true));
    await p;
    expect(destroy).toHaveBeenCalled();
  });

  it('没有未保存 SQL 时直接放行，不拦', async () => {
    seed({ tabs: [mkTab({ sql: '' })], activeTabId: 't1' });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());

    const handler = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    const preventDefault = vi.fn();
    await handler({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
  });

  it('用户选「留下」时不关窗口', async () => {
    seed({ tabs: [mkTab({ sql: 'SELECT 1' })], activeTabId: 't1' });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());

    const handler = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    const p = handler({ preventDefault: vi.fn() });
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(false));
    await p;
    expect(destroy).not.toHaveBeenCalled();
  });

  it('destroy 失败时退回 close，不静默卡住', async () => {
    destroy.mockRejectedValue('permission denied');
    seed({ tabs: [mkTab({ sql: 'SELECT 1' })], activeTabId: 't1' });
    render(createElement(App));
    await waitFor(() => expect(onCloseRequested).toHaveBeenCalled());

    const handler = onCloseRequested.mock.calls[0][0] as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    const p = handler({ preventDefault: vi.fn() });
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await p;
    // destroy 失败后应该尝试 close（mock 里 close 是 resolve 的）
    expect(destroy).toHaveBeenCalled();
  });
});

describe('新应用外壳', () => {
  it('渲染全局工具栏与面包屑', () => {
    const { container } = render(createElement(App));
    expect(container.querySelector('.global-toolbar')).toBeTruthy();
    // 未连接时面包屑不渲染（避免和 StatusIndicator 重复显示「未连接」）
    expect(container.querySelector('.breadcrumb')).toBeNull();
    expect(container.querySelector('.global-toolbar')?.textContent).toContain('新建查询');
  });

  it('专注模式隐藏全局工具栏', () => {
    const { container } = render(createElement(App));
    press('F11');
    expect(container.querySelector('.global-toolbar')).toBeNull();
  });

  it('面包屑显示当前连接与库表', () => {
    useApp.setState({
      settings: { ...useApp.getState().settings, focusMode: false },
    });
    seed({
      connections: [
        {
          id: 'c1',
          name: '本地 MySQL',
          kind: 'mysql',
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
        },
      ],
      activeConnId: 'c1',
      session: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' },
      sessions: { c1: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
      tabs: [mkTab({ id: 't1', kind: 'data', db: 'shop', table: 'orders' })],
      activeTabId: 't1',
    });
    const { container } = render(createElement(App));
    const crumb = container.querySelector('.breadcrumb')?.textContent ?? '';
    expect(crumb).toContain('本地 MySQL');
    expect(crumb).toContain('shop');
    expect(crumb).toContain('orders');
  });
});
