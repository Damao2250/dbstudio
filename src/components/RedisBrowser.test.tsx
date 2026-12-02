import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { redisScan, redisKeyDetail, sqlExec } = vi.hoisted(() => ({
  redisScan: vi.fn(),
  redisKeyDetail: vi.fn(),
  sqlExec: vi.fn(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { ...actual.api, redisScan, redisKeyDetail, sqlExec },
  };
});

import { RedisBrowser } from './RedisBrowser';
import { useApp, type Tab } from '../store/app';
import { useUi } from '../lib/ui';

const mkTab = (over: Partial<Tab> = {}): Tab => ({
  id: 'r1',
  kind: 'redis',
  title: 'Redis · 1',
  sql: '',
  resultSets: [],
  activeSet: 0,
  db: '1',
  connId: 'c1',
  running: false,
  queryId: null,
  status: '',
  error: null,
  ...over,
});

const patchTab = vi.fn((id: string, patch: Partial<Tab>) => {
  useApp.setState((s) => ({
    tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
  }));
});

beforeEach(() => {
  redisScan.mockReset().mockResolvedValue({
    cursor: '0',
    total: 2,
    keys: [
      { name: 'user:1', kind: 'hash' },
      { name: 'queue', kind: 'list' },
    ],
  });
  redisKeyDetail.mockReset().mockResolvedValue({
    key: 'user:1',
    kind: 'hash',
    ttl: 60,
    encoding: 'listpack',
    size: 1,
    entries: [['name', 'alice']],
    truncated: false,
  });
  sqlExec.mockReset().mockResolvedValue(1);
  patchTab.mockClear();
  useUi.setState({ confirmReq: null, promptReq: null, toasts: [] });
  useApp.setState({
    sessions: { c1: { session_id: 's1', kind: 'redis', version: 'Redis 7.2', database: null } },
    activeConnId: 'c1',
    session: { session_id: 's1', kind: 'redis', version: 'Redis 7.2', database: null },
    tabs: [mkTab({ table: 'user:1' })],
    activeTabId: 'r1',
    patchTab,
  });
});

afterEach(cleanup);

describe('RedisBrowser', () => {
  it('扫描键列表并显示类型徽标', async () => {
    const { container } = render(<RedisBrowser tab={mkTab({ table: undefined })} />);
    await waitFor(() => expect(redisScan).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('user'));
    expect(container.textContent).toContain('queue');
    const badges = [...container.querySelectorAll('.redis-key .rk-badge')].map(
      (b) => b.textContent,
    );
    expect(badges).toEqual(['L', 'H']);
    expect(container.textContent).toContain('db1 · 2 / 2 个 key');
  });

  it('按 `:` 多级拆分命名空间', async () => {
    redisScan.mockResolvedValue({
      cursor: '0',
      total: 1,
      keys: [{ name: 'c:Type:MetaSync:user:9771:workflows', kind: 'hash' }],
    });
    const { container } = render(<RedisBrowser tab={mkTab({ table: undefined })} />);
    await waitFor(() => expect(container.textContent).toContain('c'));
    const groups = [...container.querySelectorAll('.redis-key-group')].map((g) => g.textContent);
    // 最后一级没有子命名空间，直接是 key，不再套一层文件夹
    expect(groups).toEqual(['▾c1', '▾Type1', '▾MetaSync1', '▾user1', '▾97711']);
    // 叶子只显示最后一段，完整 key 在 title 里
    const leaf = container.querySelector('.redis-key') as HTMLElement;
    expect(leaf.textContent).toContain('workflows');
    expect(leaf.getAttribute('title')).toContain('c:Type:MetaSync:user:9771:workflows');
  });

  it('按 `:` 前缀分组显示命名空间', async () => {
    redisScan.mockResolvedValue({
      cursor: '0',
      total: 3,
      keys: [
        { name: 'MetaSync:user:1', kind: 'hash' },
        { name: 'MetaSync:user:2', kind: 'hash' },
        { name: 'loose-key', kind: 'string' },
      ],
    });
    const { container } = render(<RedisBrowser tab={mkTab({ table: undefined })} />);
    await waitFor(() => expect(container.textContent).toContain('MetaSync'));
    const group = container.querySelector('.redis-key-group') as HTMLElement;
    expect(group.textContent).toContain('MetaSync');
    expect(group.querySelector('.tree-count')?.textContent).toBe('2');
    // 组内两个 key + 组外一个
    expect(container.querySelectorAll('.redis-key')).toHaveLength(3);
    // 折叠后组内 key 隐藏
    fireEvent.click(group);
    expect(container.querySelectorAll('.redis-key')).toHaveLength(1);
  });

  it('按标签所属连接和库读取键详情', async () => {
    const { container } = render(<RedisBrowser tab={mkTab({ table: 'user:1' })} />);
    await waitFor(() =>
      expect(redisKeyDetail).toHaveBeenCalledWith('s1', '1', 'user:1'),
    );
    await waitFor(() => expect(container.textContent).toContain('listpack'));
    expect(container.textContent).toContain('TTL 1 分 0 秒');
    const input = container.querySelector('.redis-table tbody input') as HTMLInputElement;
    expect(input.value).toBe('alice');
  });

  it('修改 Hash 字段后保存会先切库再 HSET', async () => {
    const { container } = render(<RedisBrowser tab={mkTab({ table: 'user:1' })} />);
    await waitFor(() => {
      const el = container.querySelector('.redis-table tbody input') as HTMLInputElement | null;
      expect(el?.value).toBe('alice');
    });
    const input = container.querySelector('.redis-table tbody input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'bob' } });
    const save = [...container.querySelectorAll('.redis-table td.ops button')].find(
      (b) => b.textContent === '保存',
    ) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(sqlExec).toHaveBeenCalledWith('s1', 'SELECT 1\nHSET "user:1" "name" "bob"'),
    );
  });

  it('点击键列表切换选中的 key', async () => {
    const { container } = render(<RedisBrowser tab={mkTab({ table: 'user:1' })} />);
    await waitFor(() => expect(container.textContent).toContain('queue'));
    const row = [...container.querySelectorAll('.redis-key')].find((r) =>
      r.textContent?.includes('queue'),
    ) as HTMLElement;
    fireEvent.click(row);
    expect(patchTab).toHaveBeenCalledWith('r1', { table: 'queue' });
  });

  it('String 保存时保留 TTL', async () => {
    redisKeyDetail.mockResolvedValue({
      key: 'greeting',
      kind: 'string',
      ttl: 120,
      encoding: 'embstr',
      size: 5,
      entries: [['value', 'hello']],
      truncated: false,
    });
    const { container } = render(<RedisBrowser tab={mkTab({ table: 'greeting' })} />);
    await waitFor(() => expect(container.querySelector('.redis-textarea')).toBeTruthy());
    fireEvent.change(container.querySelector('.redis-textarea')!, { target: { value: 'hi' } });
    const save = [...container.querySelectorAll('.redis-actions button')].find(
      (b) => b.textContent === '保存',
    ) as HTMLButtonElement;
    fireEvent.click(save);
    await waitFor(() =>
      expect(sqlExec).toHaveBeenCalledWith('s1', 'SELECT 1\nSET "greeting" "hi" KEEPTTL'),
    );
  });
});
