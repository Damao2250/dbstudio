import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * BackupDialog 补充：进度事件 / 取消 / 全选切换 / 还原选项。
 */

const { openFile, saveFile, metaTables, backupStart, restoreStart, backupCancel } = vi.hoisted(
  () => ({
    openFile: vi.fn(),
    saveFile: vi.fn(),
    metaTables: vi.fn(),
    backupStart: vi.fn(),
    restoreStart: vi.fn(),
    backupCancel: vi.fn(),
  }),
);

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...a: unknown[]) => openFile(...a),
  save: (...a: unknown[]) => saveFile(...a),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const overrides: Record<string, unknown> = {
    metaTables,
    backupStart,
    restoreStart,
    backupCancel,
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

import { BackupDialog } from './BackupDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as
    | HTMLElement
    | undefined;

beforeEach(() => {
  openFile.mockReset().mockResolvedValue('/tmp/in.sql');
  saveFile.mockReset().mockResolvedValue('/tmp/out.sql');
  metaTables.mockReset().mockResolvedValue([
    { name: 'orders', kind: 'table', rows: 10, comment: null },
    { name: 'users', kind: 'table', rows: 5, comment: null },
  ]);
  backupStart.mockReset().mockResolvedValue(undefined);
  restoreStart.mockReset().mockResolvedValue(undefined);
  backupCancel.mockReset().mockResolvedValue(undefined);
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    session: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    databases: ['shop', 'other'],
    tabs: [],
    activeTabId: null,
    backupOpen: true,
  });
});

afterEach(cleanup);

async function ready(container: HTMLElement) {
  await waitFor(() => expect(container.querySelectorAll('.table-pick-item').length).toBe(2));
  fireEvent.click(btn(container, '浏览…')!);
  await waitFor(() => expect(saveFile).toHaveBeenCalled());
}

describe('备份进度', () => {
  it('log / progress / done 事件写入界面', async () => {
    backupStart.mockImplementation(
      async (
        _s: string,
        _d: string,
        _p: string,
        _o: unknown,
        onEvent: (e: unknown) => void,
      ) => {
        onEvent({ event: 'log', message: '开始备份 shop' });
        onEvent({ event: 'progress', table: 'orders', rows: 10 });
        onEvent({ event: 'progress', table: 'orders', rows: 20 });
        onEvent({ event: 'progress', table: 'users', rows: 5 });
        onEvent({ event: 'done', rows: 25, bytes: 2048 });
      },
    );
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(container.textContent).toContain('开始备份 shop'));
    await waitFor(() => expect(container.textContent).toContain('完成'));
    // 同一张表的进度行被替换而不是追加
    expect(container.textContent).toContain('orders: 20 行');
    expect(container.textContent).not.toContain('orders: 10 行');
    expect(container.textContent).toContain('users: 5 行');
  });

  it('done 显示 KB 单位', async () => {
    backupStart.mockImplementation(
      async (_s: string, _d: string, _p: string, _o: unknown, onEvent: (e: unknown) => void) => {
        onEvent({ event: 'done', rows: 1, bytes: 2048 });
      },
    );
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(container.textContent).toContain('2.0 KB'));
  });

  it('done 显示 MB 单位', async () => {
    backupStart.mockImplementation(
      async (_s: string, _d: string, _p: string, _o: unknown, onEvent: (e: unknown) => void) => {
        onEvent({ event: 'done', rows: 1, bytes: 3 * 1024 * 1024 });
      },
    );
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(container.textContent).toContain('3.0 MB'));
  });

  it('done 显示 B 单位', async () => {
    backupStart.mockImplementation(
      async (_s: string, _d: string, _p: string, _o: unknown, onEvent: (e: unknown) => void) => {
        onEvent({ event: 'done', rows: 1, bytes: 512 });
      },
    );
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(container.textContent).toContain('512 B'));
  });

  it('error 事件写红色日志', async () => {
    backupStart.mockImplementation(
      async (_s: string, _d: string, _p: string, _o: unknown, onEvent: (e: unknown) => void) => {
        onEvent({ event: 'error', message: '表被锁' });
      },
    );
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(container.textContent).toContain('表被锁'));
    expect(container.querySelector('.backup-log .err')).toBeTruthy();
  });

  it('运行中显示取消按钮，点击调用 backupCancel', async () => {
    let finish: () => void = () => {};
    backupStart.mockImplementation(
      () => new Promise<void>((r) => (finish = r)),
    );
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(btn(container, '取消')).toBeTruthy());
    fireEvent.click(btn(container, '取消')!);
    await waitFor(() => expect(backupCancel).toHaveBeenCalled());
    expect(container.textContent).toContain('正在取消');
    finish();
  });
});

