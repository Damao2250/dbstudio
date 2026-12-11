import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 数据同步执行 / 表设计器索引编辑 / 计划任务内容勾选 的补充覆盖。
 */

const {
  saveFile,
  metaDatabases,
  metaTables,
  metaColumns,
  metaIndexes,
  tablePreviewAlter,
  tablePreviewCreate,
  sqlExec,
  dataSyncKeyCandidates,
  dataSyncPlan,
  dataSyncApply,
  taskList,
  taskSave,
  taskDelete,
  taskRunNow,
} = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    saveFile: f(),
    metaDatabases: f(),
    metaTables: f(),
    metaColumns: f(),
    metaIndexes: f(),
    tablePreviewAlter: f(),
    tablePreviewCreate: f(),
    sqlExec: f(),
    dataSyncKeyCandidates: f(),
    dataSyncPlan: f(),
    dataSyncApply: f(),
    taskList: f(),
    taskSave: f(),
    taskDelete: f(),
    taskRunNow: f(),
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
    metaIndexes,
    tablePreviewAlter,
    tablePreviewCreate,
    sqlExec,
    dataSyncKeyCandidates,
    dataSyncPlan,
    dataSyncApply,
    taskList,
    taskSave,
    taskDelete,
    taskRunNow,
  };
  return {
    ...actual,
    ...overrides,
    api: new Proxy(
      {},
      { get: (_t, k) => (typeof k === 'string' && k in overrides ? overrides[k] : () => Promise.resolve(null)) },
    ),
  };
});

import { DataSyncDialog } from './DataSyncDialog';
import { TableDesigner } from './TableDesigner';
import { ScheduleDialog } from './ScheduleDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import type { Task } from '../lib/types';

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as
    | HTMLElement
    | undefined;

const TASK: Task = {
  id: 't1',
  name: '每日备份',
  kind: 'backup',
  connection_id: 'c1',
  database: 'shop',
  cron: '0 3 * * *',
  enabled: true,
  output_path: 'D:/b.sql',
  include_structure: true,
  include_data: true,
  compress: false,
  tables: [],
  sql: '',
  last_run: null,
  last_status: null,
  last_message: null,
};

