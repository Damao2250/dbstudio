import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * QueryBuilderDialog 深度测试：多表连接 / 列选择 / 条件 / 排序。
 */

const { metaDatabases, metaTables, metaColumns } = vi.hoisted(() => ({
  metaDatabases: vi.fn(),
  metaTables: vi.fn(),
  metaColumns: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.resolve(null),
  save: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const overrides: Record<string, unknown> = { metaDatabases, metaTables, metaColumns };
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

import { QueryBuilderDialog } from './QueryBuilderDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLElement
    | undefined;

const sqlText = (c: HTMLElement) => c.querySelector('.qb-preview')?.textContent ?? '';

beforeEach(() => {
  metaDatabases.mockReset().mockResolvedValue(['shop', 'other']);
  metaTables.mockReset().mockResolvedValue([
    { name: 'orders', kind: 'table', rows: 10, comment: null },
    { name: 'users', kind: 'table', rows: 5, comment: null },
    { name: 'v_x', kind: 'view', rows: 0, comment: null },
  ]);
  metaColumns.mockReset().mockImplementation(async (_sid: string, _db: string, t: string) => {
    if (t === 'orders') {
      return [
        { name: 'id', type_name: 'int', nullable: false, key: 'PRI', default: null, extra: '', comment: null },
        { name: 'user_id', type_name: 'int', nullable: true, key: '', default: null, extra: '', comment: null },
        { name: 'amount', type_name: 'int', nullable: true, key: '', default: null, extra: '', comment: null },
      ];
    }
    return [
      { name: 'id', type_name: 'int', nullable: false, key: 'PRI', default: null, extra: '', comment: null },
      { name: 'name', type_name: 'varchar(50)', nullable: true, key: '', default: null, extra: '', comment: null },
    ];
  });
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    session: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    connections: [],
    databases: ['shop', 'other'],
    tabs: [],
    activeTabId: null,
    qbOpen: true,
    openQueryTab: vi.fn(),
  } as never);
});

afterEach(cleanup);

async function pickTable(container: HTMLElement, name: string) {
  await waitFor(() => expect(container.querySelectorAll('.qb-table-item').length).toBe(2));
  const item = [...container.querySelectorAll('.qb-table-item')].find((l) =>
    l.textContent?.includes(name),
  )!;
  fireEvent.click(item.querySelector('input')!);
  await waitFor(() => expect(container.querySelector('.qb-picked-table')).toBeTruthy());
}

describe('表与列', () => {
  it('勾选表后显示列清单', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
  });

  it('勾选列后 SQL 只含该列', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    fireEvent.click(container.querySelectorAll('.qb-col-item input')[2]);
    await waitFor(() => expect(sqlText(container)).toContain('amount'));
    expect(sqlText(container)).not.toContain('user_id');
  });

  it('取消勾选列后回到 SELECT *', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    const cb = container.querySelectorAll('.qb-col-item input')[2];
    fireEvent.click(cb);
    await waitFor(() => expect(sqlText(container)).toContain('amount'));
    fireEvent.click(cb);
    await waitFor(() => expect(sqlText(container)).toContain('*'));
  });

  it('别名写入 SQL', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    fireEvent.change(container.querySelector('.qb-alias')!, { target: { value: 'o' } });
    await waitFor(() => expect(sqlText(container)).toContain('o'));
  });

  it('移除表按钮清空', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    fireEvent.click(container.querySelector('.qb-picked-head .icon-btn')!);
    await waitFor(() => expect(sqlText(container)).toContain('选择表'));
  });

  it('列加载失败时显示读取中', async () => {
    metaColumns.mockRejectedValue(new Error('boom'));
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.textContent).toContain('读取中'));
  });
});

describe('多表连接', () => {
  it('选两张表后自动推断连接', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    await pickTable(container, 'users');
    await waitFor(() => expect(container.querySelector('.qb-join-row')).toBeTruthy());
    expect(sqlText(container)).toContain('JOIN');
  });

  it('单表时提示需两张表', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    expect(container.textContent).toContain('选两张以上表后可配置');
  });

  it('手动添加连接', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    await pickTable(container, 'users');
    await waitFor(() => expect(container.querySelector('.qb-join-row')).toBeTruthy());
    const before = container.querySelectorAll('.qb-join-row').length;
    fireEvent.click(btn(container, '+ 添加连接')!);
    expect(container.querySelectorAll('.qb-join-row').length).toBe(before + 1);
  });

  it('切换连接类型 LEFT / RIGHT', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    await pickTable(container, 'users');
    await waitFor(() => expect(container.querySelector('.qb-join-row')).toBeTruthy());
    const typeSel = container.querySelector('.qb-join-row select') as HTMLSelectElement;
    fireEvent.change(typeSel, { target: { value: 'RIGHT' } });
    await waitFor(() => expect(sqlText(container)).toContain('RIGHT JOIN'));
  });

  it('删除连接', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    await pickTable(container, 'users');
    await waitFor(() => expect(container.querySelector('.qb-join-row')).toBeTruthy());
    fireEvent.click(container.querySelector('.qb-join-row .icon-btn')!);
    expect(container.querySelector('.qb-join-row')).toBeNull();
  });

  it('移除表时同步清掉相关连接', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    await pickTable(container, 'users');
    await waitFor(() => expect(container.querySelector('.qb-join-row')).toBeTruthy());
    // 移除第一张表
    fireEvent.click(container.querySelectorAll('.qb-picked-head .icon-btn')[0]);
    await waitFor(() => expect(container.querySelector('.qb-join-row')).toBeNull());
  });
});

