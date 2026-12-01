import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 冒烟测试：把每个对话框从「关闭」切到「打开」，确认不会崩。
 *
 * 为什么需要这个：之前 9 个对话框把 useDialogKeys 写在
 * `if (!open) return null` 之后，open 变 true 时 hook 数量变化，
 * React 抛 "Rendered more hooks than during the previous render"，
 * 整棵树被卸载 → 白屏。类型检查和普通单测都发现不了，只有真的
 * 渲染一次才会暴露。
 */

// 所有 IPC 都打桩，避免依赖 Tauri。
// 用 Proxy 兜住 lib/api 的全部具名导出（组件里既有 api.xxx 也有直接 import 的函数）。
vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = () => Promise.resolve([]);
  const stub = new Proxy(
    {},
    {
      get: (_t, k) => (k === 'then' ? undefined : noop),
    },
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

/** 每个对话框：打开它的 store 动作 + 组件 */
async function loadCases() {
  const { useApp } = await import('../store/app');
  const mods = await Promise.all([
    import('../components/BackupDialog'),
    import('../components/ScheduleDialog'),
    import('../components/ImportDialog'),
    import('../components/ServerMonitorDialog'),
    import('../components/DictionaryDialog'),
    import('../components/UserDialog'),
    import('../components/DataSyncDialog'),
    import('../components/QueryBuilderDialog'),
    import('../components/PluginDialog'),
    import('../components/SchemaSyncDialog'),
    import('../components/TransferDialog'),
    import('../components/ShortcutsDialog'),
    import('../components/TableDesigner'),
    import('../components/ExportDialog'),
    import('../components/AdvancedFilterDialog'),
  ]);

  return [
    {
      name: '备份',
      open: () => useApp.getState().setBackupOpen(true),
      close: () => useApp.getState().setBackupOpen(false),
      Comp: mods[0].BackupDialog,
    },
    {
      name: '计划任务',
      open: () => useApp.getState().setScheduleOpen(true),
      close: () => useApp.getState().setScheduleOpen(false),
      Comp: mods[1].ScheduleDialog,
    },
    {
      name: '导入',
      open: () => useApp.getState().setImportOpen(true, { db: 'shop', table: 'orders' }),
      close: () => useApp.getState().setImportOpen(false),
      Comp: mods[2].ImportDialog,
    },
    {
      name: '服务器监控',
      open: () => useApp.getState().setMonitorOpen(true),
      close: () => useApp.getState().setMonitorOpen(false),
      Comp: mods[3].ServerMonitorDialog,
    },
    {
      name: '数据字典',
      open: () => useApp.getState().setDictOpen(true),
      close: () => useApp.getState().setDictOpen(false),
      Comp: mods[4].DictionaryDialog,
    },
    {
      name: '用户管理',
      open: () => useApp.getState().setUsersOpen(true),
      close: () => useApp.getState().setUsersOpen(false),
      Comp: mods[5].UserDialog,
    },
    {
      name: '数据同步',
      open: () => useApp.getState().setDataSyncOpen(true),
      close: () => useApp.getState().setDataSyncOpen(false),
      Comp: mods[6].DataSyncDialog,
    },
    {
      name: '查询生成器',
      open: () => useApp.getState().setQbOpen(true),
      close: () => useApp.getState().setQbOpen(false),
      Comp: mods[7].QueryBuilderDialog,
    },
    {
      name: '插件',
      open: () => useApp.getState().setPluginOpen(true),
      close: () => useApp.getState().setPluginOpen(false),
      Comp: mods[8].PluginDialog,
    },
    {
      name: '结构同步',
      open: () => useApp.getState().setSchemaSyncOpen(true),
      close: () => useApp.getState().setSchemaSyncOpen(false),
      Comp: mods[9].SchemaSyncDialog,
      props: { onClose: () => useApp.getState().setSchemaSyncOpen(false) },
    },
    {
      name: '数据传输',
      open: () => useApp.getState().setTransferOpen(true),
      close: () => useApp.getState().setTransferOpen(false),
      Comp: mods[10].TransferDialog,
      props: { onClose: () => useApp.getState().setTransferOpen(false) },
    },
    {
      name: '快捷键',
      open: () => useApp.getState().setShortcutsOpen(true),
      close: () => useApp.getState().setShortcutsOpen(false),
      Comp: mods[11].ShortcutsDialog,
      props: { onClose: () => useApp.getState().setShortcutsOpen(false) },
    },
    {
      name: '表设计器',
      open: () => {},
      close: () => {},
      Comp: mods[12].TableDesigner,
      props: { db: 'shop', table: 'orders', onClose: () => {} },
    },
    {
      name: '导出',
      open: () => {},
      close: () => {},
      Comp: mods[13].ExportDialog,
      props: { onClose: () => {}, onExport: () => {} },
    },
    {
      name: '高级筛选',
      open: () => {},
      close: () => {},
      Comp: mods[14].AdvancedFilterDialog,
      props: {
        columns: [
          { name: 'id', type_name: 'int', nullable: false },
          { name: 'name', type_name: 'varchar(50)', nullable: true },
        ],
        kind: 'mysql',
        initial: null,
        db: 'shop',
        table: 'orders',
        onApply: () => {},
        onClose: () => {},
      },
    },
  ];
}

describe('对话框冒烟测试（hook 顺序 / 渲染崩溃）', () => {
  let errors: unknown[] = [];
  const origError = console.error;

  beforeEach(async () => {
    errors = [];
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    const { useApp } = await import('../store/app');
    useApp.setState({
      sessions: { c1: SESSION },
      activeConnId: 'c1',
      session: SESSION,
      connections: [
        {
          id: 's1',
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
      databases: ['shop'],
      tablesByDb: { shop: [{ name: 'orders', kind: 'table', rows: 10, comment: null }] },
      tabs: [],
      activeTabId: null,
      error: null,
    });
  });

  afterEach(() => {
    console.error = origError;
    cleanup();
  });

  it('每个对话框都能从「关闭」切到「打开」而不崩', async () => {
    const cases = await loadCases();
    for (const c of cases) {
      // 先渲染关闭态
      const el = () => createElement(c.Comp as never, (c.props ?? {}) as never);
      const { rerender } = render(el());
      // 再切到打开态 —— 这一步会暴露 hook 顺序问题
      c.open();
      expect(() => rerender(el()), `${c.name} 打开时崩溃`).not.toThrow();
      c.close();
      expect(() => rerender(el()), `${c.name} 关闭时崩溃`).not.toThrow();
      cleanup();
    }
  });

  it('反复开关 3 次不崩（hook 数量必须稳定）', async () => {
    const cases = await loadCases();
    for (const c of cases) {
      const el = () => createElement(c.Comp as never, (c.props ?? {}) as never);
      const { rerender } = render(el());
      for (let i = 0; i < 3; i++) {
        c.open();
        expect(() => rerender(el()), `${c.name} 第 ${i + 1} 次打开崩溃`).not.toThrow();
        c.close();
        expect(() => rerender(el()), `${c.name} 第 ${i + 1} 次关闭崩溃`).not.toThrow();
      }
      cleanup();
    }
  });
});
