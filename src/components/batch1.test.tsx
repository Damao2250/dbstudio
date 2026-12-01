import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 第 1 批新功能：库内查找 / 表单视图 / 信息窗格 / 代码段 / 运行 SQL 文件。
 */

const {
  dbSearch,
  snippetList,
  snippetSave,
  snippetDelete,
  runSqlFile,
  openFile,
  metaColumns,
  metaIndexes,
  metaForeignKeys,
  metaDdl,
} = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    dbSearch: f(),
    snippetList: f(),
    snippetSave: f(),
    snippetDelete: f(),
    runSqlFile: f(),
    openFile: f(),
    metaColumns: f(),
    metaIndexes: f(),
    metaForeignKeys: f(),
    metaDdl: f(),
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...a: unknown[]) => openFile(...a),
  save: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const overrides: Record<string, unknown> = {
    dbSearch,
    snippetList,
    snippetSave,
    snippetDelete,
    runSqlFile,
    metaColumns,
    metaIndexes,
    metaForeignKeys,
    metaDdl,
  };
  return {
    ...actual,
    ...overrides,
    api: new Proxy(
      {},
      {
        get: (_t, k) =>
          typeof k === 'string' && k in overrides ? overrides[k] : () => Promise.resolve(null),
      },
    ),
  };
});

import { FindInDbDialog } from './FindInDbDialog';
import { FormView } from './FormView';
import { InfoPane } from './InfoPane';
import { SnippetDialog } from './SnippetDialog';
import { RunFileDialog } from './RunFileDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import type { CellValue, ColumnMeta } from '../lib/types';

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLElement
    | undefined;

const COLS: ColumnMeta[] = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
  { name: 'note', type_name: 'text', nullable: true },
];

const ROWS = [
  [{ t: 'Int', v: 1 }, { t: 'Text', v: 'alice' }, { t: 'Text', v: 'x' }],
  [{ t: 'Int', v: 2 }, { t: 'Null' }, { t: 'Text', v: 'y' }],
] as unknown as CellValue[][];

beforeEach(() => {
  dbSearch.mockReset().mockResolvedValue({ hits: [], truncated: false, skipped: [] });
  snippetList.mockReset().mockResolvedValue([]);
  snippetSave.mockReset().mockResolvedValue({
    id: 's1',
    name: 'x',
    sql: 'SELECT 1',
    group_name: '',
    shortcut: '',
    created_at: 0,
  });
  snippetDelete.mockReset().mockResolvedValue(undefined);
  runSqlFile.mockReset().mockResolvedValue({ total: 0, succeeded: 0, failed: 0, steps: [] });
  openFile.mockReset().mockResolvedValue('/tmp/a.sql');
  metaColumns.mockReset().mockResolvedValue([
    { name: 'id', type_name: 'int', key: 'PRI', nullable: false, default: null, extra: '', comment: null },
    { name: 'name', type_name: 'varchar(50)', key: '', nullable: true, default: null, extra: '', comment: null },
  ]);
  metaIndexes.mockReset().mockResolvedValue([
    { name: 'PRIMARY', columns: ['id'], unique: true, primary: true },
  ]);
  metaForeignKeys.mockReset().mockResolvedValue([
    { name: 'fk_u', table: 'orders', column: 'user_id', ref_table: 'users', ref_column: 'id' },
  ]);
  metaDdl.mockReset().mockResolvedValue('CREATE TABLE `orders` (`id` int)');
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    session: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    databases: ['shop', 'other'],
    infoTarget: null,
    infoOpen: false,
    openDataTab: vi.fn(),
    openDdlTab: vi.fn(),
    openObjectDdlTab: vi.fn(),
    loadDatabases: vi.fn(),
  } as never);
});

afterEach(cleanup);

