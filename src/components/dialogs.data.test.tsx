import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 表设计器 / 导入向导 / 备份还原。
 */

const {
  openFile,
  saveFile,
  metaColumns,
  metaIndexes,
  metaTables,
  tablePreviewAlter,
  tablePreviewCreate,
  sqlExec,
  importPreview,
  importRun,
  importSheets,
  backupStart,
  restoreStart,
  backupCancel,
} = vi.hoisted(() => ({
  openFile: vi.fn(),
  saveFile: vi.fn(),
  metaColumns: vi.fn(),
  metaIndexes: vi.fn(),
  metaTables: vi.fn(),
  tablePreviewAlter: vi.fn(),
  tablePreviewCreate: vi.fn(),
  sqlExec: vi.fn(),
  importPreview: vi.fn(),
  importRun: vi.fn(),
  importSheets: vi.fn(),
  backupStart: vi.fn(),
  restoreStart: vi.fn(),
  backupCancel: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...a: unknown[]) => openFile(...a),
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
    metaColumns,
    metaIndexes,
    metaTables,
    tablePreviewAlter,
    tablePreviewCreate,
    sqlExec,
    importPreview,
    importRun,
    importSheets,
    backupStart,
    restoreStart,
    backupCancel,
  };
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

import { TableDesigner } from './TableDesigner';
import { ImportDialog } from './ImportDialog';
import { BackupDialog } from './BackupDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';

const SESSION = { session_id: 's1', kind: 'mysql' as const, version: '8.0.45', database: 'shop' };

const COLS = [
  {
    name: 'id',
    type_name: 'int',
    nullable: false,
    key: 'PRI',
    default: null,
    extra: 'auto_increment',
    comment: '主键',
  },
  {
    name: 'name',
    type_name: 'varchar(50)',
    nullable: true,
    key: '',
    default: null,
    extra: '',
    comment: null,
  },
];

const IDXS = [
  { name: 'PRIMARY', columns: ['id'], unique: true, primary: true },
  { name: 'idx_name', columns: ['name'], unique: false, primary: false },
];

beforeEach(() => {
  openFile.mockReset().mockResolvedValue('/tmp/data.csv');
  saveFile.mockReset().mockResolvedValue('/tmp/backup.sql');
  metaColumns.mockReset().mockResolvedValue(COLS);
  metaIndexes.mockReset().mockResolvedValue(IDXS);
  metaTables.mockReset().mockResolvedValue([
    { name: 'orders', kind: 'table', rows: 10, comment: null },
    { name: 'users', kind: 'table', rows: 5, comment: null },
    { name: 'v_x', kind: 'view', rows: 0, comment: null },
  ]);
  tablePreviewAlter.mockReset().mockResolvedValue(['ALTER TABLE `t` ADD COLUMN `x` int']);
  tablePreviewCreate.mockReset().mockResolvedValue(['CREATE TABLE `t` (`id` int)']);
  sqlExec.mockReset().mockResolvedValue(undefined);
  importPreview.mockReset().mockResolvedValue({
    source_columns: ['id', 'name', 'extra'],
    target_columns: ['id', 'name'],
    total_rows: 100,
    rows: [['1', 'a', 'z'], ['2', 'b', 'y']],
  });
  importRun.mockReset().mockResolvedValue(100);
  importSheets.mockReset().mockResolvedValue(['Sheet1', 'Sheet2']);
  backupStart.mockReset().mockResolvedValue(undefined);
  restoreStart.mockReset().mockResolvedValue(undefined);
  backupCancel.mockReset().mockResolvedValue(undefined);
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    sessions: { c1: SESSION },
    activeConnId: 'c1',
    session: SESSION,
    databases: ['shop', 'other'],
    tabs: [],
    activeTabId: null,
    importOpen: false,
    importTarget: null,
    backupOpen: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as
    | HTMLElement
    | undefined;

describe('TableDesigner', () => {
  it('新建表：标题和空字段行', () => {
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    expect(container.querySelector('h3')?.textContent).toBe('新建表 · shop');
    expect(container.querySelectorAll('.designer-row')).toHaveLength(1);
  });

  it('新建表：表名可编辑', () => {
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    const name = container.querySelector('input') as HTMLInputElement;
    expect(name.disabled).toBe(false);
    fireEvent.change(name, { target: { value: 'newtbl' } });
    expect(name.value).toBe('newtbl');
  });

  it('设计已有表：加载列和索引', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    expect(container.querySelector('h3')?.textContent).toBe('设计表 · shop.orders');
    expect(container.querySelector('.designer-idx')).toBeTruthy();
  });

  it('设计已有表：表名禁用', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    expect((container.querySelector('input') as HTMLInputElement).disabled).toBe(true);
  });

  it('加载失败显示错误', async () => {
    metaColumns.mockRejectedValue(new Error('表不存在'));
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'nope', onClose: vi.fn() }),
    );
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('表不存在'),
    );
  });

  it('添加字段', () => {
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    fireEvent.click(btn(container, '＋ 添加字段')!);
    expect(container.querySelectorAll('.designer-row')).toHaveLength(2);
  });

  it('新建表删除字段直接移除行', () => {
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    fireEvent.click(btn(container, '＋ 添加字段')!);
    fireEvent.click(container.querySelectorAll('.designer-row .icon-btn')[0]);
    expect(container.querySelectorAll('.designer-row')).toHaveLength(1);
  });

  it('设计已有表删除字段标记 dropped', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    const before = container.querySelectorAll('.designer-row').length;
    fireEvent.click(container.querySelectorAll('.designer-row .icon-btn')[0]);
    expect(container.querySelectorAll('.designer-row')).toHaveLength(before);
  });

  it('预览 SQL 显示语句', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    fireEvent.click(btn(container, '预览 SQL')!);
    await waitFor(() => expect(container.querySelector('.sql-preview')).toBeTruthy());
    expect(container.querySelector('.sql-preview')?.textContent).toContain('ALTER TABLE');
  });

  it('预览无变更时提示', async () => {
    tablePreviewAlter.mockResolvedValue([]);
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    fireEvent.click(btn(container, '预览 SQL')!);
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('没有需要执行的变更'),
    );
  });

  it('预览失败显示错误', async () => {
    tablePreviewCreate.mockRejectedValue(new Error('语法错误'));
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    fireEvent.change(container.querySelector('input')!, { target: { value: 't' } });
    fireEvent.click(btn(container, '预览 SQL')!);
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('语法错误'),
    );
  });

  it('执行后刷新对象树并关闭', async () => {
    const onClose = vi.fn();
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    fireEvent.click(btn(container, '执行变更')!);
    await waitFor(() => expect(sqlExec).toHaveBeenCalled());
    expect(container.querySelector('.dialog-msg')?.textContent).toContain('已执行');
    // 成功后 600ms 自动关闭
    await waitFor(() => expect(onClose).toHaveBeenCalled(), { timeout: 3000 });
  });

  it('执行失败显示错误', async () => {
    sqlExec.mockRejectedValue(new Error('权限不足'));
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelectorAll('.designer-row').length).toBeGreaterThan(1));
    fireEvent.click(btn(container, '执行变更')!);
    await waitFor(() =>
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('权限不足'),
    );
  });

  it('表名为空时执行按钮禁用', () => {
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose: vi.fn() }));
    expect(btn(container, '执行变更')!.hasAttribute('disabled')).toBe(true);
  });

  it('索引列名逗号分隔解析', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelector('.designer-idx')).toBeTruthy());
    const idxInputs = container.querySelectorAll('.designer-idx .designer-row input');
    fireEvent.change(idxInputs[1], { target: { value: 'a, b , c' } });
    // 逗号分隔后 trim 再 join，多余空格被归一化
    expect((idxInputs[1] as HTMLInputElement).value).toBe('a, b, c');
  });

  it('索引删除标记 dropped', async () => {
    const { container } = render(
      createElement(TableDesigner, { db: 'shop', table: 'orders', onClose: vi.fn() }),
    );
    await waitFor(() => expect(container.querySelector('.designer-idx')).toBeTruthy());
    const before = container.querySelectorAll('.designer-idx .designer-row').length;
    fireEvent.click(container.querySelectorAll('.designer-idx .designer-row .icon-btn')[0]);
    expect(container.querySelectorAll('.designer-idx .designer-row')).toHaveLength(before);
  });

  it('关闭按钮关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(TableDesigner, { db: 'shop', onClose }));
    fireEvent.click(btn(container, '关闭')!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ImportDialog', () => {
  const openImport = () =>
    useApp.setState({
      importOpen: true,
      importTarget: { db: 'shop', table: 'orders' },
    });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(ImportDialog));
    expect(container.querySelector('.import-modal')).toBeNull();
  });

  it('没有目标表时不渲染', () => {
    useApp.setState({ importOpen: true, importTarget: null });
    const { container } = render(createElement(ImportDialog));
    expect(container.querySelector('.import-modal')).toBeNull();
  });

  it('打开时显示目标表', () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    expect(container.textContent).toContain('shop.orders');
  });

  it('浏览 CSV 后加载预览', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(importPreview).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
  });

  it('预览显示行数和映射数', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-summary')).toBeTruthy());
    expect(container.querySelector('.import-summary')?.textContent).toContain('100');
  });

  it('同名列自动映射', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(container.querySelectorAll('.import-map-row')).toHaveLength(3));
    const selects = container.querySelectorAll('.import-map-row select');
    expect((selects[0] as HTMLSelectElement).value).toBe('id');
    expect((selects[1] as HTMLSelectElement).value).toBe('name');
    expect((selects[2] as HTMLSelectElement).value).toBe('');
  });

  it('预览失败给错误 toast', async () => {
    importPreview.mockRejectedValue(new Error('文件损坏'));
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('文件损坏'));
  });

  it('Excel 文件自动切格式并拉工作表', async () => {
    openFile.mockResolvedValue('/tmp/a.xlsx');
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(importSheets).toHaveBeenCalledWith('/tmp/a.xlsx'));
    await waitFor(() => expect(container.textContent).toContain('工作表'));
  });

  it('JSON 文件自动切格式', async () => {
    openFile.mockResolvedValue('/tmp/a.json');
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(importPreview).toHaveBeenCalled());
    expect(importPreview.mock.calls[0][4].format).toBe('json');
  });

  it('取消映射后导入按钮禁用', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(container.querySelectorAll('.import-map-row')).toHaveLength(3));
    const selects = container.querySelectorAll('.import-map-row select');
    fireEvent.change(selects[0], { target: { value: '' } });
    fireEvent.change(selects[1], { target: { value: '' } });
    expect(btn(container, '开始导入')!.hasAttribute('disabled')).toBe(true);
  });

  it('无映射时导入按钮禁用且不发请求', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(container.querySelectorAll('.import-map-row')).toHaveLength(3));
    const selects = container.querySelectorAll('.import-map-row select');
    fireEvent.change(selects[0], { target: { value: '' } });
    fireEvent.change(selects[1], { target: { value: '' } });
    fireEvent.click(btn(container, '开始导入')!);
    expect(importRun).not.toHaveBeenCalled();
  });

  it('导入成功写日志', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    fireEvent.click(btn(container, '开始导入')!);
    await waitFor(() => expect(importRun).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('已导入 100 行'));
  });

  it('导入失败写错误日志', async () => {
    importRun.mockRejectedValue(new Error('主键冲突'));
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    fireEvent.click(btn(container, '开始导入')!);
    await waitFor(() => expect(container.textContent).toContain('主键冲突'));
  });

  it('切换分隔符触发重新预览', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(container.querySelector('.import-map')).toBeTruthy());
    const before = importPreview.mock.calls.length;
    const delim = container.querySelector('.mini-select') as HTMLSelectElement;
    fireEvent.change(delim, { target: { value: ';' } });
    await waitFor(() => expect(importPreview.mock.calls.length).toBeGreaterThan(before));
  });

  it('关闭按钮关闭', async () => {
    openImport();
    const { container } = render(createElement(ImportDialog));
    fireEvent.click(btn(container, '关闭')!);
    expect(useApp.getState().importOpen).toBe(false);
  });
});

