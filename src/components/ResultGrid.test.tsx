import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * ResultGrid 深度测试：编辑、列宽拖拽、列序拖拽、隐藏列、
 * 单元格查看器、右键菜单、缩放、持久化。
 */

const writeText = vi.fn((_t: string) => Promise.resolve());

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (t: string) => writeText(t),
}));

import { ResultGrid } from './ResultGrid';
import { useUi } from '../lib/ui';
import type { ColumnMeta, CellValue } from '../lib/types';

const COLS: ColumnMeta[] = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
  { name: 'note', type_name: 'text', nullable: true },
];

const ROWS = [
  [{ t: 'Int', v: 1 }, { t: 'Text', v: 'alice' }, { t: 'Text', v: 'x' }],
  [{ t: 'Int', v: 2 }, { t: 'Text', v: 'bob' }, { t: 'Null' }],
  [{ t: 'Int', v: 3 }, { t: 'Text', v: 'carol' }, { t: 'Bytes', v: '0xdead' }],
] as unknown as CellValue[][];

function renderGrid(props: Record<string, unknown> = {}) {
  return render(
    createElement(ResultGrid, {
      columns: COLS,
      rows: ROWS,
      version: 1,
      ...props,
    }),
  );
}

const cellAt = (c: HTMLElement, row: number, col: number) => {
  const rows = c.querySelectorAll('.grid-row');
  return rows[row]?.querySelectorAll('.cell')[col + 1] as HTMLElement;
};

beforeEach(() => {
  writeText.mockClear();
  localStorage.clear();
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
});

afterEach(cleanup);

describe('空状态', () => {
  it('无列时显示空提示', () => {
    const { container } = renderGrid({ columns: [], rows: [] });
    expect(container.querySelector('.grid-empty')).toBeTruthy();
  });

  it('有列无行时仍渲染表头', () => {
    const { container } = renderGrid({ rows: [] });
    expect(container.querySelector('.grid-header')).toBeTruthy();
    expect(container.querySelectorAll('.grid-row')).toHaveLength(0);
  });
});

describe('单元格选择与复制', () => {
  it('粘贴两行只请求一次批量预览，超出页面时整批拒绝', () => {
    const onPasteCells = vi.fn();
    const onCommit = vi.fn();
    const { container } = renderGrid({ editable: true, onCommit, onPasteCells });
    fireEvent.mouseDown(cellAt(container, 0, 1));
    const paste = (text: string) => fireEvent.paste(container.querySelector('.grid-scroll')!, {
      clipboardData: { getData: () => text },
    });
    paste('x\r\ny\r\n');
    expect(onPasteCells).toHaveBeenCalledWith([
      { row: 0, col: 1, text: 'x' }, { row: 1, col: 1, text: 'y' },
    ]);
    paste('x\ty\tz\tu\tv');
    expect(onPasteCells).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('点击单元格设置光标', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 1));
    expect(cellAt(container, 0, 1).className).toContain('cursor');
  });

  it('拖选扩展选区', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.mouseEnter(cellAt(container, 1, 1));
    expect(cellAt(container, 1, 1).className).toContain('in-sel');
  });

  it('Shift+点击从锚点扩展', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.mouseUp(document);
    fireEvent.mouseDown(cellAt(container, 2, 1), { shiftKey: true });
    expect(cellAt(container, 1, 0).className).toContain('in-sel');
  });

  it('Ctrl+C 复制选区为 TSV', async () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.mouseEnter(cellAt(container, 1, 1));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'c', ctrlKey: true });
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toBe('1\talice\n2\tbob');
  });

  it('无选区时 Ctrl+C 复制整行', async () => {
    const { container } = renderGrid();
    fireEvent.click(container.querySelectorAll('.grid-row')[0]);
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'c', ctrlKey: true });
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toBe('id\tname\tnote\n1\talice\tx');
  });

  it('Ctrl+A 全选', () => {
    const { container } = renderGrid();
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'a', ctrlKey: true });
    expect(container.querySelectorAll('.grid-row.sel')).toHaveLength(3);
  });
});