describe('条件', () => {
  it('未选表时添加条件禁用', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    expect(btn(container, '+ 添加条件')!.hasAttribute('disabled')).toBe(true);
  });

  it('添加条件后出现行', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    fireEvent.click(btn(container, '+ 添加条件')!);
    expect(container.querySelector('.qb-where-row')).toBeTruthy();
  });

  it('填条件后 SQL 含 WHERE', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    fireEvent.click(btn(container, '+ 添加条件')!);
    const selects = container.querySelectorAll('.qb-where-row select');
    fireEvent.change(selects[1], { target: { value: 'amount' } });
    fireEvent.change(selects[2], { target: { value: '>' } });
    fireEvent.change(container.querySelector('.qb-where-row input')!, {
      target: { value: '100' },
    });
    await waitFor(() => expect(sqlText(container)).toContain('WHERE'));
    expect(sqlText(container)).toContain('100');
  });

  it('IS NULL 时值输入禁用', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    fireEvent.click(btn(container, '+ 添加条件')!);
    const selects = container.querySelectorAll('.qb-where-row select');
    fireEvent.change(selects[2], { target: { value: 'IS NULL' } });
    expect((container.querySelector('.qb-where-row input') as HTMLInputElement).disabled).toBe(
      true,
    );
  });

  it('删除条件', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    fireEvent.click(btn(container, '+ 添加条件')!);
    fireEvent.click(container.querySelector('.qb-where-row .icon-btn')!);
    expect(container.querySelector('.qb-where-row')).toBeNull();
  });

  it('操作符列表完整', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    fireEvent.click(btn(container, '+ 添加条件')!);
    const selects = container.querySelectorAll('.qb-where-row select');
    const ops = [...selects[2].querySelectorAll('option')].map((o) => o.textContent);
    expect(ops).toEqual([
      '=',
      '<>',
      '>',
      '>=',
      '<',
      '<=',
      'LIKE',
      'NOT LIKE',
      'IN',
      'IS NULL',
      'IS NOT NULL',
    ]);
  });
});

describe('排序', () => {
  it('添加排序后 SQL 含 ORDER BY', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    fireEvent.click(btn(container, '+ 添加排序')!);
    const row = container.querySelector('.qb-orders .qb-where-row')!;
    const selects = row.querySelectorAll('select');
    fireEvent.change(selects[1], { target: { value: 'amount' } });
    await waitFor(() => expect(sqlText(container)).toContain('ORDER BY'));
  });

  it('切换 DESC', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    fireEvent.click(btn(container, '+ 添加排序')!);
    const row = container.querySelector('.qb-orders .qb-where-row')!;
    const selects = row.querySelectorAll('select');
    fireEvent.change(selects[1], { target: { value: 'amount' } });
    fireEvent.change(selects[2], { target: { value: 'DESC' } });
    await waitFor(() => expect(sqlText(container)).toContain('DESC'));
  });

  it('删除排序', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    fireEvent.click(btn(container, '+ 添加排序')!);
    fireEvent.click(container.querySelector('.qb-orders .qb-where-row .icon-btn')!);
    expect(container.querySelector('.qb-orders .qb-where-row')).toBeNull();
  });

  it('未选表时添加排序禁用', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await waitFor(() => expect(container.querySelectorAll('.qb-table-item')).toHaveLength(2));
    expect(btn(container, '+ 添加排序')!.hasAttribute('disabled')).toBe(true);
  });
});

describe('完整 SQL', () => {
  it('多表 + 条件 + 排序 + LIMIT 组合', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(container.querySelectorAll('.qb-col-item')).toHaveLength(3));
    await pickTable(container, 'users');
    await waitFor(() => expect(container.querySelector('.qb-join-row')).toBeTruthy());

    fireEvent.click(btn(container, '+ 添加条件')!);
    const wsel = container.querySelectorAll('.qb-wheres .qb-where-row select');
    fireEvent.change(wsel[1], { target: { value: 'amount' } });
    fireEvent.change(wsel[2], { target: { value: '>' } });
    fireEvent.change(container.querySelector('.qb-wheres .qb-where-row input')!, {
      target: { value: '10' },
    });

    fireEvent.click(btn(container, '+ 添加排序')!);
    const osel = container.querySelectorAll('.qb-orders .qb-where-row select');
    fireEvent.change(osel[1], { target: { value: 'amount' } });

    await waitFor(() => expect(sqlText(container)).toContain('JOIN'));
    expect(sqlText(container)).toContain('WHERE');
    expect(sqlText(container)).toContain('ORDER BY');
    expect(sqlText(container)).toContain('LIMIT 100');
  });

  it('打开为查询带上表名标题', async () => {
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(btn(container, '打开为查询')!.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn(container, '打开为查询')!);
    const call = (useApp.getState().openQueryTab as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0];
    expect(String(call[1])).toContain('查询生成器');
    expect(String(call[1])).toContain('orders');
  });

  it('PostgreSQL 方言用双引号', async () => {
    useApp.setState({
      sessions: { c1: { session_id: 's1', kind: 'postgres', version: '16', database: 'shop' } },
      activeConnId: 'c1',
      session: { session_id: 's1', kind: 'postgres', version: '16', database: 'shop' },
    });
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(sqlText(container)).toContain('"orders"'));
  });

  it('SQLite 方言用双引号', async () => {
    useApp.setState({
      sessions: { c1: { session_id: 's1', kind: 'sqlite', version: '3', database: 'shop' } },
      activeConnId: 'c1',
      session: { session_id: 's1', kind: 'sqlite', version: '3', database: 'shop' },
    });
    const { container } = render(createElement(QueryBuilderDialog));
    await pickTable(container, 'orders');
    await waitFor(() => expect(sqlText(container)).toContain('"orders"'));
  });
});