describe('FindInDbDialog', () => {
  it('渲染搜索栏和三个范围勾选', () => {
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    expect(container.querySelector('.find-input')).toBeTruthy();
    expect(container.querySelectorAll('.find-scope input')).toHaveLength(3);
  });

  it('默认只勾选「对象名」', () => {
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    const boxes = container.querySelectorAll('.find-scope input') as NodeListOf<HTMLInputElement>;
    expect(boxes[0].checked).toBe(true);
    expect(boxes[1].checked).toBe(false);
    expect(boxes[2].checked).toBe(false);
  });

  it('空关键字给提示', async () => {
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('关键字');
    expect(dbSearch).not.toHaveBeenCalled();
  });

  it('回车触发搜索', async () => {
    dbSearch.mockResolvedValue({
      hits: [{ kind: 'object', db: 'shop', table: 'orders', snippet: 'table · orders' }],
      truncated: false,
      skipped: [],
    });
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    const input = container.querySelector('.find-input')!;
    fireEvent.change(input, { target: { value: 'orders' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(dbSearch).toHaveBeenCalled());
    expect(dbSearch.mock.calls[0][2].keyword).toBe('orders');
  });

  it('结果显示命中项', async () => {
    dbSearch.mockResolvedValue({
      hits: [
        { kind: 'object', db: 'shop', table: 'orders', snippet: 'table · orders' },
        { kind: 'column', db: 'shop', table: 'orders', column: 'order_no', snippet: 'order_no · varchar' },
      ],
      truncated: false,
      skipped: [],
    });
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'order' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(container.querySelectorAll('.find-row')).toHaveLength(2));
    expect(container.textContent).toContain('order_no');
  });

  it('多类型时显示类型筛选按钮', async () => {
    dbSearch.mockResolvedValue({
      hits: [
        { kind: 'object', db: 'shop', table: 'a', snippet: '' },
        { kind: 'data', db: 'shop', table: 'b', snippet: '' },
      ],
      truncated: false,
      skipped: [],
    });
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(container.querySelector('.find-kinds')).toBeTruthy());
    expect(container.querySelectorAll('.find-kinds button')).toHaveLength(3);
  });

  it('点类型按钮过滤', async () => {
    dbSearch.mockResolvedValue({
      hits: [
        { kind: 'object', db: 'shop', table: 'a', snippet: '' },
        { kind: 'data', db: 'shop', table: 'b', snippet: '' },
      ],
      truncated: false,
      skipped: [],
    });
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(container.querySelectorAll('.find-row')).toHaveLength(2));
    const dataBtn = [...container.querySelectorAll('.find-kinds button')].find((b) =>
      b.textContent?.includes('数据'),
    )!;
    fireEvent.click(dataBtn);
    expect(container.querySelectorAll('.find-row')).toHaveLength(1);
  });

  it('截断时显示警告', async () => {
    dbSearch.mockResolvedValue({
      hits: [{ kind: 'object', db: 'shop', table: 'a', snippet: '' }],
      truncated: true,
      skipped: [],
    });
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(container.textContent).toContain('结果被截断'));
  });

  it('跳过的对象可展开查看', async () => {
    dbSearch.mockResolvedValue({
      hits: [],
      truncated: false,
      skipped: ['shop.big（数据：超时）'],
    });
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(container.querySelector('.find-skipped')).toBeTruthy());
    expect(container.textContent).toContain('超时');
  });

  it('点结果打开数据标签', async () => {
    const openDataTab = vi.fn();
    useApp.setState({ openDataTab } as never);
    dbSearch.mockResolvedValue({
      hits: [{ kind: 'object', db: 'shop', table: 'orders', snippet: '' }],
      truncated: false,
      skipped: [],
    });
    const onClose = vi.fn();
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(container.querySelector('.find-row')).toBeTruthy());
    fireEvent.click(container.querySelector('.find-row')!);
    expect(openDataTab).toHaveBeenCalledWith('shop', 'orders');
    expect(onClose).toHaveBeenCalled();
  });

  it('搜索失败给错误 toast', async () => {
    dbSearch.mockRejectedValue(new Error('权限不足'));
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('无结果给提示', async () => {
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.find-input')!, { target: { value: 'zzz' } });
    fireEvent.click(btn(container, '查找')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('没有找到'));
  });

  it('关闭按钮关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(FindInDbDialog, { db: 'shop', onClose }));
    fireEvent.click(btn(container, '关闭')!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('FormView', () => {
  const base = {
    columns: COLS,
    rows: ROWS,
    rowIndex: 0,
    onRowChange: vi.fn(),
    editable: true,
  };

  it('渲染当前记录的所有字段', () => {
    const { container } = render(createElement(FormView, base));
    expect(container.querySelectorAll('.fv-row')).toHaveLength(3);
    expect(container.textContent).toContain('alice');
  });

  it('显示位置 1 / 2', () => {
    const { container } = render(createElement(FormView, base));
    expect(container.querySelector('.formview-pos')?.textContent).toContain('1');
    expect(container.querySelector('.formview-pos')?.textContent).toContain('2');
  });

  it('NULL 值显示 NULL', () => {
    const { container } = render(createElement(FormView, { ...base, rowIndex: 1 }));
    expect(container.querySelector('.fv-text.null')?.textContent).toBe('NULL');
  });

  it('第一条时上一条禁用', () => {
    const { container } = render(createElement(FormView, base));
    const prev = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '上一条',
    ) as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
  });

  it('下一条调用 onRowChange', () => {
    const onRowChange = vi.fn();
    const { container } = render(createElement(FormView, { ...base, onRowChange }));
    const next = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '下一条',
    )!;
    fireEvent.click(next);
    expect(onRowChange).toHaveBeenCalledWith(1);
  });

  it('最后一条时下一条禁用', () => {
    const { container } = render(createElement(FormView, { ...base, rowIndex: 1 }));
    const next = [...container.querySelectorAll('.nav-btn')].find(
      (b) => b.getAttribute('title') === '下一条',
    ) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
  });

  it('双击进入编辑', () => {
    const { container } = render(createElement(FormView, base));
    const text = container.querySelectorAll('.fv-text')[1];
    fireEvent.doubleClick(text);
    expect(container.querySelector('.fv-editor')).toBeTruthy();
  });

  it('Enter 提交编辑', () => {
    const onCommit = vi.fn();
    const { container } = render(createElement(FormView, { ...base, onCommit }));
    fireEvent.doubleClick(container.querySelectorAll('.fv-text')[1]);
    const input = container.querySelector('.fv-editor') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(0, 1, 'zzz');
  });

  it('Esc 取消编辑', () => {
    const onCommit = vi.fn();
    const { container } = render(createElement(FormView, { ...base, onCommit }));
    fireEvent.doubleClick(container.querySelectorAll('.fv-text')[1]);
    const input = container.querySelector('.fv-editor') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'zzz' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(container.querySelector('.fv-editor')).toBeNull();
  });

  it('值未变化不提交', () => {
    const onCommit = vi.fn();
    const { container } = render(createElement(FormView, { ...base, onCommit }));
    fireEvent.doubleClick(container.querySelectorAll('.fv-text')[1]);
    const input = container.querySelector('.fv-editor') as HTMLInputElement;
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('不可编辑时双击无效', () => {
    const { container } = render(createElement(FormView, { ...base, editable: false }));
    fireEvent.doubleClick(container.querySelectorAll('.fv-text')[1]);
    expect(container.querySelector('.fv-editor')).toBeNull();
  });

  it('长文本用 textarea', () => {
    const longRows = [
      [{ t: 'Int', v: 1 }, { t: 'Text', v: 'x'.repeat(200) }, { t: 'Text', v: 'y' }],
    ] as unknown as CellValue[][];
    const { container } = render(
      createElement(FormView, { ...base, rows: longRows, rowIndex: 0 }),
    );
    fireEvent.doubleClick(container.querySelectorAll('.fv-text')[1]);
    expect(container.querySelector('textarea.fv-editor')).toBeTruthy();
  });

  it('主键列显示钥匙图标', () => {
    const { container } = render(createElement(FormView, { ...base, pk: ['id'] }));
    expect(container.querySelector('.fv-label svg')).toBeTruthy();
  });

  it('NOT NULL 列显示星号', () => {
    const { container } = render(createElement(FormView, base));
    expect(container.querySelector('.fv-req')).toBeTruthy();
  });

  it('空表显示提示', () => {
    const { container } = render(createElement(FormView, { ...base, rows: [] }));
    expect(container.textContent).toContain('没有记录');
  });

  it('删除按钮调用 onDeleteRow', () => {
    const onDeleteRow = vi.fn();
    const { container } = render(createElement(FormView, { ...base, onDeleteRow }));
    fireEvent.click(btn(container, '删除本条')!);
    expect(onDeleteRow).toHaveBeenCalledWith(0);
  });

  it('换行时退出编辑', () => {
    const { container, rerender } = render(createElement(FormView, base));
    fireEvent.doubleClick(container.querySelectorAll('.fv-text')[1]);
    expect(container.querySelector('.fv-editor')).toBeTruthy();
    rerender(createElement(FormView, { ...base, rowIndex: 1 }));
    expect(container.querySelector('.fv-editor')).toBeNull();
  });
});

describe('InfoPane', () => {
  it('无目标时显示提示', () => {
    const { container } = render(createElement(InfoPane, { width: 280 }));
    expect(container.textContent).toContain('选中一张表');
  });

  it('有目标时加载列信息', async () => {
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.info-table tbody tr')).toHaveLength(2));
    expect(container.textContent).toContain('varchar(50)');
  });

  it('四个页签', async () => {
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    const tabs = [...container.querySelectorAll('.infopane-tabs button')].map((b) => b.textContent);
    expect(tabs[0]).toContain('列');
    expect(tabs[1]).toContain('索引');
    expect(tabs[2]).toContain('外键');
    expect(tabs[3]).toBe('DDL');
  });

  it('切到索引页显示索引', async () => {
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(metaIndexes).toHaveBeenCalled());
    fireEvent.click(btn(container, '索引')!);
    await waitFor(() => expect(container.textContent).toContain('PRIMARY'));
  });

  it('切到外键页显示外键', async () => {
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(metaForeignKeys).toHaveBeenCalled());
    fireEvent.click(btn(container, '外键')!);
    await waitFor(() => expect(container.textContent).toContain('fk_u'));
    expect(container.textContent).toContain('users');
  });

  it('切到 DDL 页按需加载', async () => {
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    expect(metaDdl).not.toHaveBeenCalled();
    fireEvent.click(btn(container, 'DDL')!);
    await waitFor(() => expect(metaDdl).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('CREATE TABLE'));
  });

  it('打开数据按钮', async () => {
    const openDataTab = vi.fn();
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' }, openDataTab } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    fireEvent.click(container.querySelector('[title="打开数据"]')!);
    expect(openDataTab).toHaveBeenCalledWith('shop', 'orders');
  });

  it('关闭按钮清空目标', async () => {
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(metaColumns).toHaveBeenCalled());
    fireEvent.click(container.querySelector('[title="关闭信息窗格"]')!);
    expect(useApp.getState().infoTarget).toBeNull();
  });

  it('加载失败显示错误条', async () => {
    metaColumns.mockRejectedValue(new Error('表不存在'));
    useApp.setState({ infoTarget: { db: 'shop', table: 'nope' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(container.querySelector('.error-bar')).toBeTruthy());
  });

  it('索引/外键加载失败不影响列', async () => {
    metaIndexes.mockRejectedValue(new Error('x'));
    metaForeignKeys.mockRejectedValue(new Error('y'));
    useApp.setState({ infoTarget: { db: 'shop', table: 'orders' } } as never);
    const { container } = render(createElement(InfoPane, { width: 280 }));
    await waitFor(() => expect(container.querySelectorAll('.info-table tbody tr')).toHaveLength(2));
    expect(container.querySelector('.error-bar')).toBeNull();
  });
});

describe('SnippetDialog', () => {
  it('空列表显示提示', async () => {
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(container.textContent).toContain('还没有代码段'));
  });

  it('加载并显示代码段', async () => {
    snippetList.mockResolvedValue([
      { id: 's1', name: '查最近', sql: 'SELECT 1', group_name: '常用', shortcut: 's1', created_at: 0 },
    ]);
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.snippet-item')).toHaveLength(1));
    expect(container.textContent).toContain('查最近');
    expect(container.textContent).toContain('常用');
  });

  it('过滤代码段', async () => {
    snippetList.mockResolvedValue([
      { id: 's1', name: 'aaa', sql: 'SELECT 1', group_name: '', shortcut: '', created_at: 0 },
      { id: 's2', name: 'bbb', sql: 'SELECT 2', group_name: '', shortcut: '', created_at: 0 },
    ]);
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.snippet-item')).toHaveLength(2));
    fireEvent.change(container.querySelector('.snippet-filter')!, { target: { value: 'aaa' } });
    expect(container.querySelectorAll('.snippet-item')).toHaveLength(1);
  });

  it('新建表单', async () => {
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(snippetList).toHaveBeenCalled());
    fireEvent.click(container.querySelector('[title="新建代码段"]')!);
    expect(container.querySelector('.snippet-form')).toBeTruthy();
  });

  it('保存时名称空给提示', async () => {
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(snippetList).toHaveBeenCalled());
    fireEvent.click(container.querySelector('[title="新建代码段"]')!);
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('名称'));
  });

  it('保存时 SQL 空给提示', async () => {
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(snippetList).toHaveBeenCalled());
    fireEvent.click(container.querySelector('[title="新建代码段"]')!);
    const inputs = container.querySelectorAll('.snippet-form input');
    fireEvent.change(inputs[0], { target: { value: 'x' } });
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('SQL'));
  });

  it('保存成功调用 snippetSave', async () => {
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(snippetList).toHaveBeenCalled());
    fireEvent.click(container.querySelector('[title="新建代码段"]')!);
    const inputs = container.querySelectorAll('.snippet-form input');
    fireEvent.change(inputs[0], { target: { value: 'x' } });
    fireEvent.change(container.querySelector('.snippet-sql')!, {
      target: { value: 'SELECT 1' },
    });
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(snippetSave).toHaveBeenCalled());
    expect(snippetSave.mock.calls[0][0].name).toBe('x');
  });

  it('双击条目插入', async () => {
    snippetList.mockResolvedValue([
      { id: 's1', name: 'a', sql: 'SELECT 42', group_name: '', shortcut: '', created_at: 0 },
    ]);
    const onInsert = vi.fn();
    const onClose = vi.fn();
    const { container } = render(createElement(SnippetDialog, { onClose, onInsert }));
    await waitFor(() => expect(container.querySelector('.snippet-item')).toBeTruthy());
    fireEvent.doubleClick(container.querySelector('.snippet-item')!);
    expect(onInsert).toHaveBeenCalledWith('SELECT 42');
    expect(onClose).toHaveBeenCalled();
  });

  it('插入按钮插入', async () => {
    snippetList.mockResolvedValue([
      { id: 's1', name: 'a', sql: 'SELECT 42', group_name: '', shortcut: '', created_at: 0 },
    ]);
    const onInsert = vi.fn();
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert }),
    );
    await waitFor(() => expect(container.querySelector('.snippet-item')).toBeTruthy());
    fireEvent.click(btn(container, '插入到编辑器')!);
    expect(onInsert).toHaveBeenCalledWith('SELECT 42');
  });

  it('删除需确认', async () => {
    snippetList.mockResolvedValue([
      { id: 's1', name: 'a', sql: 'SELECT 1', group_name: '', shortcut: '', created_at: 0 },
    ]);
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelector('.snippet-item')).toBeTruthy());
    const btns = container.querySelectorAll('.snippet-item .icon-btn');
    fireEvent.click(btns[1]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.title).toBe('删除代码段');
  });

  it('确认后删除', async () => {
    snippetList.mockResolvedValue([
      { id: 's1', name: 'a', sql: 'SELECT 1', group_name: '', shortcut: '', created_at: 0 },
    ]);
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelector('.snippet-item')).toBeTruthy());
    fireEvent.click(container.querySelectorAll('.snippet-item .icon-btn')[1]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(snippetDelete).toHaveBeenCalledWith('s1'));
  });

  it('编辑已有代码段', async () => {
    snippetList.mockResolvedValue([
      { id: 's1', name: 'a', sql: 'SELECT 1', group_name: 'g', shortcut: 'sc', created_at: 0 },
    ]);
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelector('.snippet-item')).toBeTruthy());
    fireEvent.click(container.querySelectorAll('.snippet-item .icon-btn')[0]);
    const inputs = container.querySelectorAll('.snippet-form input');
    expect((inputs[0] as HTMLInputElement).value).toBe('a');
    expect((inputs[1] as HTMLInputElement).value).toBe('g');
  });

  it('加载失败显示空列表', async () => {
    snippetList.mockRejectedValue(new Error('boom'));
    const { container } = render(
      createElement(SnippetDialog, { onClose: vi.fn(), onInsert: vi.fn() }),
    );
    await waitFor(() => expect(container.textContent).toContain('还没有代码段'));
  });
});