describe('方向键导航', () => {
  it('ArrowDown 下移', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'ArrowDown' });
    expect(cellAt(container, 1, 0).className).toContain('cursor');
  });

  it('ArrowRight 右移', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'ArrowRight' });
    expect(cellAt(container, 0, 1).className).toContain('cursor');
  });

  it('ArrowUp 在首行不越界', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'ArrowUp' });
    expect(cellAt(container, 0, 0).className).toContain('cursor');
  });

  it('Home 跳到行首', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 1, 2));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'Home' });
    expect(cellAt(container, 1, 0).className).toContain('cursor');
  });

  it('End 跳到行尾', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 1, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'End' });
    expect(cellAt(container, 1, 2).className).toContain('cursor');
  });

  it('PageDown 下移 20 行（夹紧到末行）', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'PageDown' });
    expect(cellAt(container, 2, 0).className).toContain('cursor');
  });

  it('Tab 右移', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'Tab' });
    expect(cellAt(container, 0, 1).className).toContain('cursor');
  });

  it('Shift+ArrowDown 扩展选区', () => {
    const { container } = renderGrid();
    fireEvent.mouseDown(cellAt(container, 0, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, {
      key: 'ArrowDown',
      shiftKey: true,
    });
    expect(cellAt(container, 1, 0).className).toContain('in-sel');
  });
});

describe('缩放', () => {
  it('Ctrl+滚轮缩放并持久化', () => {
    const { container } = renderGrid();
    const scroll = container.querySelector('.grid-scroll')!;
    fireEvent.wheel(scroll, { deltaY: 100, ctrlKey: true });
    expect(localStorage.getItem('dbstudio.grid.zoom')).toBeTruthy();
  });

  it('Ctrl+0 重置缩放', () => {
    const { container } = renderGrid();
    const scroll = container.querySelector('.grid-scroll')!;
    fireEvent.wheel(scroll, { deltaY: 100, ctrlKey: true });
    fireEvent.keyDown(scroll, { key: '0', ctrlKey: true });
    expect(localStorage.getItem('dbstudio.grid.zoom')).toBe('1');
  });

  it('缩放夹紧在 0.6~1.6', () => {
    const { container } = renderGrid();
    const scroll = container.querySelector('.grid-scroll')!;
    for (let i = 0; i < 30; i += 1) fireEvent.wheel(scroll, { deltaY: 100, ctrlKey: true });
    expect(Number(localStorage.getItem('dbstudio.grid.zoom'))).toBeGreaterThanOrEqual(0.6);
    for (let i = 0; i < 60; i += 1) fireEvent.wheel(scroll, { deltaY: -100, ctrlKey: true });
    expect(Number(localStorage.getItem('dbstudio.grid.zoom'))).toBeLessThanOrEqual(1.6);
  });
});

describe('行选择', () => {
  it('单击选中整行', () => {
    const { container } = renderGrid();
    fireEvent.click(container.querySelectorAll('.grid-row')[1]);
    expect(container.querySelectorAll('.grid-row')[1].className).toContain('sel');
  });

  it('Ctrl+点击追加选择', () => {
    const { container } = renderGrid();
    const rows = container.querySelectorAll('.grid-row');
    fireEvent.click(rows[0]);
    fireEvent.click(rows[2], { ctrlKey: true });
    expect(container.querySelectorAll('.grid-row.sel')).toHaveLength(2);
  });

  it('Shift+点击范围选择', () => {
    const { container } = renderGrid();
    const rows = container.querySelectorAll('.grid-row');
    fireEvent.click(rows[0]);
    fireEvent.click(rows[2], { shiftKey: true });
    expect(container.querySelectorAll('.grid-row.sel')).toHaveLength(3);
  });

  it('行号列 Ctrl+点击也能多选', () => {
    const { container } = renderGrid();
    const rows = container.querySelectorAll('.grid-row');
    fireEvent.click(rows[0]);
    const idx = rows[2].querySelector('.cell.idx') as HTMLElement;
    fireEvent.click(idx, { ctrlKey: true });
    expect(container.querySelectorAll('.grid-row.sel')).toHaveLength(2);
  });

  it('行号列普通点击只选一行', () => {
    const { container } = renderGrid();
    const rows = container.querySelectorAll('.grid-row');
    fireEvent.click(rows[0]);
    fireEvent.click(rows[1]);
    const idx = rows[2].querySelector('.cell.idx') as HTMLElement;
    fireEvent.click(idx);
    expect(container.querySelectorAll('.grid-row.sel')).toHaveLength(1);
  });
});