describe('表选择', () => {
  it('全选 / 全不选切换', async () => {
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(container.querySelectorAll('.table-pick-item').length).toBe(2));
    const link = container.querySelector('.link-btn') as HTMLElement;
    expect(link.textContent).toBe('全不选');
    fireEvent.click(link);
    expect(link.textContent).toBe('全选');
    fireEvent.click(link);
    expect(link.textContent).toBe('全不选');
  });

  it('取消全部表后开始备份给提示', async () => {
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(container.querySelector('.link-btn')!);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('至少选择');
  });

  it('只备份部分表时传 tables 数组', async () => {
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(container.querySelectorAll('.table-pick-item input')[1]);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(backupStart).toHaveBeenCalled());
    expect(backupStart.mock.calls[0][3].tables).toEqual(['orders']);
  });

  it('全选时 tables 传 null（表示全部）', async () => {
    const { container } = render(createElement(BackupDialog));
    await ready(container);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(backupStart).toHaveBeenCalled());
    expect(backupStart.mock.calls[0][3].tables).toBeNull();
  });

  it('gzip 勾选影响默认文件名', async () => {
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(container.querySelectorAll('.table-pick-item').length).toBe(2));
    const boxes = container.querySelectorAll('.check-row input[type="checkbox"]');
    fireEvent.click(boxes[2]);
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    expect(saveFile.mock.calls[0][0].defaultPath).toContain('.gz');
  });

  it('切换数据库重新拉表', async () => {
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    const n = metaTables.mock.calls.length;
    fireEvent.change(container.querySelector('.backup-body select')!, {
      target: { value: 'other' },
    });
    await waitFor(() => expect(metaTables.mock.calls.length).toBeGreaterThan(n));
  });

  it('拉表失败显示无表', async () => {
    metaTables.mockRejectedValue(new Error('boom'));
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(container.textContent).toContain('（无表）'));
  });
});

describe('还原模式', () => {
  it('切到还原隐藏数据库和表选择', async () => {
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '还原')!);
    expect(container.querySelector('.table-picker')).toBeNull();
    expect(container.textContent).toContain('出错后继续执行');
  });

  it('还原模式浏览用 open 而不是 save', async () => {
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '还原')!);
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('还原进度显示执行语句数', async () => {
    restoreStart.mockImplementation(
      async (_s: string, _p: string, _o: unknown, onEvent: (e: unknown) => void) => {
        onEvent({ event: 'log', message: '执行 CREATE TABLE' });
        onEvent({ event: 'done', rows: 12, bytes: 0 });
      },
    );
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '还原')!);
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始还原')!);
    await waitFor(() => expect(container.textContent).toContain('执行 12 条语句'));
  });

  it('还原失败写错误日志', async () => {
    restoreStart.mockRejectedValue(new Error('文件损坏'));
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '还原')!);
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始还原')!);
    await waitFor(() => expect(container.textContent).toContain('文件损坏'));
  });

  it('还原模式不需要选数据库', async () => {
    useApp.setState({ databases: [] });
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '还原')!);
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始还原')!);
    await waitFor(() => expect(restoreStart).toHaveBeenCalled());
  });
});

describe('边界', () => {
  it('未连接时点开始给提示', async () => {
    useApp.setState({ session: null });
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(container.querySelector('.backup-modal')).toBeTruthy());
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('连接'));
  });

  it('遮罩点击关闭', async () => {
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.mouseDown(container.querySelector('.dialog-overlay')!);
    expect(useApp.getState().backupOpen).toBe(false);
  });

  it('关闭图标关闭', async () => {
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(container.querySelector('.dialog-header .icon-btn')!);
    expect(useApp.getState().backupOpen).toBe(false);
  });

  it('重新打开时清空日志', async () => {
    const { container, unmount } = render(createElement(BackupDialog));
    await ready(container);
    backupStart.mockImplementation(
      async (_s: string, _d: string, _p: string, _o: unknown, onEvent: (e: unknown) => void) => {
        onEvent({ event: 'log', message: '旧日志' });
      },
    );
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(container.textContent).toContain('旧日志'));
    unmount();
    useApp.setState({ backupOpen: false });
    useApp.setState({ backupOpen: true });
    const { container: c2 } = render(createElement(BackupDialog));
    await waitFor(() => expect(c2.querySelector('.backup-modal')).toBeTruthy());
    expect(c2.textContent).not.toContain('旧日志');
  });
});