describe('BackupDialog', () => {
  const openBackup = () => useApp.setState({ backupOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(BackupDialog));
    expect(container.querySelector('.backup-modal')).toBeNull();
  });

  it('打开时默认备份模式并加载表', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() =>
      expect(container.querySelectorAll('.table-pick-item').length).toBeGreaterThan(0),
    );
    expect(container.textContent).toContain('备份');
  });

  it('只列出表不列视图', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    expect(container.textContent).toContain('orders');
    expect(container.textContent).not.toContain('v_x');
  });

  it('默认全选所有表', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    const boxes = container.querySelectorAll('input[type="checkbox"]');
    const checked = [...boxes].filter((b) => (b as HTMLInputElement).checked);
    expect(checked.length).toBeGreaterThan(0);
  });

  it('缺路径时提示', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('文件路径');
  });

  it('浏览选择保存路径', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
  });

  it('填好路径后开始备份', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(backupStart).toHaveBeenCalled());
  });

  it('切到还原模式按钮文案变化', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '还原')!);
    expect(btn(container, '开始还原')).toBeTruthy();
  });

  it('还原模式不需要选表', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '还原')!);
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(openFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始还原')!);
    await waitFor(() => expect(restoreStart).toHaveBeenCalled());
  });

  it('取消全部表后提示', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    // 点「全选」取消全部
    const allBtn = [...container.querySelectorAll('button')].find((b) =>
      /全选|全不选/.test(b.textContent ?? ''),
    );
    if (allBtn) fireEvent.click(allBtn);
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
  });

  it('备份失败写错误日志', async () => {
    backupStart.mockRejectedValue(new Error('磁盘满'));
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '浏览…')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    fireEvent.click(btn(container, '开始备份')!);
    await waitFor(() => expect(container.textContent).toContain('磁盘满'));
  });

  it('关闭按钮关闭', async () => {
    openBackup();
    const { container } = render(createElement(BackupDialog));
    await waitFor(() => expect(metaTables).toHaveBeenCalled());
    fireEvent.click(btn(container, '关闭')!);
    expect(useApp.getState().backupOpen).toBe(false);
  });
});