describe('排序', () => {
  it('点列头触发 onSort（additive=false）', () => {
    const onSort = vi.fn();
    const { container } = renderGrid({ onSort });
    fireEvent.click(container.querySelectorAll('.cell.head')[0]);
    expect(onSort).toHaveBeenCalledWith('id', false);
  });

  it('Ctrl+点列头 additive=true', () => {
    const onSort = vi.fn();
    const { container } = renderGrid({ onSort });
    fireEvent.click(container.querySelectorAll('.cell.head')[0], { ctrlKey: true });
    expect(onSort).toHaveBeenCalledWith('id', true);
  });

  it('orderBy 显示排序箭头', () => {
    const { container } = renderGrid({ orderBy: '`id` ASC' });
    expect(container.querySelector('.sort-mark')?.textContent).toBe('▲');
  });

  it('DESC 显示下箭头', () => {
    const { container } = renderGrid({ orderBy: '`id` DESC' });
    expect(container.querySelector('.sort-mark')?.textContent).toBe('▼');
  });

  it('多列排序时各自显示箭头', () => {
    const { container } = renderGrid({ orderBy: '`id` ASC, `name` DESC' });
    expect(container.querySelectorAll('.sort-mark')).toHaveLength(2);
  });
});

describe('编辑', () => {
  it('双击进入编辑（editable）', () => {
    const { container } = renderGrid({ editable: true });
    fireEvent.doubleClick(cellAt(container, 0, 1));
    expect(container.querySelector('.cell.editing input')).toBeTruthy();
  });

  it('Enter 提交编辑', () => {
    const onCommit = vi.fn();
    const { container } = renderGrid({ editable: true, onCommit });
    fireEvent.doubleClick(cellAt(container, 0, 1));
    const input = container.querySelector('.cell.editing input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(0, 1, 'zzz');
  });

  it('Esc 取消编辑', () => {
    const onCommit = vi.fn();
    const { container } = renderGrid({ editable: true, onCommit });
    fireEvent.doubleClick(cellAt(container, 0, 1));
    const input = container.querySelector('.cell.editing input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(container.querySelector('.cell.editing')).toBeNull();
  });

  it('blur 提交编辑', () => {
    const onCommit = vi.fn();
    const { container } = renderGrid({ editable: true, onCommit });
    fireEvent.doubleClick(cellAt(container, 0, 1));
    const input = container.querySelector('.cell.editing input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(0, 1, 'zzz');
  });

  it('值未变化时不提交', () => {
    const onCommit = vi.fn();
    const { container } = renderGrid({ editable: true, onCommit });
    fireEvent.doubleClick(cellAt(container, 0, 1));
    const input = container.querySelector('.cell.editing input') as HTMLInputElement;
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('F2 进入编辑', () => {
    const { container } = renderGrid({ editable: true });
    fireEvent.mouseDown(cellAt(container, 0, 1));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'F2' });
    expect(container.querySelector('.cell.editing input')).toBeTruthy();
  });

  it('Delete 删除当前行', () => {
    const onDeleteRows = vi.fn();
    const { container } = renderGrid({ editable: true, onDeleteRows });
    fireEvent.mouseDown(cellAt(container, 1, 0));
    fireEvent.keyDown(container.querySelector('.grid-scroll')!, { key: 'Delete' });
    expect(onDeleteRows).toHaveBeenCalledWith([1]);
  });

  it('不可编辑时双击打开查看器', () => {
    const { container } = renderGrid();
    fireEvent.doubleClick(cellAt(container, 0, 1));
    expect(container.querySelector('.cell-viewer')).toBeTruthy();
  });

  it('NULL 单元格编辑时显示空串', () => {
    const { container } = renderGrid({ editable: true });
    fireEvent.doubleClick(cellAt(container, 1, 2));
    const input = container.querySelector('.cell.editing input') as HTMLInputElement;
    expect(input.value).toBe('');
  });
});

describe('单元格查看器', () => {
  it('显示列名、类型、长度', () => {
    const { container } = renderGrid();
    fireEvent.doubleClick(cellAt(container, 0, 1));
    const v = container.querySelector('.cell-viewer')!;
    expect(v.textContent).toContain('name');
    expect(v.textContent).toContain('varchar(50)');
  });

  it('关闭按钮生效', () => {
    const { container } = renderGrid();
    fireEvent.doubleClick(cellAt(container, 0, 1));
    fireEvent.click(container.querySelector('.cell-viewer .icon-btn')!);
    expect(container.querySelector('.cell-viewer')).toBeNull();
  });

  it('Esc 关闭查看器', () => {
    const { container } = renderGrid();
    fireEvent.doubleClick(cellAt(container, 0, 1));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.cell-viewer')).toBeNull();
  });

  it('遮罩点击关闭', () => {
    const { container } = renderGrid();
    fireEvent.doubleClick(cellAt(container, 0, 1));
    fireEvent.mouseDown(container.querySelector('.dialog-overlay')!);
    expect(container.querySelector('.cell-viewer')).toBeNull();
  });

  it('换行开关切换', () => {
    const { container } = renderGrid();
    fireEvent.doubleClick(cellAt(container, 0, 1));
    const cb = container.querySelector('.viewer-wrap input') as HTMLInputElement;
    const before = cb.checked;
    fireEvent.click(cb);
    expect(cb.checked).toBe(!before);
  });

  it('复制按钮写剪贴板', async () => {
    const { container } = renderGrid();
    fireEvent.doubleClick(cellAt(container, 0, 1));
    const btns = container.querySelectorAll('.cell-viewer .dialog-footer button');
    fireEvent.click(btns[0]);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('alice'));
  });
});

describe('右键菜单', () => {
  it('右键选中行并弹菜单', () => {
    const { container } = renderGrid();
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[1]);
    expect(container.querySelector('.ctx-menu')).toBeTruthy();
    expect(container.querySelectorAll('.grid-row')[1].className).toContain('sel');
  });

  it('复制菜单项写 TSV', async () => {
    const { container } = renderGrid();
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    const items = container.querySelectorAll('.ctx-menu > div');
    fireEvent.click(items[0]);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toBe('id\tname\tnote\n1\talice\tx');
  });

  it('无 tableName 时「复制为 INSERT」禁用', () => {
    const { container } = renderGrid();
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    const items = container.querySelectorAll('.ctx-menu > div');
    expect(items[1].className).toContain('disabled');
  });

  it('有 tableName 时生成 INSERT', async () => {
    const { container } = renderGrid({ tableName: 'orders', quote: (n: string) => `\`${n}\`` });
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    const items = container.querySelectorAll('.ctx-menu > div');
    fireEvent.click(items[1]);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain('INSERT INTO `orders`');
  });

  it('复制为 CSV 带转义', async () => {
    const rows = [[{ t: 'Text', v: 'a,b' }, { t: 'Text', v: 'c"d' }]] as unknown as CellValue[][];
    const { container } = renderGrid({
      columns: COLS.slice(0, 2),
      rows,
    });
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    const items = container.querySelectorAll('.ctx-menu > div');
    fireEvent.click(items[2]);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toBe('id,name\n"a,b","c""d"');
  });

  it('查看单元格内容', () => {
    const { container } = renderGrid();
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    const items = container.querySelectorAll('.ctx-menu > div');
    fireEvent.click(items[3]);
    expect(container.querySelector('.cell-viewer')).toBeTruthy();
  });

  it('删除行需确认', async () => {
    const onDeleteRows = vi.fn();
    const { container } = renderGrid({ editable: true, onDeleteRows });
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    const items = container.querySelectorAll('.ctx-menu > div');
    fireEvent.click(items[5]);
    await vi.waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.danger).toBe(true);
  });

  it('确认后调用 onDeleteRows', async () => {
    const onDeleteRows = vi.fn();
    const { container } = renderGrid({ editable: true, onDeleteRows });
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    fireEvent.click(container.querySelectorAll('.ctx-menu > div')[5]);
    await vi.waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await vi.waitFor(() => expect(onDeleteRows).toHaveBeenCalledWith([0]));
  });

  it('取消确认不删除', async () => {
    const onDeleteRows = vi.fn();
    const { container } = renderGrid({ editable: true, onDeleteRows });
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    fireEvent.click(container.querySelectorAll('.ctx-menu > div')[5]);
    await vi.waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(false));
    expect(onDeleteRows).not.toHaveBeenCalled();
  });

  it('遮罩点击关闭菜单', () => {
    const { container } = renderGrid();
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    fireEvent.click(container.querySelector('.menu-mask')!);
    expect(container.querySelector('.ctx-menu')).toBeNull();
  });
});

