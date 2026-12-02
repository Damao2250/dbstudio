import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * Navicat 习惯对齐批次：
 * - 专注模式（F11 / 查看菜单 / 选项面板）
 * - 状态栏耗时与编码
 * - 标签页按连接颜色着色
 * - 工具 → 选项面板
 */

const { onCloseRequested, destroy, writeText, readText } = vi.hoisted(() => ({
  onCloseRequested: vi.fn(),
  destroy: vi.fn(),
  writeText: vi.fn(),
  readText: vi.fn(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = () => Promise.resolve(null);
  return { ...actual, api: new Proxy({}, { get: () => noop }) };
});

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

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: () => Promise.resolve(null),
  open: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (...a: unknown[]) => writeText(...a),
  readText: (...a: unknown[]) => readText(...a),
}));

import App from '../App';
import { MenuBar } from './MenuBar';
import { TabBar } from './TabBar';
import { OptionsDialog } from './OptionsDialog';
import { useApp, type Tab } from '../store/app';
import { useUi } from '../lib/ui';
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings';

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
    sessions: {},
    activeConnId: null,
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
    optionsOpen: false,
    newConnectionOpen: false,
    connDraft: null,
    settings: { ...DEFAULT_SETTINGS },
    ...over,
  });
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
}

const press = (key: string, opts: KeyboardEventInit = {}) =>
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }),
    );
  });

beforeEach(() => {
  localStorage.clear();
  onCloseRequested.mockReset();
  destroy.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  readText.mockReset().mockResolvedValue('');
  seed();
});

afterEach(cleanup);

describe('专注模式', () => {
  it('F11 进入后隐藏侧栏 / 标签栏 / 状态栏，再按 F11 恢复', () => {
    const { container } = render(createElement(App));
    expect(container.querySelector('.sidebar')).toBeTruthy();
    expect(container.querySelector('.statusbar')).toBeTruthy();

    press('F11');
    expect(container.querySelector('.app')?.classList.contains('focus-mode')).toBe(true);
    expect(container.querySelector('.sidebar')).toBeNull();
    expect(container.querySelector('.tabbar')).toBeNull();
    expect(container.querySelector('.statusbar')).toBeNull();
    expect(container.querySelector('.menubar')).toBeNull();
    // 退出按钮必须在，否则用户只能靠记快捷键
    expect(container.querySelector('.focus-exit')).toBeTruthy();

    press('F11');
    expect(container.querySelector('.app')?.classList.contains('focus-mode')).toBe(false);
    expect(container.querySelector('.sidebar')).toBeTruthy();
    expect(container.querySelector('.statusbar')).toBeTruthy();
  });

  it('点退出按钮也能恢复', () => {
    const { container } = render(createElement(App));
    press('F11');
    fireEvent.click(container.querySelector('.focus-exit')!);
    expect(container.querySelector('.app')?.classList.contains('focus-mode')).toBe(false);
  });

  it('专注模式写进设置，刷新后仍生效', () => {
    render(createElement(App));
    press('F11');
    expect(useApp.getState().settings.focusMode).toBe(true);
    expect(JSON.parse(localStorage.getItem('dbstudio.settings')!).focusMode).toBe(true);
  });
});

