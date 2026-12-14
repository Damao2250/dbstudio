import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 数据传输 / 数据同步 / 结构同步 / 用户权限 / 数据字典。
 */

const {
  saveFile,
  metaDatabases,
  metaTables,
  metaColumns,
  sessionOpen,
  sessionClose,
  transferPreview,
  transferStart,
  transferCancel,
  dataSyncKeyCandidates,
  dataSyncPlan,
  dataSyncApply,
  schemaCompare,
  schemaApply,
  usersList,
  userGrants,
  userPrivileges,
  userCreate,
  userDrop,
  userSetPassword,
  userGrant,
  userRevoke,
  dictionaryExport,
  dictionaryPreview,
} = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    saveFile: f(),
    metaDatabases: f(),
    metaTables: f(),
    metaColumns: f(),
    sessionOpen: f(),
    sessionClose: f(),
    transferPreview: f(),
    transferStart: f(),
    transferCancel: f(),
    dataSyncKeyCandidates: f(),
    dataSyncPlan: f(),
    dataSyncApply: f(),
    schemaCompare: f(),
    schemaApply: f(),
    usersList: f(),
    userGrants: f(),
    userPrivileges: f(),
    userCreate: f(),
    userDrop: f(),
    userSetPassword: f(),
    userGrant: f(),
    userRevoke: f(),
    dictionaryExport: f(),
    dictionaryPreview: f(),
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.resolve(null),
  save: (...a: unknown[]) => saveFile(...a),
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
  const overrides: Record<string, unknown> = {
    metaDatabases,
    metaTables,
    metaColumns,
    sessionOpen,
    sessionClose,
    transferPreview,
    transferStart,
    transferCancel,
    dataSyncKeyCandidates,
    dataSyncPlan,
    dataSyncApply,
    schemaCompare,
    schemaApply,
    usersList,
    userGrants,
    userPrivileges,
    userCreate,
    userDrop,
    userSetPassword,
    userGrant,
    userRevoke,
    dictionaryExport,
    dictionaryPreview,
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

import { TransferDialog } from './TransferDialog';
import { DataSyncDialog } from './DataSyncDialog';
import { SchemaSyncDialog } from './SchemaSyncDialog';
import { UserDialog } from './UserDialog';
import { DictionaryDialog } from './DictionaryDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';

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

const SESSION = { session_id: 'c1', kind: 'mysql' as const, version: '8.0.45', database: 'shop' };

const TABLES = [
  { name: 'orders', kind: 'table', rows: 10, comment: null },
  { name: 'users', kind: 'table', rows: 5, comment: null },
  { name: 'v_x', kind: 'view', rows: 0, comment: null },
];

const COLS = [
  { name: 'id', type_name: 'int', nullable: false, key: 'PRI', default: null, extra: '', comment: null },
  { name: 'name', type_name: 'varchar(50)', nullable: true, key: '', default: null, extra: '', comment: null },
];

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLElement
    | undefined;

beforeEach(() => {
  saveFile.mockReset().mockResolvedValue('/tmp/dict.html');
  metaDatabases.mockReset().mockResolvedValue(['shop', 'other']);
  metaTables.mockReset().mockResolvedValue(TABLES);
  metaColumns.mockReset().mockResolvedValue(COLS);
  sessionOpen.mockReset().mockResolvedValue(SESSION);
  sessionClose.mockReset().mockResolvedValue(undefined);
  transferPreview.mockReset().mockResolvedValue({
    source_columns: COLS,
    sample: [[{ t: 'Int', v: 1 }, { t: 'Text', v: 'a' }]],
  });
  transferStart.mockReset().mockResolvedValue(10);
  transferCancel.mockReset().mockResolvedValue(undefined);
  dataSyncKeyCandidates.mockReset().mockResolvedValue(['id']);
  dataSyncPlan.mockReset().mockResolvedValue({
    plan_id: 'p1',
    plan: {
      inserts: 3,
      updates: 2,
      deletes: 1,
      unchanged: 10,
      source_rows: 15,
      target_rows: 13,
      warnings: ['目标表缺少列 x'],
      update_samples: [{ key: 'id=1', detail: 'name: a → b' }],
      insert_samples: [{ key: 'id=9' }],
      delete_samples: [{ key: 'id=7' }],
    },
  });
  dataSyncApply.mockReset().mockResolvedValue({ inserted: 3, updated: 2, deleted: 1 });
  schemaCompare.mockReset().mockResolvedValue({
    tables: [
      {
        name: 'orders',
        action: 'alter',
        column_diffs: [{ name: 'name', action: 'add', detail: 'varchar(50)' }],
        index_added: ['idx_a'],
        index_dropped: ['idx_b'],
        fk_added: ['fk_1'],
        fk_dropped: ['fk_2'],
      },
      {
        name: 'users',
        action: 'create',
        column_diffs: [],
        index_added: [],
        index_dropped: [],
        fk_added: [],
        fk_dropped: [],
      },
      {
        name: 'same_t',
        action: 'same',
        column_diffs: [],
        index_added: [],
        index_dropped: [],
        fk_added: [],
        fk_dropped: [],
      },
    ],
    statements: ['ALTER TABLE `orders` ADD COLUMN `name` varchar(50)'],
    summary: { create: 1, alter: 1, drop: 0, same: 1, column_changes: 1 },
    warnings: ['目标库版本较低'],
  });
  schemaApply.mockReset().mockResolvedValue(1);
  usersList.mockReset().mockResolvedValue([
    { name: 'root', host: 'localhost', is_super: true, can_login: true },
    { name: 'app', host: '%', is_super: false, can_login: true },
    { name: 'nologin', host: '', is_super: false, can_login: false },
  ]);
  userGrants.mockReset().mockResolvedValue(['GRANT ALL ON *.* TO root']);
  userPrivileges.mockReset().mockResolvedValue(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
  userCreate.mockReset().mockResolvedValue(undefined);
  userDrop.mockReset().mockResolvedValue(undefined);
  userSetPassword.mockReset().mockResolvedValue(undefined);
  userGrant.mockReset().mockResolvedValue(undefined);
  userRevoke.mockReset().mockResolvedValue(undefined);
  dictionaryExport.mockReset().mockResolvedValue(4096);
  dictionaryPreview.mockReset().mockResolvedValue('<html><body>preview</body></html>');
  useUi.setState({ confirmReq: null, promptReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    sessions: { c1: SESSION },
    activeConnId: 'c1',
    session: SESSION,
    connections: [CONN],
    databases: ['shop', 'other'],
    tabs: [],
    activeTabId: null,
    transferOpen: false,
    transferSource: null,
    dataSyncOpen: false,
    usersOpen: false,
    dictOpen: false,
  });
});

afterEach(cleanup);

describe('TransferDialog', () => {
  it('渲染源/目标两侧', () => {
    const { container } = render(createElement(TransferDialog, { onClose: vi.fn() }));
    expect(container.textContent).toContain('数据传输');
    expect(container.querySelectorAll('.transfer-side')).toHaveLength(2);
  });

  it('加载源库列表', async () => {
    const { container } = render(createElement(TransferDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('option')].some((o) => o.textContent === 'shop'),
      ).toBe(true),
    );
  });

  it('选源库后加载表', async () => {
    const { container } = render(createElement(TransferDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    await waitFor(() => expect(metaTables).toHaveBeenCalledWith('c1', 'shop'));
  });

  it('初始来源回填', async () => {
    const { container } = render(
      createElement(TransferDialog, {
        initialSource: { db: 'shop', table: 'orders' },
        onClose: vi.fn(),
      }),
    );
    const selects = container.querySelectorAll('.transfer-side select');
    // 必须等 option 渲染出来：受控 select 在没有匹配 option 时 value 会被浏览器置空
    await waitFor(() =>
      expect(
        [...selects[1].querySelectorAll('option')].some((o) => o.textContent === 'shop'),
      ).toBe(true),
    );
    expect((selects[1] as HTMLSelectElement).value).toBe('shop');
  });

  it('自定义 SQL 优先', async () => {
    const { container } = render(createElement(TransferDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    fireEvent.change(container.querySelector('textarea')!, {
      target: { value: 'SELECT id FROM t' },
    });
    fireEvent.click(btn(container, '加载源列')!);
    await waitFor(() => expect(transferPreview).toHaveBeenCalled());
    expect(transferPreview.mock.calls[0][1]).toBe('SELECT id FROM t');
  });

  it('无源 SQL 时提示', async () => {
    const { container } = render(createElement(TransferDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    fireEvent.click(btn(container, '加载源列')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('源表'));
  });

  it('加载源列后显示映射和样例', async () => {
    const { container } = render(
      createElement(TransferDialog, {
        initialSource: { db: 'shop', table: 'orders' },
        onClose: vi.fn(),
      }),
    );
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '加载源列')!);
    await waitFor(() => expect(container.querySelector('.transfer-map')).toBeTruthy());
    expect(container.querySelector('.transfer-sample')).toBeTruthy();
    expect(container.querySelectorAll('.map-row')).toHaveLength(2);
  });

  it('预览失败写日志', async () => {
    transferPreview.mockRejectedValue(new Error('表不存在'));
    const { container } = render(
      createElement(TransferDialog, {
        initialSource: { db: 'shop', table: 'nope' },
        onClose: vi.fn(),
      }),
    );
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '加载源列')!);
    await waitFor(() => expect(container.textContent).toContain('表不存在'));
  });

  it('未选目标表时开始传输按钮禁用', async () => {
    const { container } = render(
      createElement(TransferDialog, {
        initialSource: { db: 'shop', table: 'orders' },
        onClose: vi.fn(),
      }),
    );
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    expect(btn(container, '开始传输')!.hasAttribute('disabled')).toBe(true);
    fireEvent.click(btn(container, '开始传输')!);
    expect(transferStart).not.toHaveBeenCalled();
  });

  it('映射为空时提示', async () => {
    const { container } = render(
      createElement(TransferDialog, {
        initialSource: { db: 'shop', table: 'orders' },
        onClose: vi.fn(),
      }),
    );
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '加载源列')!);
    await waitFor(() => expect(container.querySelector('.transfer-map')).toBeTruthy());
    // 目标表选上（列名不同 -> 自动映射为空）
    const tgtSelects = container.querySelectorAll('.transfer-side')[1].querySelectorAll('select');
    fireEvent.change(tgtSelects[1], { target: { value: 'shop' } });
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        [...tgtSelects[2].querySelectorAll('option')].some((o) => o.textContent === 'orders'),
      ).toBe(true),
    );
    fireEvent.change(tgtSelects[2], { target: { value: 'orders' } });
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    // 把所有映射清空
    await waitFor(() => expect(container.querySelectorAll('.map-row select').length).toBe(2));
    container.querySelectorAll('.map-row select').forEach((s) => {
      fireEvent.change(s, { target: { value: '' } });
    });
    fireEvent.click(btn(container, '开始传输')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('映射');
  });

  /** 选好目标表后再加载源列，否则自动映射拿不到目标列名 */
  async function setupReady(container: HTMLElement) {
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const tgtSelects = container.querySelectorAll('.transfer-side')[1].querySelectorAll('select');
    fireEvent.change(tgtSelects[1], { target: { value: 'shop' } });
    await waitFor(() =>
      expect(
        [...tgtSelects[2].querySelectorAll('option')].some((o) => o.textContent === 'orders'),
      ).toBe(true),
    );
    fireEvent.change(tgtSelects[2], { target: { value: 'orders' } });
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    fireEvent.click(btn(container, '加载源列')!);
    await waitFor(() => expect(container.querySelector('.transfer-map')).toBeTruthy());
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.transfer-title')].some((t) =>
          t.textContent?.includes('2/2'),
        ),
      ).toBe(true),
    );
  }

  it('取消仅提交当前传输 ID，且不会提示成功', async () => {
    let cancel!: () => void;
    transferStart.mockImplementation(() => new Promise((_, reject) => {
      cancel = () => reject('传输已取消');
    }));
    transferCancel.mockImplementation(async () => { cancel(); return true; });
    const { container } = render(createElement(TransferDialog, {
      initialSource: { db: 'shop', table: 'orders' }, onClose: vi.fn(),
    }));
    await setupReady(container);
    fireEvent.click(btn(container, '开始传输')!);
    await waitFor(() => expect(transferStart).toHaveBeenCalled());
    const id = transferStart.mock.calls[0][0].transferId;
    expect(id).toBeTruthy();
    fireEvent.click(btn(container, '取消')!);
    expect(transferCancel).toHaveBeenCalledWith(id);
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.msg === '传输已取消')).toBe(true));
    expect(useUi.getState().toasts.some((t) => t.msg.includes('传输完成'))).toBe(false);
  });

  it('完整传输流程', async () => {
    transferStart.mockImplementation(async (arg: { onEvent: (e: unknown) => void }) => {
      arg.onEvent({ event: 'started', source_columns: ['id', 'name'] });
      arg.onEvent({ event: 'progress', rows: 5, elapsed_ms: 100 });
      arg.onEvent({ event: 'log', message: '批次 1' });
      arg.onEvent({ event: 'done', rows: 10, elapsed_ms: 200 });
      return 10;
    });
    const { container } = render(
      createElement(TransferDialog, {
        initialSource: { db: 'shop', table: 'orders' },
        onClose: vi.fn(),
      }),
    );
    await setupReady(container);
    fireEvent.click(btn(container, '开始传输')!);
    await waitFor(() => expect(transferStart).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('完成'));
  });

  it('传输失败写日志', async () => {
    transferStart.mockRejectedValue(new Error('目标表不存在'));
    const { container } = render(
      createElement(TransferDialog, {
        initialSource: { db: 'shop', table: 'orders' },
        onClose: vi.fn(),
      }),
    );
    await setupReady(container);
    fireEvent.click(btn(container, '开始传输')!);
    await waitFor(() => expect(container.textContent).toContain('目标表不存在'));
  });

  it('写入模式可切换', async () => {
    const { container } = render(createElement(TransferDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const modeSel = [...container.querySelectorAll('.transfer-side')[1].querySelectorAll('select')][3];
    fireEvent.change(modeSel, { target: { value: 'truncate' } });
    expect((modeSel as HTMLSelectElement).value).toBe('truncate');
  });

  it('关闭按钮关闭', async () => {
    const onClose = vi.fn();
    const { container } = render(createElement(TransferDialog, { onClose }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    fireEvent.click(btn(container, '关闭')!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('DataSyncDialog', () => {
  const open = () => useApp.setState({ dataSyncOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(DataSyncDialog));
    expect(container.querySelector('.dsync-modal')).toBeNull();
  });

  it('打开时加载源库和目标库', async () => {
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(container.querySelector('.dsync-modal')).toBeTruthy());
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
  });

  it('未选全时比对按钮禁用', async () => {
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    expect(btn(container, '比对')!.hasAttribute('disabled')).toBe(true);
  });

  it('选源表后推荐主键', async () => {
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const srcSelects = container.querySelectorAll('.dsync-side')[0].querySelectorAll('select');
    fireEvent.change(srcSelects[0], { target: { value: 'shop' } });
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        [...srcSelects[1].querySelectorAll('option')].some((o) => o.textContent === 'orders'),
      ).toBe(true),
    );
    fireEvent.change(srcSelects[1], { target: { value: 'orders' } });
    await waitFor(() => expect(dataSyncKeyCandidates).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('id'));
  });

  it('完整比对流程', async () => {
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const srcSelects = container.querySelectorAll('.dsync-side')[0].querySelectorAll('select');
    fireEvent.change(srcSelects[0], { target: { value: 'shop' } });
    await waitFor(() =>
      expect(
        [...srcSelects[1].querySelectorAll('option')].some((o) => o.textContent === 'orders'),
      ).toBe(true),
    );
    fireEvent.change(srcSelects[1], { target: { value: 'orders' } });
    await waitFor(() => expect(dataSyncKeyCandidates).toHaveBeenCalled());

    const tgtSelects = container.querySelectorAll('.dsync-side')[1].querySelectorAll('select');
    fireEvent.change(tgtSelects[1], { target: { value: 'shop' } });
    await waitFor(() =>
      expect(
        [...tgtSelects[2].querySelectorAll('option')].some((o) => o.textContent === 'orders'),
      ).toBe(true),
    );
    fireEvent.change(tgtSelects[2], { target: { value: 'orders' } });
    await waitFor(() => expect(btn(container, '比对')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比对')!);
    await waitFor(() => expect(dataSyncPlan).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.dsync-summary')).toBeTruthy());
    expect(container.textContent).toContain('+3 新增');
    expect(container.textContent).toContain('目标表缺少列 x');
    fireEvent.change(tgtSelects[2], { target: { value: 'users' } });
    expect(container.querySelector('.dsync-summary')).toBeNull();
    expect(btn(container, '执行同步')!.hasAttribute('disabled')).toBe(true);
    fireEvent.click(btn(container, '执行同步')!);
    expect(dataSyncApply).not.toHaveBeenCalled();
  });

  it('比对失败给错误 toast', async () => {
    dataSyncPlan.mockRejectedValue(new Error('主键不存在'));
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const srcSelects = container.querySelectorAll('.dsync-side')[0].querySelectorAll('select');
    fireEvent.change(srcSelects[0], { target: { value: 'shop' } });
    await waitFor(() =>
      expect(
        [...srcSelects[1].querySelectorAll('option')].some((o) => o.textContent === 'orders'),
      ).toBe(true),
    );
    fireEvent.change(srcSelects[1], { target: { value: 'orders' } });
    await waitFor(() => expect(dataSyncKeyCandidates).toHaveBeenCalled());
    const tgtSelects = container.querySelectorAll('.dsync-side')[1].querySelectorAll('select');
    fireEvent.change(tgtSelects[1], { target: { value: 'shop' } });
    await waitFor(() =>
      expect(
        [...tgtSelects[2].querySelectorAll('option')].some((o) => o.textContent === 'orders'),
      ).toBe(true),
    );
    fireEvent.change(tgtSelects[2], { target: { value: 'orders' } });
    await waitFor(() => expect(btn(container, '比对')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比对')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('主键不存在'));
  });

  it('未比对时执行同步禁用', async () => {
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    expect(btn(container, '执行同步')!.hasAttribute('disabled')).toBe(true);
  });

  it('删除动作默认关闭', async () => {
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const boxes = [...container.querySelectorAll('.check-row input[type="checkbox"]')];
    const del = boxes.find((b) => b.closest('label')?.textContent?.includes('删除目标端独有行'));
    expect((del as HTMLInputElement).checked).toBe(false);
  });

  it('关闭按钮关闭', async () => {
    open();
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    fireEvent.click(btn(container, '关闭')!);
    expect(useApp.getState().dataSyncOpen).toBe(false);
  });
});

describe('SchemaSyncDialog', () => {
  it('渲染源/目标两侧', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    expect(container.textContent).toContain('结构同步');
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
  });

  it('未选库时比较按钮禁用', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(true);
  });

  it('未选库时点比较给提示', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    fireEvent.click(btn(container, '比较')!);
    // 按钮 disabled，不会触发
    expect(schemaCompare).not.toHaveBeenCalled();
  });

  it('比较后显示汇总和差异', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(schemaCompare).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.sync-summary')).toBeTruthy());
    expect(container.textContent).toContain('新建 1');
    expect(container.textContent).toContain('目标库版本较低');
  });

  it('一致的表不显示在差异列表', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.sync-tables')).toBeTruthy());
    expect(container.textContent).not.toContain('same_t');
  });

  it('展开表显示列差异', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.sync-table-head')).toBeTruthy());
    fireEvent.click(container.querySelector('.sync-table-head')!);
    expect(container.querySelector('.sync-table-body')).toBeTruthy();
    expect(container.textContent).toContain('varchar(50)');
  });

  it('再次点击折叠', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.sync-table-head')).toBeTruthy());
    fireEvent.click(container.querySelector('.sync-table-head')!);
    fireEvent.click(container.querySelector('.sync-table-head')!);
    expect(container.querySelector('.sync-table-body')).toBeNull();
  });

  it('显示迁移脚本', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.sync-script')).toBeTruthy());
    expect(container.querySelector('.sync-script pre')?.textContent).toContain('ALTER TABLE');
  });

  it('执行脚本需确认', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.sync-script')).toBeTruthy());
    fireEvent.click(btn(container, '执行脚本')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.danger).toBe(true);
    expect(useUi.getState().confirmReq?.message).toContain('不可撤销');
  });

  it('确认后执行脚本', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.sync-script')).toBeTruthy());
    fireEvent.click(btn(container, '执行脚本')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(schemaApply).toHaveBeenCalled());
  });

  it('取消确认不执行', async () => {
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.sync-script')).toBeTruthy());
    fireEvent.click(btn(container, '执行脚本')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(false));
    expect(schemaApply).not.toHaveBeenCalled();
  });

  it('比较失败给错误 toast', async () => {
    schemaCompare.mockRejectedValue(new Error('连接超时'));
    const { container } = render(createElement(SchemaSyncDialog, { onClose: vi.fn() }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    const selects = container.querySelectorAll('.transfer-side select');
    fireEvent.change(selects[1], { target: { value: 'shop' } });
    fireEvent.change(selects[3], { target: { value: 'other' } });
    await waitFor(() => expect(btn(container, '比较')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('连接超时'));
  });

  it('关闭按钮关闭', async () => {
    const onClose = vi.fn();
    const { container } = render(createElement(SchemaSyncDialog, { onClose }));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    fireEvent.click(btn(container, '关闭')!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('UserDialog', () => {
  const open = () => useApp.setState({ usersOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(UserDialog));
    expect(container.querySelector('.users-modal')).toBeNull();
  });

  it('打开时加载用户和权限列表', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(usersList).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    expect(userPrivileges).toHaveBeenCalled();
  });

  it('SQLite 显示不支持提示', async () => {
    useApp.setState({ session: { session_id: 's', kind: 'sqlite', version: '3', database: '' } });
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.textContent).toContain('没有用户与权限概念'));
  });

  it('过滤用户', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.change(container.querySelector('.monitor-filter')!, { target: { value: 'app' } });
    expect(container.querySelectorAll('.user-row')).toHaveLength(1);
  });

  it('按主机过滤', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.change(container.querySelector('.monitor-filter')!, { target: { value: 'localhost' } });
    expect(container.querySelectorAll('.user-row')).toHaveLength(1);
  });

  it('选中用户加载授权', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(userGrants).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('GRANT ALL'));
  });

  it('超级用户和 NOLOGIN 标记', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    expect(container.textContent).toContain('SUPER');
    expect(container.textContent).toContain('NOLOGIN');
  });

  it('新建用户表单切换', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(usersList).toHaveBeenCalled());
    fireEvent.click(btn(container, '新建用户')!);
    expect(container.querySelector('.user-create')).toBeTruthy();
  });

  it('新建用户缺名称给提示', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(usersList).toHaveBeenCalled());
    fireEvent.click(btn(container, '新建用户')!);
    fireEvent.click(btn(container, '创建')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('用户名'));
  });

  it('新建用户缺密码给提示', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(usersList).toHaveBeenCalled());
    fireEvent.click(btn(container, '新建用户')!);
    const inputs = container.querySelectorAll('.user-create input');
    fireEvent.change(inputs[0], { target: { value: 'newu' } });
    fireEvent.click(btn(container, '创建')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('密码'));
  });

  it('创建成功调用 userCreate', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(usersList).toHaveBeenCalled());
    fireEvent.click(btn(container, '新建用户')!);
    const inputs = container.querySelectorAll('.user-create input');
    fireEvent.change(inputs[0], { target: { value: 'newu' } });
    fireEvent.change(inputs[2], { target: { value: 'pw' } });
    fireEvent.click(btn(container, '创建')!);
    await waitFor(() => expect(userCreate).toHaveBeenCalled());
    expect(userCreate.mock.calls[0][1].name).toBe('newu');
  });

  it('创建失败给错误 toast', async () => {
    userCreate.mockRejectedValue(new Error('用户已存在'));
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(usersList).toHaveBeenCalled());
    fireEvent.click(btn(container, '新建用户')!);
    const inputs = container.querySelectorAll('.user-create input');
    fireEvent.change(inputs[0], { target: { value: 'newu' } });
    fireEvent.change(inputs[2], { target: { value: 'pw' } });
    fireEvent.click(btn(container, '创建')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('删除用户需确认', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.users-detail-head')).toBeTruthy());
    fireEvent.click(btn(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.title).toBe('删除用户');
  });

  it('确认后删除用户', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.users-detail-head')).toBeTruthy());
    fireEvent.click(btn(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(userDrop).toHaveBeenCalled());
  });

  it('改密码走统一 prompt 对话框', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.users-detail-head')).toBeTruthy());
    fireEvent.click(btn(container, '改密码')!);
    await waitFor(() => expect(useUi.getState().promptReq).toBeTruthy());
    act(() => useUi.getState().resolvePrompt('newpw'));
    await waitFor(() => expect(userSetPassword).toHaveBeenCalled());
    expect(userSetPassword.mock.calls[0][3]).toBe('newpw');
  });

  it('prompt 取消不改密码', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.users-detail-head')).toBeTruthy());
    fireEvent.click(btn(container, '改密码')!);
    await waitFor(() => expect(useUi.getState().promptReq).toBeTruthy());
    act(() => useUi.getState().resolvePrompt(null));
    expect(userSetPassword).not.toHaveBeenCalled();
  });

  it('授权调用 userGrant', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.priv-grid')).toBeTruthy());
    fireEvent.click(btn(container, '授权')!);
    await waitFor(() => expect(userGrant).toHaveBeenCalled());
    expect(userGrant.mock.calls[0][1].privileges).toContain('SELECT');
  });

  it('回收调用 userRevoke', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.priv-grid')).toBeTruthy());
    fireEvent.click(btn(container, '回收')!);
    await waitFor(() => expect(userRevoke).toHaveBeenCalled());
  });

  it('取消所有权限后授权给提示', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.priv-grid')).toBeTruthy());
    // 取消 SELECT（默认唯一勾选）
    fireEvent.click(container.querySelector('.priv-item input')!);
    fireEvent.click(btn(container, '授权')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('权限'));
  });

  it('切换权限勾选', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.priv-grid')).toBeTruthy());
    const boxes = container.querySelectorAll('.priv-item input');
    fireEvent.click(boxes[1]);
    expect((boxes[1] as HTMLInputElement).checked).toBe(true);
  });

  it('可转授权勾选', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.querySelector('.grant-form')).toBeTruthy());
    const cb = [...container.querySelectorAll('.grant-form-row input[type="checkbox"]')][0];
    fireEvent.click(cb);
    fireEvent.click(btn(container, '授权')!);
    await waitFor(() => expect(userGrant).toHaveBeenCalled());
    expect(userGrant.mock.calls[0][1].withGrant).toBe(true);
  });

  it('加载用户失败显示错误条', async () => {
    usersList.mockRejectedValue(new Error('权限不足'));
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelector('.error-bar')?.textContent).toContain('权限不足'));
  });

  it('授权读取失败显示占位', async () => {
    userGrants.mockRejectedValue(new Error('boom'));
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(container.querySelectorAll('.user-row')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.user-row')[0]);
    await waitFor(() => expect(container.textContent).toContain('读取失败'));
  });

  it('关闭按钮关闭', async () => {
    open();
    const { container } = render(createElement(UserDialog));
    await waitFor(() => expect(usersList).toHaveBeenCalled());
    fireEvent.click(btn(container, '关闭')!);
    expect(useApp.getState().usersOpen).toBe(false);
  });
});