describe('列宽拖拽', () => {
  it('拖拽改变列宽并持久化', async () => {
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    const resizer = container.querySelectorAll('.col-resizer')[0] as HTMLElement;
    fireEvent.mouseDown(resizer, { clientX: 100 });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 160 }));
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
    // 持久化有 250ms 防抖
    await vi.waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('dbstudio.grid.shop.orders') || '{}');
      expect(saved.w?.id).toBeGreaterThan(0);
    });
  });

  it('双击列宽分隔线清除自定义宽度（回到自适应）', async () => {
    localStorage.setItem('dbstudio.grid.shop.orders', JSON.stringify({ w: { id: 300 } }));
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    const resizer = container.querySelectorAll('.col-resizer')[0] as HTMLElement;
    fireEvent.doubleClick(resizer);
    await vi.waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('dbstudio.grid.shop.orders') || '{}');
      expect(saved.w?.id).toBeUndefined();
    });
  });

  it('列宽夹紧在最小/最大值', async () => {
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    const resizer = container.querySelectorAll('.col-resizer')[0] as HTMLElement;
    fireEvent.mouseDown(resizer, { clientX: 100 });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: -5000 }));
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
    await vi.waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('dbstudio.grid.shop.orders') || '{}');
      expect(saved.w?.id).toBeGreaterThanOrEqual(40);
    });
  });
});