describe('状态栏耗时与编码', () => {
  it('有 elapsedMs 时显示毫秒数', () => {
    seed({
      tabs: [mkTab({ elapsedMs: 42 })],
      activeTabId: 't1',
    });
    const { container } = render(createElement(App));
    expect(container.querySelector('.statusbar')?.textContent).toContain('42 ms');
  });

  it('选项里关掉后不再显示耗时', () => {
    seed({
      tabs: [mkTab({ elapsedMs: 42 })],
      activeTabId: 't1',
      settings: normalizeSettings({ showElapsed: false }),
    });
    const { container } = render(createElement(App));
    expect(container.querySelector('.statusbar')?.textContent).not.toContain('42 ms');
  });

  it('状态栏显示客户端编码', () => {
    seed({
      connections: [
        {
          id: 'c1',
          name: '本地',
          kind: 'mysql',
          host: '127.0.0.1',
          port: 3306,
          username: 'root',
          database: null,
          ssl: false,
          ssl_mode: 'prefer',
          ssl_ca: null,
          ssl_cert: null,
          ssl_key: null,
          charset: 'utf8mb4',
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
    });
    const { container } = render(createElement(App));
    expect(container.querySelector('.statusbar')?.textContent).toContain('utf8mb4');
  });
});

describe('标签页连接颜色', () => {
  const conn = (id: string, color: string | null) => ({
    id,
    name: id,
    kind: 'mysql' as const,
    host: 'h',
    port: 3306,
    username: 'u',
    database: null,
    ssl: false,
    ssl_mode: 'prefer',
    ssl_ca: null,
    ssl_cert: null,
    ssl_key: null,
    charset: null,
    connect_timeout_secs: null,
    color,
    group_name: null,
    file: null,
    ssh: null,
    proxy: null,
    created_at: 0,
  });

  it('有颜色的连接，标签带 has-color 与 --tab-color', () => {
    seed({
      connections: [conn('c1', '#e06c75')],
      sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0', database: null } },
      activeConnId: 'c1',
      tabs: [mkTab({ connId: 'c1' })],
      activeTabId: 't1',
    });
    const { container } = render(createElement(TabBar));
    const tab = container.querySelector('.tab') as HTMLElement;
    expect(tab.classList.contains('has-color')).toBe(true);
    expect(tab.style.getPropertyValue('--tab-color')).toBe('#e06c75');
    expect(container.querySelector('.tab-color')).toBeTruthy();
  });

  it('没颜色的连接不加装饰', () => {
    seed({
      connections: [conn('c1', null)],
      sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0', database: null } },
      activeConnId: 'c1',
      tabs: [mkTab({ connId: 'c1' })],
      activeTabId: 't1',
    });
    const { container } = render(createElement(TabBar));
    expect(container.querySelector('.tab')?.classList.contains('has-color')).toBe(false);
    expect(container.querySelector('.tab-color')).toBeNull();
  });
});

describe('工具 → 选项', () => {
  it('Ctrl+, 打开选项面板', () => {
    const { container } = render(createElement(App));
    press(',', { ctrlKey: true });
    expect(container.querySelector('.options-modal')).toBeTruthy();
  });

  it('切换分类只显示对应面板', () => {
    const { container } = render(createElement(OptionsDialog, { onClose: () => {} }));
    const nav = Array.from(container.querySelectorAll('.options-nav-item'));
    expect(nav.map((n) => n.textContent)).toEqual([
      '常规',
      '对象树',
      '编辑器',
      '数据网格',
      '外观',
      '标签页',
      '代码补全',
      '记录',
      '连接性',
      '环境',
      '高级',
      '文件位置',
    ]);

    fireEvent.click(nav[3]);
    expect(container.querySelector('.options-pane')?.textContent).toContain('行高');
    expect(container.querySelector('.options-pane')?.textContent).not.toContain('默认每页行数');
  });

  it('应用后写进 store 与 localStorage', () => {
    const { container } = render(createElement(OptionsDialog, { onClose: () => {} }));
    const input = container.querySelector('.opt-number') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '500' } });
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '应用')!);

    expect(useApp.getState().settings.pageSize).toBe(500);
    expect(JSON.parse(localStorage.getItem('dbstudio.settings')!).pageSize).toBe(500);
  });

  it('取消丢弃本次改动', () => {
    const { container } = render(createElement(OptionsDialog, { onClose: () => {} }));
    fireEvent.change(container.querySelector('.opt-number')!, { target: { value: '500' } });
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '取消')!);
    expect(useApp.getState().settings.pageSize).toBe(DEFAULT_SETTINGS.pageSize);
  });

  it('恢复默认值把草稿改回默认（专注模式保持当前值）', () => {
    seed({ settings: normalizeSettings({ pageSize: 800, focusMode: true }) });
    const { container } = render(createElement(OptionsDialog, { onClose: () => {} }));
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '恢复默认值')!);
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '应用')!);
    const s = useApp.getState().settings;
    expect(s.pageSize).toBe(DEFAULT_SETTINGS.pageSize);
    expect(s.focusMode).toBe(true);
  });

  it('数值输入超范围时被收敛，不会写进非法值', () => {
    const { container } = render(createElement(OptionsDialog, { onClose: () => {} }));
    fireEvent.change(container.querySelector('.opt-number')!, { target: { value: '999999' } });
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '应用')!);
    expect(useApp.getState().settings.pageSize).toBe(2000);
  });

  it('没有改动时「应用」按钮禁用', () => {
    const { container } = render(createElement(OptionsDialog, { onClose: () => {} }));
    const apply = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '应用')!;
    expect(apply.disabled).toBe(true);
  });
});

describe('连接 URI 共享', () => {
  const CONN = {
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
  };

  const openFileMenu = (container: HTMLElement) => {
    const item = Array.from(container.querySelectorAll('.menu-item')).find((m) =>
      m.textContent?.startsWith('文件'),
    ) as HTMLElement;
    fireEvent.mouseDown(item);
    return item;
  };

  const clickRow = (label: string) => {
    const row = Array.from(document.querySelectorAll('.menu-row')).find(
      (r) => r.textContent?.trim() === label,
    ) as HTMLElement;
    fireEvent.mouseDown(row);
  };

  it('没有活动连接时「复制连接 URI」禁用', () => {
    const { container } = render(createElement(MenuBar));
    openFileMenu(container);
    const row = Array.from(document.querySelectorAll('.menu-row')).find((r) =>
      r.textContent?.includes('复制连接 URI'),
    ) as HTMLElement;
    expect(row.classList.contains('disabled')).toBe(true);
  });

  it('复制连接 URI 走剪贴板，且不含密码', async () => {
    seed({ connections: [CONN], activeConnId: 'c1' });
    const { container } = render(createElement(MenuBar));
    openFileMenu(container);
    clickRow('复制连接 URI');
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledTimes(1);
    const uri = writeText.mock.calls[0][0] as string;
    expect(uri.startsWith('dbstudio://connect?')).toBe(true);
    expect(uri).toContain('host=127.0.0.1');
    expect(uri).not.toContain('password');
  });

  it('从剪贴板导入合法 URI 会打开预填的连接对话框', async () => {
    readText.mockResolvedValue('dbstudio://connect?kind=postgres&host=db.local&port=5432&user=app');
    const { container } = render(createElement(MenuBar));
    openFileMenu(container);
    clickRow('从剪贴板导入连接 URI…');
    await waitFor(() => expect(useApp.getState().connDraft).not.toBeNull());
    const draft = useApp.getState().connDraft;
    expect(draft?.kind).toBe('postgres');
    expect(draft?.host).toBe('db.local');
    expect(draft?.port).toBe(5432);
    expect(useApp.getState().newConnectionOpen).toBe(true);
  });

  it('剪贴板里不是连接 URI 时不改状态', async () => {
    readText.mockResolvedValue('随便一段文字');
    const { container } = render(createElement(MenuBar));
    openFileMenu(container);
    clickRow('从剪贴板导入连接 URI…');
    await waitFor(() => expect(readText).toHaveBeenCalled());
    expect(useApp.getState().connDraft).toBeNull();
    expect(useApp.getState().newConnectionOpen).toBe(false);
  });
});