describe('DictionaryDialog', () => {
  const open = () => useApp.setState({ dictOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(DictionaryDialog));
    expect(container.querySelector('.dict-modal')).toBeNull();
  });

  it('打开时默认选中当前库', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    const sel = container.querySelector('select') as HTMLSelectElement;
    expect(sel.value).toBe('shop');
  });

  it('两种格式可选', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    const radios = container.querySelectorAll('input[type="radio"]');
    expect(radios).toHaveLength(2);
    fireEvent.click(radios[1]);
    expect((radios[1] as HTMLInputElement).checked).toBe(true);
  });

  it('导出 HTML 调用 dictionaryExport', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(btn(container, '选择位置并导出')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    expect(saveFile.mock.calls[0][0].defaultPath).toBe('shop-数据字典.html');
    await waitFor(() => expect(dictionaryExport).toHaveBeenCalled());
    expect(dictionaryExport.mock.calls[0][2]).toBe('html');
  });

  it('导出 Markdown 用 md 扩展名', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(container.querySelectorAll('input[type="radio"]')[1]);
    fireEvent.click(btn(container, '选择位置并导出')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    expect(saveFile.mock.calls[0][0].defaultPath).toBe('shop-数据字典.md');
  });

  it('取消保存框不导出', async () => {
    saveFile.mockResolvedValue(null);
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(btn(container, '选择位置并导出')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    expect(dictionaryExport).not.toHaveBeenCalled();
  });

  it('导出成功给 toast 并关闭', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(btn(container, '选择位置并导出')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('4.0 KB');
    await waitFor(() => expect(useApp.getState().dictOpen).toBe(false));
  });

  it('导出失败给错误 toast', async () => {
    dictionaryExport.mockRejectedValue(new Error('写盘失败'));
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(btn(container, '选择位置并导出')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('未选库时导出按钮禁用', async () => {
    useApp.setState({ databases: [], session: { session_id: 's', kind: 'mysql', version: '8', database: '' } });
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    expect(btn(container, '选择位置并导出')!.hasAttribute('disabled')).toBe(true);
  });

  it('取消按钮关闭', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(btn(container, '取消')!);
    expect(useApp.getState().dictOpen).toBe(false);
  });

  it('向导第 2 步加载对象，支持全选 / 全不选', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(btn(container, '下一步')!);
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('orders'));
    expect(container.textContent).toContain('users');
    expect(container.textContent).toContain('v_x');
    fireEvent.click(btn(container, '全不选')!);
    expect(container.textContent).toContain('已选 0 / 3');
    fireEvent.click(btn(container, '全选')!);
    expect(container.textContent).toContain('已选 3 / 3');
  });

  it('向导第 5 步生成预览，导出时带上选项', async () => {
    open();
    const { container } = render(createElement(DictionaryDialog));
    await waitFor(() => expect(container.querySelector('.dict-modal')).toBeTruthy());
    fireEvent.click(btn(container, '下一步')!);
    await waitFor(() => expect(container.textContent).toContain('orders'));
    fireEvent.click(btn(container, '下一步')!);
    expect(container.textContent).toContain('标准');
    fireEvent.click(btn(container, '下一步')!);
    expect(container.textContent).toContain('生成目录');
    fireEvent.click(btn(container, '下一步')!);
    await waitFor(() => expect(dictionaryPreview).toHaveBeenCalled());
    expect(container.querySelector('.dict-preview-frame')).toBeTruthy();
    const exportBtn = [...container.querySelectorAll('.dialog-footer button')].find(
      (b) => b.textContent?.trim() === '导出',
    ) as HTMLElement;
    fireEvent.click(exportBtn);
    await waitFor(() => expect(dictionaryExport).toHaveBeenCalled());
    const opts = dictionaryExport.mock.calls[0][4] as {
      tables: string[];
      template: string;
      include_toc: boolean;
    };
    expect(opts.tables).toEqual(['orders', 'users', 'v_x']);
    expect(opts.template).toBe('standard');
    expect(opts.include_toc).toBe(true);
  });
});