beforeEach(() => {
  saveFile.mockReset().mockResolvedValue('/tmp/x.sql');
  metaDatabases.mockReset().mockResolvedValue(['shop']);
  metaTables.mockReset().mockResolvedValue([
    { name: 'orders', kind: 'table', rows: 10, comment: null },
  ]);
  metaColumns.mockReset().mockResolvedValue([
    { name: 'id', type_name: 'int', nullable: false, key: 'PRI', default: null, extra: 'auto_increment', comment: '主键' },
    { name: 'name', type_name: 'varchar(50)', nullable: true, key: '', default: null, extra: '', comment: null },
  ]);
  metaIndexes.mockReset().mockResolvedValue([
    { name: 'PRIMARY', columns: ['id'], unique: true, primary: true },
    { name: 'idx_name', columns: ['name'], unique: false, primary: false },
  ]);
  tablePreviewAlter.mockReset().mockResolvedValue(['ALTER TABLE `orders` ADD INDEX `i` (`name`)']);
  tablePreviewCreate.mockReset().mockResolvedValue(['CREATE TABLE `t` (`id` int)']);
  sqlExec.mockReset().mockResolvedValue(undefined);
  dataSyncKeyCandidates.mockReset().mockResolvedValue(['id']);
  dataSyncPlan.mockReset().mockResolvedValue({
    plan_id: 'p1',
    plan: {
      inserts: 1,
      updates: 0,
      deletes: 0,
      unchanged: 0,
      source_rows: 1,
      target_rows: 0,
      warnings: [],
      update_samples: [],
      insert_samples: [{ key: 'id=1' }],
      delete_samples: [],
    },
  });
  dataSyncApply.mockReset().mockResolvedValue({ inserted: 1, updated: 0, deleted: 0 });
  taskList.mockReset().mockResolvedValue([TASK]);
  taskSave.mockReset().mockResolvedValue(TASK);
  taskDelete.mockReset().mockResolvedValue(undefined);
  taskRunNow.mockReset().mockResolvedValue({ ok: true, message: 'ok' });
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    sessions: { c1: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    session: { session_id: 'c1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    connections: [
      {
        id: 'c1',
        name: '本地',
        kind: 'mysql',
        host: 'h',
        port: 3306,
        username: 'u',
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
    tabs: [],
    activeTabId: null,
    dataSyncOpen: false,
    scheduleOpen: false,
  } as never);
});

afterEach(cleanup);

async function setupSync(container: HTMLElement) {
  await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
  const src = container.querySelectorAll('.dsync-side')[0].querySelectorAll('select');
  fireEvent.change(src[0], { target: { value: 'shop' } });
  await waitFor(() =>
    expect([...src[1].querySelectorAll('option')].some((o) => o.textContent === 'orders')).toBe(
      true,
    ),
  );
  fireEvent.change(src[1], { target: { value: 'orders' } });
  await waitFor(() => expect(dataSyncKeyCandidates).toHaveBeenCalled());
  const tgt = container.querySelectorAll('.dsync-side')[1].querySelectorAll('select');
  fireEvent.change(tgt[1], { target: { value: 'shop' } });
  await waitFor(() =>
    expect([...tgt[2].querySelectorAll('option')].some((o) => o.textContent === 'orders')).toBe(
      true,
    ),
  );
  fireEvent.change(tgt[2], { target: { value: 'orders' } });
  await waitFor(() => expect(btn(container, '比对')!.hasAttribute('disabled')).toBe(false));
}

describe('DataSyncDialog 执行', () => {
  it('比对后执行同步写日志', async () => {
    useApp.setState({ dataSyncOpen: true });
    const { container } = render(createElement(DataSyncDialog));
    await setupSync(container);
    fireEvent.click(btn(container, '比对')!);
    await waitFor(() => expect(container.querySelector('.dsync-summary')).toBeTruthy());
    fireEvent.click(btn(container, '执行同步')!);
    await waitFor(() => expect(dataSyncApply).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('插入 1 行'));
  });

  it('执行失败写错误日志', async () => {
    dataSyncApply.mockRejectedValue(new Error('主键冲突'));
    useApp.setState({ dataSyncOpen: true });
    const { container } = render(createElement(DataSyncDialog));
    await setupSync(container);
    fireEvent.click(btn(container, '比对')!);
    await waitFor(() => expect(container.querySelector('.dsync-summary')).toBeTruthy());
    fireEvent.click(btn(container, '执行同步')!);
    await waitFor(() => expect(container.textContent).toContain('主键冲突'));
  });

  it('取消主键后比对按钮禁用', async () => {
    useApp.setState({ dataSyncOpen: true });
    const { container } = render(createElement(DataSyncDialog));
    await setupSync(container);
    const keyBox = [...container.querySelectorAll('.check-row input[type="checkbox"]')].find((b) =>
      b.closest('label')?.textContent?.includes('id'),
    )!;
    fireEvent.click(keyBox);
    await waitFor(() => expect(btn(container, '比对')!.hasAttribute('disabled')).toBe(true));
  });

  it('勾选删除动作后 danger 样式', async () => {
    useApp.setState({ dataSyncOpen: true });
    const { container } = render(createElement(DataSyncDialog));
    await setupSync(container);
    const del = [...container.querySelectorAll('.check-row input[type="checkbox"]')].find((b) =>
      b.closest('label')?.textContent?.includes('删除目标端独有行'),
    )!;
    fireEvent.click(del);
    expect(del.closest('label')!.className).toContain('danger-label');
  });

  it('关闭插入 / 更新动作', async () => {
    useApp.setState({ dataSyncOpen: true });
    const { container } = render(createElement(DataSyncDialog));
    await setupSync(container);
    const boxes = [...container.querySelectorAll('.check-row input[type="checkbox"]')];
    const ins = boxes.find((b) => b.closest('label')?.textContent?.includes('插入新行'))!;
    const upd = boxes.find((b) => b.closest('label')?.textContent?.includes('更新差异行'))!;
    fireEvent.click(ins);
    fireEvent.click(upd);
    fireEvent.click(btn(container, '比对')!);
    await waitFor(() => expect(dataSyncPlan).toHaveBeenCalled());
    expect(dataSyncPlan.mock.calls[0][0].options.doInsert).toBe(false);
    expect(dataSyncPlan.mock.calls[0][0].options.doUpdate).toBe(false);
  });

  it('切换目标连接重新拉库', async () => {
    const conn = (useApp.getState().connections as unknown[])[0] as Record<string, unknown>;
    useApp.setState({
      dataSyncOpen: true,
      connections: [conn, { ...conn, id: 'c2', name: '另一个库' }] as never,
    });
    const { container } = render(createElement(DataSyncDialog));
    await setupSync(container);
    const n = metaDatabases.mock.calls.length;
    const tgt = container.querySelectorAll('.dsync-side')[1].querySelectorAll('select');
    fireEvent.change(tgt[0], { target: { value: 'c2' } });
    await waitFor(() => expect(metaDatabases.mock.calls.length).toBeGreaterThan(n));
  });

  it('遮罩点击关闭', async () => {
    useApp.setState({ dataSyncOpen: true });
    const { container } = render(createElement(DataSyncDialog));
    await waitFor(() => expect(metaDatabases).toHaveBeenCalled());
    fireEvent.mouseDown(container.querySelector('.dialog-overlay')!);
    expect(useApp.getState().dataSyncOpen).toBe(false);
  });
});

describe('TableDesigner 索引与列编辑', () => {
  it('索引唯一勾选切换', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelector('.designer-idx')).toBeTruthy());
    const boxes = container.querySelectorAll('.designer-idx input[type="checkbox"]');
    fireEvent.click(boxes[1]);
    expect((boxes[1] as HTMLInputElement).checked).toBe(true);
  });

  it('索引名可编辑', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelector('.designer-idx')).toBeTruthy());
    const nameInput = container.querySelector('.designer-idx input') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'idx_new' } });
    expect(nameInput.value).toBe('idx_new');
  });

  it('列非空 / 主键 / 自增勾选', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    const boxes = container.querySelectorAll('.designer-cols .designer-row input[type="checkbox"]');
    // 第一行：非空 / 主键 / 自增
    expect((boxes[0] as HTMLInputElement).checked).toBe(true); // id NOT NULL
    expect((boxes[1] as HTMLInputElement).checked).toBe(true); // id PRI
    expect((boxes[2] as HTMLInputElement).checked).toBe(true); // id auto_increment
    fireEvent.click(boxes[0]);
    expect((boxes[0] as HTMLInputElement).checked).toBe(false);
  });

  it('列默认值和注释可编辑', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    const inputs = container.querySelectorAll('.designer-cols .designer-row input:not([type])');
    fireEvent.change(inputs[3], { target: { value: '0' } });
    fireEvent.change(inputs[4], { target: { value: '备注' } });
    expect((inputs[3] as HTMLInputElement).value).toBe('0');
    expect((inputs[4] as HTMLInputElement).value).toBe('备注');
  });

  it('列类型可编辑', async () => {
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    const inputs = container.querySelectorAll('.designer-cols .designer-row input:not([type])');
    fireEvent.change(inputs[1], { target: { value: 'BIGINT' } });
    expect((inputs[1] as HTMLInputElement).value).toBe('BIGINT');
  });

  it('新建表预览调用 tablePreviewCreate', async () => {
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 'newtbl' } });
    fireEvent.click(btn(container, '预览 SQL')!);
    await waitFor(() => expect(tablePreviewCreate).toHaveBeenCalled());
  });

  it('设计已有表预览调用 tablePreviewAlter', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    fireEvent.click(btn(container, '预览 SQL')!);
    await waitFor(() => expect(tablePreviewAlter).toHaveBeenCalled());
    // 参数：sessionId, db, table, desired, original
    expect(tablePreviewAlter.mock.calls[0].length).toBe(5);
  });

  it('遮罩点击关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose }));
    fireEvent.click(container.querySelector('.dialog-overlay')!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ScheduleDialog 内容勾选', () => {
  const openSched = () => useApp.setState({ scheduleOpen: true });

  it('表结构 / 数据 / gzip 勾选写入任务', async () => {
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(btn(container, '新建')!);
    const pathInput = [...container.querySelectorAll('.schedule-body input')].find((i) =>
      (i as HTMLInputElement).placeholder?.includes('backup'),
    )!;
    fireEvent.change(pathInput, { target: { value: 'D:/b.sql' } });
    const boxes = container.querySelectorAll('.schedule-body .check-row input[type="checkbox"]');
    // 表结构 / 数据 / gzip
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[2]);
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(taskSave).toHaveBeenCalled());
    expect(taskSave.mock.calls[0][0].include_structure).toBe(false);
    expect(taskSave.mock.calls[0][0].compress).toBe(true);
  });

  it('启用勾选写入任务', async () => {
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(btn(container, '新建')!);
    const pathInput = [...container.querySelectorAll('.schedule-body input')].find((i) =>
      (i as HTMLInputElement).placeholder?.includes('backup'),
    )!;
    fireEvent.change(pathInput, { target: { value: 'D:/b.sql' } });
    const boxes = [...container.querySelectorAll('.schedule-body input[type="checkbox"]')];
    const enabled = boxes[boxes.length - 1];
    fireEvent.click(enabled);
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(taskSave).toHaveBeenCalled());
    expect(taskSave.mock.calls[0][0].enabled).toBe(false);
  });

  it('数据库 datalist 含当前库', async () => {
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(btn(container, '新建')!);
    const opts = [...container.querySelectorAll('#sched-dbs option')].map(
      (o) => (o as HTMLOptionElement).value,
    );
    expect(opts).toContain('shop');
  });

  it('保存失败给错误 toast', async () => {
    taskSave.mockRejectedValue(new Error('写盘失败'));
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(btn(container, '新建')!);
    const pathInput = [...container.querySelectorAll('.schedule-body input')].find((i) =>
      (i as HTMLInputElement).placeholder?.includes('backup'),
    )!;
    fireEvent.change(pathInput, { target: { value: 'D:/b.sql' } });
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('写盘失败');
  });

  it('立即执行异常给错误 toast', async () => {
    taskRunNow.mockRejectedValue(new Error('连接断开'));
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(btn(container, '立即执行')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('连接断开'));
  });

  it('删除失败给错误 toast（不能变成未处理拒绝）', async () => {
    taskDelete.mockRejectedValue(new Error('boom'));
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(btn(container, '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('启停失败给错误 toast', async () => {
    taskSave.mockRejectedValue(new Error('写盘失败'));
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(container.querySelector('.task-row input[type="checkbox"]')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('任务列表加载失败显示空', async () => {
    taskList.mockRejectedValue(new Error('boom'));
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.textContent).toContain('还没有计划任务'));
  });

  it('遮罩点击关闭', async () => {
    openSched();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.mouseDown(container.querySelector('.dialog-overlay')!);
    expect(useApp.getState().scheduleOpen).toBe(false);
  });
});
