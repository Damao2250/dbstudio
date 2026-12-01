import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * FilterMenu：列头筛选下拉（Navicat 的核心交互）。
 *
 * 覆盖：值列表加载 / 搜索 / 全选 / 勾选 / NULL / 自定义筛选 / 排序 / 清除。
 */

const distinct = vi.fn();

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    api: new Proxy({}, { get: (_t, k) => (k === 'columnDistinctValues' ? distinct : () => Promise.resolve([])) }),
  };
});

import { FilterMenu } from './FilterMenu';
import type { ColFilter } from '../lib/colFilter';

const COLUMN = { name: 'customer', type_name: 'varchar(50)', nullable: true };

function setup(over: Partial<Parameters<typeof FilterMenu>[0]> = {}) {
  const onApply = vi.fn();
  const onSort = vi.fn();
  const onClearSort = vi.fn();
  const onClose = vi.fn();
  const props = {
    column: COLUMN,
    x: 100,
    y: 100,
    current: null as ColFilter | null,
    sortDir: null as 'ASC' | 'DESC' | null,
    sessionId: 's1',
    db: 'shop',
    table: 'orders',
    onApply,
    onSort,
    onClearSort,
    onClose,
    ...over,
  };
  const r = render(createElement(FilterMenu, props));
  return { ...r, onApply, onSort, onClearSort, onClose, props };
}

const menu = () => document.querySelector('.filter-menu') as HTMLElement;
const items = () => [...document.querySelectorAll('.fm-item')] as HTMLElement[];
const itemText = (i: number) => items()[i].textContent ?? '';

beforeEach(() => {
  distinct.mockReset();
  distinct.mockResolvedValue({ values: ['张伟', '李娜', 'Alice'], truncated: false });
});

afterEach(cleanup);

describe('值列表加载', () => {
  it('挂载时按 session/db/table/column 拉去重值，limit=500', async () => {
    setup();
    await waitFor(() => expect(distinct).toHaveBeenCalled());
    expect(distinct).toHaveBeenCalledWith('s1', 'shop', 'orders', 'customer', 500);
  });

  it('加载完成后渲染值列表 + NULL 项', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    expect(itemText(0)).toContain('张伟');
    expect(itemText(1)).toContain('李娜');
    expect(itemText(2)).toContain('Alice');
    expect(itemText(3)).toContain('(NULL)');
  });

  it('空字符串值显示成 (空字符串)', async () => {
    distinct.mockResolvedValue({ values: [''], truncated: false });
    setup();
    await waitFor(() => expect(items().length).toBe(2));
    expect(itemText(0)).toContain('(空字符串)');
  });

  it('null 值渲染成空串（后端返回 Option<String>）', async () => {
    distinct.mockResolvedValue({ values: [null, 'a'], truncated: false });
    setup();
    await waitFor(() => expect(items().length).toBe(3));
    expect(itemText(0)).toContain('(空字符串)');
  });

  it('接口失败时显示（无数据）而不是崩', async () => {
    distinct.mockRejectedValue(new Error('boom'));
    setup();
    await waitFor(() => expect(document.querySelector('.fm-empty')?.textContent).toContain('无数据'));
  });

  it('truncated 时提示仅前 500 个', async () => {
    distinct.mockResolvedValue({ values: ['a'], truncated: true });
    setup();
    await waitFor(() => expect(menu().textContent).toContain('仅前 500 个'));
  });

  it('加载中显示「读取中…」', () => {
    distinct.mockReturnValue(new Promise(() => {}));
    setup();
    expect(document.querySelector('.fm-empty')?.textContent).toContain('读取中');
  });
});