describe('RunFileDialog', () => {
  it('渲染文件选择和选项', () => {
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    expect(container.querySelector('.path-row input')).toBeTruthy();
    expect(container.textContent).toContain('出错后继续执行');
  });

  it('未选文件时执行按钮禁用', () => {
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    expect(btn(container, '开始执行')!.hasAttribute('disabled')).toBe(true);
  });

  it('浏览选择文件', async () => {
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    await waitFor(() =>
      expect((container.querySelector('.path-row input') as HTMLInputElement).value).toBe(
        '/tmp/a.sql',
      ),
    );
  });

  it('执行成功显示汇总', async () => {
    runSqlFile.mockResolvedValue({
      total: 3,
      succeeded: 3,
      failed: 0,
      steps: [
        { index: 0, sql: 'CREATE TABLE t', ok: true, affected: 0, error: null },
        { index: 1, sql: 'INSERT INTO t', ok: true, affected: 1, error: null },
        { index: 2, sql: 'UPDATE t', ok: true, affected: 1, error: null },
      ],
    });
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始执行')!);
    await waitFor(() => expect(runSqlFile).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('3 成功'));
    expect(container.querySelectorAll('.runfile-step')).toHaveLength(3);
  });

  it('失败时显示错误并高亮', async () => {
    runSqlFile.mockResolvedValue({
      total: 2,
      succeeded: 1,
      failed: 1,
      steps: [
        { index: 0, sql: 'CREATE TABLE t', ok: true, affected: 0, error: null },
        { index: 1, sql: 'BAD SQL', ok: false, affected: 0, error: 'syntax error' },
      ],
    });
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始执行')!);
    await waitFor(() => expect(container.textContent).toContain('syntax error'));
    expect(container.querySelectorAll('.runfile-step.err')).toHaveLength(1);
  });

  it('只看失败过滤', async () => {
    runSqlFile.mockResolvedValue({
      total: 2,
      succeeded: 1,
      failed: 1,
      steps: [
        { index: 0, sql: 'OK', ok: true, affected: 0, error: null },
        { index: 1, sql: 'BAD', ok: false, affected: 0, error: 'err' },
      ],
    });
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始执行')!);
    await waitFor(() => expect(container.querySelectorAll('.runfile-step')).toHaveLength(2));
    const onlyFailed = [...container.querySelectorAll('.check-row input')][1];
    fireEvent.click(onlyFailed);
    expect(container.querySelectorAll('.runfile-step')).toHaveLength(1);
  });

  it('执行失败给错误 toast', async () => {
    runSqlFile.mockRejectedValue(new Error('文件不存在'));
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始执行')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('未连接时给提示', async () => {
    useApp.setState({ session: null, sessions: {}, activeConnId: null } as never);
    const { container } = render(createElement(RunFileDialog, { onClose: vi.fn() }));
    fireEvent.change(container.querySelector('.path-row input')!, {
      target: { value: '/tmp/a.sql' },
    });
    fireEvent.click(btn(container, '开始执行')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('连接'));
  });

  it('关闭按钮关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(RunFileDialog, { onClose }));
    fireEvent.click(btn(container, '关闭')!);
    expect(onClose).toHaveBeenCalled();
  });
});