describe('列序拖拽', () => {
  it('拖拽列头换序并持久化', async () => {
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    const heads = container.querySelectorAll('.cell.head');
    fireEvent.dragStart(heads[0]);
    fireEvent.dragOver(heads[2]);
    fireEvent.drop(heads[2]);
    await vi.waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('dbstudio.grid.shop.orders') || '{}');
      expect(saved.o).toEqual(['name', 'note', 'id']);
    });
  });

  it('拖到自己身上不变', () => {
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    const heads = container.querySelectorAll('.cell.head');
    fireEvent.dragStart(heads[0]);
    fireEvent.drop(heads[0]);
    const names = [...container.querySelectorAll('.col-name')].map((n) => n.textContent);
    expect(names).toEqual(['id', 'name', 'note']);
  });

  it('持久化的列序被恢复', () => {
    localStorage.setItem(
      'dbstudio.grid.shop.orders',
      JSON.stringify({ o: ['note', 'id', 'name'] }),
    );
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    const names = [...container.querySelectorAll('.col-name')].map((n) => n.textContent);
    expect(names[0]).toContain('note');
  });
});

describe('隐藏列', () => {
  it('列头右键打开显示列菜单', () => {
    const { container } = renderGrid();
    fireEvent.contextMenu(container.querySelectorAll('.cell.head')[1]);
    expect(container.querySelector('.col-menu')).toBeTruthy();
  });

  it('取消勾选隐藏列', () => {
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    fireEvent.contextMenu(container.querySelectorAll('.cell.head')[1]);
    const cb = container.querySelectorAll('.col-menu-item input')[1] as HTMLInputElement;
    fireEvent.click(cb);
    expect(container.querySelectorAll('.col-name')).toHaveLength(2);
  });

  it('隐藏状态持久化', async () => {
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    fireEvent.contextMenu(container.querySelectorAll('.cell.head')[1]);
    fireEvent.click(container.querySelectorAll('.col-menu-item input')[1]);
    await vi.waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('dbstudio.grid.shop.orders') || '{}');
      expect(saved.h).toContain('name');
    });
  });

  it('持久化的隐藏列被恢复', () => {
    localStorage.setItem('dbstudio.grid.shop.orders', JSON.stringify({ h: ['note'] }));
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    expect(container.querySelectorAll('.col-name')).toHaveLength(2);
  });

  it('全部隐藏时至少保留一列', () => {
    const { container } = renderGrid({ storageKey: 'shop.orders' });
    fireEvent.contextMenu(container.querySelectorAll('.cell.head')[1]);
    const boxes = container.querySelectorAll('.col-menu-item input');
    boxes.forEach((b) => fireEvent.click(b));
    expect(container.querySelectorAll('.col-name').length).toBeGreaterThan(0);
  });
});