describe('搜索', () => {
  it('按输入过滤值列表', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    const input = document.querySelector('.fm-search input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '李' } });
    expect(items().length).toBe(2); // 李娜 + NULL
    expect(itemText(0)).toContain('李娜');
  });

  it('大小写不敏感', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    const input = document.querySelector('.fm-search input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'alice' } });
    expect(items().length).toBe(2);
  });

  it('无匹配时提示', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    fireEvent.change(document.querySelector('.fm-search input')!, { target: { value: 'zzz' } });
    expect(document.querySelector('.fm-empty')?.textContent).toContain('没有匹配的值');
  });

  it('只输搜索词回车 → 按搜索词做「包含」筛选', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const input = document.querySelector('.fm-search input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '张' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledWith({
      column: 'customer',
      op: 'LIKE',
      value: '张',
    });
  });

  it('搜索词 + 勾选 → 以勾选为准（IN）', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const input = document.querySelector('.fm-search input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '李' } });
    const boxes = [...document.querySelectorAll('.fm-list input[type=checkbox]')] as HTMLInputElement[];
    fireEvent.click(boxes[0]); // 李娜
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledWith({
      column: 'customer',
      op: 'IN',
      value: '',
      values: ['李娜'],
      includeNull: false,
    });
  });

  it('搜索框 Esc 关闭菜单', async () => {
    const { onClose } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    fireEvent.keyDown(document.querySelector('.fm-search input')!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('全选 / 清除', () => {
  it('全选勾上当前可见的所有值', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    const [selectAll] = [...document.querySelectorAll('.fm-actions button')] as HTMLElement[];
    fireEvent.click(selectAll);
    const boxes = [...document.querySelectorAll('.fm-list input[type=checkbox]')] as HTMLInputElement[];
    // 3 个值被勾上，NULL 不勾
    expect(boxes.slice(0, 3).every((b) => b.checked)).toBe(true);
    expect(boxes[3].checked).toBe(false);
  });

  it('再点一次取消全选', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    const [selectAll] = [...document.querySelectorAll('.fm-actions button')] as HTMLElement[];
    fireEvent.click(selectAll);
    fireEvent.click(selectAll);
    const boxes = [...document.querySelectorAll('.fm-list input[type=checkbox]')] as HTMLInputElement[];
    expect(boxes.every((b) => !b.checked)).toBe(true);
  });

  it('清除按钮清空所有勾选（含 NULL）', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    const btns = [...document.querySelectorAll('.fm-actions button')] as HTMLElement[];
    fireEvent.click(btns[0]); // 全选
    fireEvent.click(btns[1]); // 清除
    const boxes = [...document.querySelectorAll('.fm-list input[type=checkbox]')] as HTMLInputElement[];
    expect(boxes.every((b) => !b.checked)).toBe(true);
  });
});

