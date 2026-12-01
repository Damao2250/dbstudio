import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../lib/api';
import { useApp } from '../store/app';
import { MongoQueryBuilderDialog } from './MongoQueryBuilderDialog';

vi.mock('../lib/api', () => ({
  api: {
    metaDatabases: vi.fn(),
    metaTables: vi.fn(),
  },
}));

const metaDatabases = vi.mocked(api.metaDatabases);
const metaTables = vi.mocked(api.metaTables);

beforeEach(() => {
  metaDatabases.mockReset().mockResolvedValue(['shop']);
  metaTables.mockReset().mockResolvedValue([
    { name: 'users', kind: 'table', rows: null, comment: null },
    { name: 'orders', kind: 'table', rows: null, comment: null },
  ]);
  useApp.setState({
    mongoQbOpen: true,
    session: { session_id: 's1', kind: 'mongodb', version: 'MongoDB 7', database: 'shop' },
    sessions: {
      c1: { session_id: 's1', kind: 'mongodb', version: 'MongoDB 7', database: 'shop' },
    },
    activeConnId: 'c1',
    tabs: [
      {
        id: 't1',
        kind: 'data',
        title: 'shop.users',
        sql: '',
        resultSets: [],
        activeSet: 0,
        db: 'shop',
        table: 'users',
        running: false,
        queryId: null,
        status: '',
        error: null,
      },
    ],
    activeTabId: 't1',
    openQueryTab: vi.fn(),
  });
});

afterEach(cleanup);

describe('MongoQueryBuilderDialog', () => {
  it('生成 find 命令并打开查询标签', async () => {
    const { container } = render(<MongoQueryBuilderDialog />);
    await waitFor(() => expect(metaTables).toHaveBeenCalledWith('s1', 'shop'));

    const selects = container.querySelectorAll('select');
    fireEvent.change(selects[1], { target: { value: 'users' } });
    const textareas = container.querySelectorAll('textarea');
    fireEvent.change(textareas[0], {
      target: { value: '{ "age": { "$gt": 18 } }' },
    });

    const open = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('在查询编辑器打开'),
    ) as HTMLButtonElement;
    fireEvent.click(open);

    const spy = useApp.getState().openQueryTab as unknown as ReturnType<typeof vi.fn>;
    expect(spy).toHaveBeenCalled();
    const sql = String(spy.mock.calls[0][0]);
    expect(sql).toContain('"find": "users"');
    expect(sql).toContain('"$gt": 18');
  });

  it('Aggregate 模式可添加阶段并生成 pipeline', async () => {
    const { container } = render(<MongoQueryBuilderDialog />);
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    const selects = container.querySelectorAll('select');
    fireEvent.change(selects[1], { target: { value: 'orders' } });

    const agg = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Aggregate',
    ) as HTMLButtonElement;
    fireEvent.click(agg);
    const match = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '$match',
    ) as HTMLButtonElement;
    fireEvent.click(match);

    expect(container.textContent).toContain('阶段 1');
    expect(container.textContent).toContain('"aggregate": "orders"');
    expect(container.textContent).toContain('"$match"');
  });

  it('非 MongoDB 连接给出提示', () => {
    useApp.setState({
      session: { session_id: 's1', kind: 'mysql', version: '8.0', database: 'shop' },
    });
    const { container } = render(<MongoQueryBuilderDialog />);
    expect(container.textContent).toContain('当前连接不是 MongoDB');
  });
});