describe('筛选行', () => {
  it('渲染筛选输入框', () => {
    const filterRow = {
      values: { id: '' },
      onChange: vi.fn(),
      onApply: vi.fn(),
      onClear: vi.fn(),
    };
    const { container } = renderGrid({ filterRow });
    expect(container.querySelector('.grid-filterrow')).toBeTruthy();
  });

  it('输入后回车应用', () => {
    const filterRow = {
      values: { id: '' },
      onChange: vi.fn(),
      onApply: vi.fn(),
      onClear: vi.fn(),
    };
    const { container } = renderGrid({ filterRow });
    const input = container.querySelector('.filter-cell input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '>1' } });
    expect(filterRow.onChange).toHaveBeenCalledWith('id', '>1');
  });
});

describe('筛选 chips', () => {
  const mkCtx = () => ({
    sessionId: 's1',
    db: 'shop',
    table: 'orders',
    filters: [{ column: 'name', op: 'eq' as const, value: 'alice', values: null }],
    onApply: vi.fn(),
    onRemove: vi.fn(),
    onClearAll: vi.fn(),
    advCount: 0,
    onOpenAdvanced: vi.fn(),
    onClearAdvanced: vi.fn(),
    onSort: vi.fn(),
    onClearSort: vi.fn(),
  });

  it('渲染 chips', () => {
    const { container } = renderGrid({ filterMenu: mkCtx() });
    expect(container.querySelector('.fc-chip')).toBeTruthy();
  });

  it('点 × 清除单列筛选', () => {
    const ctx = mkCtx();
    const { container } = renderGrid({ filterMenu: ctx });
    fireEvent.click(container.querySelector('.fc-x')!);
    expect(ctx.onRemove).toHaveBeenCalledWith('name');
  });

  it('全部清除', () => {
    const ctx = mkCtx();
    const { container } = renderGrid({ filterMenu: ctx });
    fireEvent.click(container.querySelector('.fc-clear')!);
    expect(ctx.onClearAll).toHaveBeenCalled();
    expect(ctx.onClearAdvanced).toHaveBeenCalled();
  });

  it('高级筛选 chip 显示条件数并可编辑', () => {
    const ctx = { ...mkCtx(), advCount: 2 };
    const { container } = renderGrid({ filterMenu: ctx });
    expect(container.querySelector('.fc-adv')?.textContent).toContain('2');
    fireEvent.click(container.querySelector('.fc-edit')!);
    expect(ctx.onOpenAdvanced).toHaveBeenCalled();
  });

  it('高级筛选 chip 的 × 清除高级筛选', () => {
    const ctx = { ...mkCtx(), advCount: 1 };
    const { container } = renderGrid({ filterMenu: ctx });
    fireEvent.click(container.querySelector('.fc-adv .fc-x')!);
    expect(ctx.onClearAdvanced).toHaveBeenCalled();
  });
});

describe('持久化隔离', () => {
  it('不同 storageKey 互不影响', () => {
    localStorage.setItem('dbstudio.grid.a', JSON.stringify({ h: ['note'] }));
    const { container } = renderGrid({ storageKey: 'b' });
    expect(container.querySelectorAll('.col-name')).toHaveLength(3);
  });

  it('storageKey 变化时重新读取', () => {
    localStorage.setItem('dbstudio.grid.a', JSON.stringify({ h: ['note'] }));
    const { container, rerender } = renderGrid({ storageKey: 'b' });
    expect(container.querySelectorAll('.col-name')).toHaveLength(3);
    rerender(
      createElement(ResultGrid, { columns: COLS, rows: ROWS, version: 1, storageKey: 'a' }),
    );
    expect(container.querySelectorAll('.col-name')).toHaveLength(2);
  });

  it('损坏的 localStorage 不崩', () => {
    localStorage.setItem('dbstudio.grid.a', '{{{bad json');
    expect(() => renderGrid({ storageKey: 'a' })).not.toThrow();
  });
});

describe('单元格类型样式', () => {
  it('NULL 有 null 样式', () => {
    const { container } = renderGrid();
    expect(cellAt(container, 1, 2).className).toContain('null');
  });

  it('Bytes 有 blob 样式', () => {
    const { container } = renderGrid();
    expect(cellAt(container, 2, 2).className).toContain('blob');
  });

  it('数字有 num 样式', () => {
    const { container } = renderGrid();
    expect(cellAt(container, 0, 0).className).toContain('num');
  });

  it('长文本 title 截断到 200 字符', () => {
    const long = 'x'.repeat(500);
    const rows = [[{ t: 'Text', v: long }]] as unknown as CellValue[][];
    const { container } = renderGrid({ columns: COLS.slice(0, 1), rows });
    const cell = cellAt(container, 0, 0);
    expect(cell.getAttribute('title')!.length).toBeLessThanOrEqual(201);
  });
});

describe('卸载安全', () => {
  it('拖拽中卸载不报错', () => {
    const { container, unmount } = renderGrid({ storageKey: 'x' });
    const resizer = container.querySelectorAll('.col-resizer')[0] as HTMLElement;
    fireEvent.mouseDown(resizer, { clientX: 100 });
    expect(() => unmount()).not.toThrow();
  });

  it('打开菜单后卸载不报错', () => {
    const { container, unmount } = renderGrid();
    fireEvent.contextMenu(container.querySelectorAll('.grid-row')[0]);
    expect(() => unmount()).not.toThrow();
  });
});

describe('空状态视觉', () => {
  it('显示标题与执行提示', () => {
    const { container } = renderGrid({ columns: [], rows: [] });
    expect(container.querySelector('.grid-empty-title')?.textContent).toBe('没有结果');
    expect(container.querySelector('.grid-empty-hint')?.textContent).toContain('执行 SQL');
  });
});
