import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

const { commandMonitorList, commandMonitorClear, writeText } = vi.hoisted(() => ({
  commandMonitorList: vi.fn(),
  commandMonitorClear: vi.fn(),
  writeText: vi.fn((_t: string) => Promise.resolve()),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    api: {
      ...(actual.api as Record<string, unknown>),
      commandMonitorList,
      commandMonitorClear,
    },
  };
});

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (t: string) => writeText(t),
}));

import { CommandMonitorDialog } from './CommandMonitorDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import type { CommandEntry } from '../lib/types';

const entry = (over: Partial<CommandEntry> = {}): CommandEntry => ({
  id: 1,
  connection_id: 'c1',
  sql: 'SELECT * FROM orders',
  started_at: new Date('2026-11-28T10:12:00').getTime(),
  duration_ms: 12,
  rows: 3,
  affected: 0,
  success: true,
  error: null,
  source: 'query',
  ...over,
});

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

beforeEach(() => {
  commandMonitorList.mockReset().mockResolvedValue([entry()]);
  commandMonitorClear.mockReset().mockResolvedValue(undefined);
  writeText.mockClear();
  useApp.setState({
    commandMonitorOpen: true,
    connections: [CONN],
    tabs: [],
    activeTabId: null,
  });
  useUi.setState({ toasts: [] });
});

afterEach(cleanup);

describe('命令监控', () => {
  it('加载并显示执行记录', async () => {
    const { container } = render(createElement(CommandMonitorDialog));
    await waitFor(() => expect(commandMonitorList).toHaveBeenCalled());
    expect(container.textContent).toContain('本地 MySQL');
    expect(container.textContent).toContain('SELECT * FROM orders');
    expect(container.textContent).toContain('12 ms');
    expect(container.textContent).toContain('成功');
  });

  it('过滤 SQL / 连接 / 错误', async () => {
    commandMonitorList.mockResolvedValue([
      entry({ id: 1, sql: 'SELECT 1' }),
      entry({ id: 2, sql: 'UPDATE users SET x=1', success: false, error: 'boom' }),
    ]);
    const { container } = render(createElement(CommandMonitorDialog));
    await waitFor(() => expect(container.textContent).toContain('SELECT 1'));
    const input = container.querySelector('.monitor-filter') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'boom' } });
    expect(container.textContent).toContain('UPDATE users');
    expect(container.textContent).not.toContain('SELECT 1');
  });

  it('重跑会打开查询标签并关闭监控', async () => {
    const { container } = render(createElement(CommandMonitorDialog));
    await waitFor(() => expect(container.textContent).toContain('SELECT * FROM orders'));
    const rerun = container.querySelectorAll('.cmdmon-actions button')[1] as HTMLElement;
    fireEvent.click(rerun);
    const st = useApp.getState();
    expect(st.tabs).toHaveLength(1);
    expect(st.tabs[0].sql).toBe('SELECT * FROM orders');
    expect(st.commandMonitorOpen).toBe(false);
  });

  it('清空后显示空状态', async () => {
    const { container } = render(createElement(CommandMonitorDialog));
    await waitFor(() => expect(container.textContent).toContain('SELECT * FROM orders'));
    const clear = [...container.querySelectorAll('.monitor-toolbar button')].find((b) =>
      b.textContent?.includes('清空'),
    ) as HTMLElement;
    fireEvent.click(clear);
    await waitFor(() => expect(commandMonitorClear).toHaveBeenCalled());
    expect(container.textContent).toContain('还没有执行记录');
  });

  it('复制 SQL 走 clipboard 插件', async () => {
    const { container } = render(createElement(CommandMonitorDialog));
    await waitFor(() => expect(container.textContent).toContain('SELECT * FROM orders'));
    const copy = container.querySelectorAll('.cmdmon-actions button')[0] as HTMLElement;
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('SELECT * FROM orders'));
  });
});