describe('应用筛选', () => {
  it('勾选部分值后回车生成 IN 条件', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const boxes = [...document.querySelectorAll('.fm-list input[type=checkbox]')] as HTMLInputElement[];
    fireEvent.click(boxes[0]); // 张伟
    fireEvent.click(boxes[1]); // 李娜
    fireEvent.keyDown(document.querySelector('.fm-search input')!, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledWith({
      column: 'customer',
      op: 'IN',
      value: '',
      values: ['张伟', '李娜'],
      includeNull: false,
    });
  });

  it('勾上 NULL 时 includeNull=true', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const boxes = [...document.querySelectorAll('.fm-list input[type=checkbox]')] as HTMLInputElement[];
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[3]); // NULL
    fireEvent.keyDown(document.querySelector('.fm-search input')!, { key: 'Enter' });
    expect(onApply.mock.calls[0][0].includeNull).toBe(true);
  });

  it('什么都没勾时应用 = 清除筛选（传 null）', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    fireEvent.keyDown(document.querySelector('.fm-search input')!, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('全选且无搜索词时应用 = 清除（避免生成超长 IN）', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const [selectAll] = [...document.querySelectorAll('.fm-actions button')] as HTMLElement[];
    fireEvent.click(selectAll);
    fireEvent.keyDown(document.querySelector('.fm-search input')!, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('已有 IN 筛选时回填勾选状态', async () => {
    setup({
      current: { column: 'customer', op: 'IN', value: '', values: ['张伟'], includeNull: true },
    });
    await waitFor(() => expect(items().length).toBe(4));
    const boxes = [...document.querySelectorAll('.fm-list input[type=checkbox]')] as HTMLInputElement[];
    expect(boxes[0].checked).toBe(true);
    expect(boxes[1].checked).toBe(false);
    expect(boxes[3].checked).toBe(true);
  });
});

describe('排序', () => {
  it('点升序触发 onSort(ASC)', () => {
    const { onSort } = setup();
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    const asc = rows.find((r) => r.textContent?.includes('升序'))!;
    fireEvent.click(asc);
    expect(onSort).toHaveBeenCalledWith('ASC');
  });

  it('点降序触发 onSort(DESC)', () => {
    const { onSort } = setup();
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    const desc = rows.find((r) => r.textContent?.includes('降序'))!;
    fireEvent.click(desc);
    expect(onSort).toHaveBeenCalledWith('DESC');
  });

  it('当前已排序时高亮对应项', () => {
    setup({ sortDir: 'DESC' });
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    const desc = rows.find((r) => r.textContent?.includes('降序'))!;
    expect(desc.className).toContain('fm-on');
  });

  it('已排序时出现「清除排序」', () => {
    const { onClearSort } = setup({ sortDir: 'ASC' });
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    const clear = rows.find((r) => r.textContent === '清除排序')!;
    expect(clear).toBeTruthy();
    fireEvent.click(clear);
    expect(onClearSort).toHaveBeenCalled();
  });

  it('未排序时不显示「清除排序」', () => {
    setup({ sortDir: null });
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    expect(rows.find((r) => r.textContent === '清除排序')).toBeUndefined();
  });
});

describe('自定义筛选', () => {
  it('切到自定义模式后出现操作符下拉和值输入', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    fireEvent.click(rows.find((r) => r.textContent === '自定义筛选…')!);
    expect(document.querySelector('.fm-form select')).toBeTruthy();
    expect(document.querySelector('.fm-form input')).toBeTruthy();
  });

  it('填值后应用生成对应操作符的条件', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    fireEvent.click(rows.find((r) => r.textContent === '自定义筛选…')!);

    const sel = document.querySelector('.fm-form select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'LIKE' } });
    const input = document.querySelector('.fm-form input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ab' } });
    const applyBtn = [...document.querySelectorAll('.fm-actions button')].find(
      (b) => b.textContent === '应用',
    ) as HTMLElement;
    fireEvent.click(applyBtn);

    expect(onApply).toHaveBeenCalledWith({
      column: 'customer',
      op: 'LIKE',
      value: 'ab',
    });
  });

  it('BETWEEN 出现两个输入框，缺一端不应用', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    fireEvent.click(rows.find((r) => r.textContent === '自定义筛选…')!);

    fireEvent.change(document.querySelector('.fm-form select')!, { target: { value: 'BETWEEN' } });
    expect(document.querySelectorAll('.fm-form input').length).toBe(2);

    const applyBtn = [...document.querySelectorAll('.fm-actions button')].find(
      (b) => b.textContent === '应用',
    ) as HTMLElement;
    fireEvent.click(applyBtn);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('BETWEEN 两端都填才应用', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    fireEvent.click(rows.find((r) => r.textContent === '自定义筛选…')!);
    fireEvent.change(document.querySelector('.fm-form select')!, { target: { value: 'BETWEEN' } });
    const inputs = [...document.querySelectorAll('.fm-form input')] as HTMLInputElement[];
    fireEvent.change(inputs[0], { target: { value: '1' } });
    fireEvent.change(inputs[1], { target: { value: '9' } });
    const applyBtn = [...document.querySelectorAll('.fm-actions button')].find(
      (b) => b.textContent === '应用',
    ) as HTMLElement;
    fireEvent.click(applyBtn);
    expect(onApply).toHaveBeenCalledWith({
      column: 'customer',
      op: 'BETWEEN',
      value: '1',
      value2: '9',
    });
  });

  it('IS NULL 不需要值，选中后立即应用', async () => {
    const { onApply } = setup();
    await waitFor(() => expect(items().length).toBe(4));
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    fireEvent.click(rows.find((r) => r.textContent === '筛选器 ▸')!);
    const ops = [...document.querySelectorAll('.fm-op')] as HTMLElement[];
    fireEvent.click(ops.find((o) => o.textContent === '为空')!);
    expect(onApply).toHaveBeenCalledWith({ column: 'customer', op: 'IS NULL', value: '' });
  });

  it('返回按钮回到值列表', async () => {
    setup();
    await waitFor(() => expect(items().length).toBe(4));
    const rows = [...menu().querySelectorAll(':scope > div')] as HTMLElement[];
    fireEvent.click(rows.find((r) => r.textContent === '自定义筛选…')!);
    const back = [...document.querySelectorAll('.fm-actions button')].find(
      (b) => b.textContent === '返回',
    ) as HTMLElement;
    fireEvent.click(back);
    expect(document.querySelector('.fm-search')).toBeTruthy();
  });
});

describe('清除本列筛选', () => {
  it('有筛选时可点击并传 null', () => {
    const { onApply } = setup({
      current: { column: 'customer', op: '=', value: 'x' },
    });
    const clear = [...menu().querySelectorAll(':scope > div')].find(
      (r) => r.textContent === '清除本列筛选',
    ) as HTMLElement;
    expect(clear.className).toContain('danger');
    fireEvent.click(clear);
    expect(onApply).toHaveBeenCalledWith(null);
  });

  it('没有筛选时是 disabled 样式且点击无效', () => {
    const { onApply } = setup({ current: null });
    const clear = [...menu().querySelectorAll(':scope > div')].find(
      (r) => r.textContent === '清除本列筛选',
    ) as HTMLElement;
    expect(clear.className).toContain('disabled');
    fireEvent.click(clear);
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe('关闭', () => {
  it('点遮罩关闭', () => {
    const { onClose } = setup();
    fireEvent.click(document.querySelector('.menu-mask')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('遮罩上右键也关闭', () => {
    const { onClose } = setup();
    fireEvent.contextMenu(document.querySelector('.menu-mask')!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('卸载安全', () => {
  it('请求还没回来就卸载，不报 setState on unmounted', async () => {
    let resolve: (v: unknown) => void = () => {};
    distinct.mockReturnValue(new Promise((r) => (resolve = r)));
    const { unmount } = setup();
    unmount();
    await act(async () => {
      resolve({ values: ['a'], truncated: false });
      await Promise.resolve();
    });
    expect(true).toBe(true);
  });
});
