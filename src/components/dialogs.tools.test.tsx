import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 导出 / 插件 / 计划任务 三个对话框。
 */

const { saveFile, pluginList, pluginSave, pluginDelete, pluginTest, pluginQuery } = vi.hoisted(
  () => ({
    saveFile: vi.fn(),
    pluginList: vi.fn(),
    pluginSave: vi.fn(),
    pluginDelete: vi.fn(),
    pluginTest: vi.fn(),
    pluginQuery: vi.fn(),
  }),
);

const { taskList, taskSave, taskDelete, taskRunNow } = vi.hoisted(() => ({
  taskList: vi.fn(),
  taskSave: vi.fn(),
  taskDelete: vi.fn(),
  taskRunNow: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: (...a: unknown[]) => saveFile(...a),
  open: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    pluginList,
    pluginSave,
    pluginDelete,
    pluginTest,
    pluginQuery,
    taskList,
    taskSave,
    taskDelete,
    taskRunNow,
  };
});

import { ExportDialog } from './ExportDialog';
import { PluginDialog } from './PluginDialog';
import { ScheduleDialog } from './ScheduleDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import type { PluginDef, Task } from '../lib/types';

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

const PLUGIN: PluginDef = {
  id: 'p1',
  name: 'ClickHouse',
  command: 'clickhouse-client --query {sql}',
  test_command: 'clickhouse-client --version',
  output: 'json',
  timeout_secs: 30,
  csv_header: true,
};

const TASK: Task = {
  id: 't1',
  name: '每日备份',
  kind: 'backup',
  connection_id: 'c1',
  database: 'shop',
  cron: '0 3 * * *',
  enabled: true,
  output_path: 'D:/backup/x.sql',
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
  // 对话框会记住上次选项（localStorage），用例之间必须隔离
  localStorage.clear();
  saveFile.mockReset().mockResolvedValue('/tmp/out.csv');
  pluginList.mockReset().mockResolvedValue([PLUGIN]);
  pluginSave.mockReset().mockResolvedValue(PLUGIN);
  pluginDelete.mockReset().mockResolvedValue(undefined);
  pluginTest.mockReset().mockResolvedValue('v24.1');
  pluginQuery.mockReset().mockResolvedValue({
    columns: [{ name: 'x', type_name: 'int', nullable: true }],
    rows: [[{ t: 'Int', v: 1 }]],
    elapsed_ms: 12,
    stderr: '',
  });
  taskList.mockReset().mockResolvedValue([TASK]);
  taskSave.mockReset().mockResolvedValue(TASK);
  taskDelete.mockReset().mockResolvedValue(undefined);
  taskRunNow.mockReset().mockResolvedValue({ ok: true, message: '完成' });
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    connections: [CONN],
    sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
    session: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    databases: ['shop', 'other'],
    pluginOpen: false,
    scheduleOpen: false,
  });
});

afterEach(cleanup);

describe('ExportDialog', () => {
  it('渲染四种格式', () => {
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport: vi.fn() }),
    );
    const opts = [...container.querySelectorAll('option')].map((o) => o.textContent);
    expect(opts).toEqual(['CSV', 'JSON', 'SQL INSERT', 'Markdown']);
  });

  it('未选路径时导出按钮禁用', () => {
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport: vi.fn() }),
    );
    const btn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '导出',
    ) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('浏览按钮按格式给默认扩展名', async () => {
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport: vi.fn() }),
    );
    fireEvent.change(container.querySelector('select')!, { target: { value: 'markdown' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    expect(saveFile.mock.calls[0][0].defaultPath).toBe('export.md');
  });

  it('选中路径后可导出', async () => {
    const onExport = vi.fn();
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport }),
    );
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览')!);
    await waitFor(() => expect(container.querySelector('input')!.value).toBe('/tmp/out.csv'));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '导出')!);
    expect(onExport).toHaveBeenCalledWith('/tmp/out.csv', 'csv');
  });

  it('手输路径也能导出', () => {
    const onExport = vi.fn();
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport }),
    );
    fireEvent.change(container.querySelector('input')!, { target: { value: '/tmp/a.json' } });
    fireEvent.change(container.querySelector('select')!, { target: { value: 'json' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '导出')!);
    expect(onExport).toHaveBeenCalledWith('/tmp/a.json', 'json');
  });

  it('浏览失败时显示错误', async () => {
    saveFile.mockRejectedValue(new Error('无权限'));
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport: vi.fn() }),
    );
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览')!);
    await waitFor(() => expect(container.querySelector('.dialog-msg')?.textContent).toContain('无权限'));
  });

  it('取消按钮关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(ExportDialog, { onClose, onExport: vi.fn() }));
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '取消')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('遮罩点击关闭', () => {
    const onClose = vi.fn();
    const { container } = render(createElement(ExportDialog, { onClose, onExport: vi.fn() }));
    fireEvent.click(container.querySelector('.dialog-overlay')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('Esc 关闭', () => {
    const onClose = vi.fn();
    render(createElement(ExportDialog, { onClose, onExport: vi.fn() }));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('回车导出（有路径时）', () => {
    const onExport = vi.fn();
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport }),
    );
    fireEvent.change(container.querySelector('input')!, { target: { value: '/tmp/a.csv' } });
    fireEvent.keyDown(container.querySelector('.dialog')!, { key: 'Enter' });
    expect(onExport).toHaveBeenCalledWith('/tmp/a.csv', 'csv');
  });

  it('回车在 select 上不导出', () => {
    const onExport = vi.fn();
    const { container } = render(
      createElement(ExportDialog, { onClose: vi.fn(), onExport }),
    );
    fireEvent.change(container.querySelector('input')!, { target: { value: '/tmp/a.csv' } });
    fireEvent.keyDown(container.querySelector('select')!, { key: 'Enter' });
    expect(onExport).not.toHaveBeenCalled();
  });
});

describe('PluginDialog', () => {
  const open = () => useApp.setState({ pluginOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(PluginDialog));
    expect(container.querySelector('.plugin-modal')).toBeNull();
  });

  it('打开时加载插件列表', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    expect(container.textContent).toContain('ClickHouse');
  });

  it('空列表显示提示', async () => {
    pluginList.mockResolvedValue([]);
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.textContent).toContain('还没有插件'));
  });

  it('列表加载失败时显示空', async () => {
    pluginList.mockRejectedValue(new Error('boom'));
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.textContent).toContain('还没有插件'));
  });

  it('选中插件显示命令', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-cmd')).toBeTruthy());
    expect(container.querySelector('.plugin-cmd')?.textContent).toContain('clickhouse-client');
  });

  it('新建插件显示表单', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.plugin-side-head .icon-btn')!);
    expect(container.querySelector('.plugin-form')).toBeTruthy();
  });

  it('保存时名称为空给提示', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.plugin-side-head .icon-btn')!);
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('名称');
  });

  it('保存时命令为空给提示', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.plugin-side-head .icon-btn')!);
    const inputs = container.querySelectorAll('.plugin-form input');
    fireEvent.change(inputs[0], { target: { value: 'MyPlugin' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('命令');
  });

  it('保存成功调用 pluginSave 并刷新', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.plugin-side-head .icon-btn')!);
    const inputs = container.querySelectorAll('.plugin-form input');
    fireEvent.change(inputs[0], { target: { value: 'MyPlugin' } });
    fireEvent.change(inputs[1], { target: { value: 'mycli {sql}' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(pluginSave).toHaveBeenCalled());
    expect(pluginSave.mock.calls[0][0].name).toBe('MyPlugin');
  });

  it('保存失败给错误 toast', async () => {
    pluginSave.mockRejectedValue(new Error('写盘失败'));
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.plugin-side-head .icon-btn')!);
    const inputs = container.querySelectorAll('.plugin-form input');
    fireEvent.change(inputs[0], { target: { value: 'X' } });
    fireEvent.change(inputs[1], { target: { value: 'y {sql}' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.kind).toBe('error'));
  });

  it('模板按钮填充命令', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.plugin-side-head .icon-btn')!);
    fireEvent.click([...container.querySelectorAll('.plugin-presets button')][1]);
    const inputs = container.querySelectorAll('.plugin-form input');
    expect((inputs[1] as HTMLInputElement).value).toContain('duckdb');
  });

  it('CSV 输出显示表头勾选框', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.plugin-side-head .icon-btn')!);
    const radios = container.querySelectorAll('.plugin-form input[type="radio"]');
    fireEvent.click(radios[1]);
    expect(container.textContent).toContain('首行是表头');
  });

  it('测试按钮显示成功日志', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-cmd')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '测试')!);
    await waitFor(() => expect(container.textContent).toContain('v24.1'));
  });

  it('测试失败显示错误日志', async () => {
    pluginTest.mockRejectedValue(new Error('命令不存在'));
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-cmd')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '测试')!);
    await waitFor(() => expect(container.textContent).toContain('命令不存在'));
  });

  it('执行查询显示结果网格', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-cmd')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '执行')!);
    await waitFor(() => expect(container.querySelector('.plugin-result')).toBeTruthy());
    expect(container.textContent).toContain('1 行');
  });

  it('空 SQL 给提示', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-cmd')).toBeTruthy());
    fireEvent.change(container.querySelector('.plugin-sql')!, { target: { value: '  ' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '执行')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('SQL');
  });

  it('查询失败显示错误日志', async () => {
    pluginQuery.mockRejectedValue(new Error('超时'));
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-cmd')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '执行')!);
    await waitFor(() => expect(container.textContent).toContain('超时'));
  });

  it('stderr 非空时显示日志', async () => {
    pluginQuery.mockResolvedValue({
      columns: [],
      rows: [],
      elapsed_ms: 3,
      stderr: 'warning: x',
    });
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-cmd')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '执行')!);
    await waitFor(() => expect(container.textContent).toContain('warning: x'));
  });

  it('删除需确认', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    const btns = container.querySelectorAll('.plugin-item .icon-btn');
    fireEvent.click(btns[1]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.title).toBe('删除插件');
  });

  it('确认后删除', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelectorAll('.plugin-item .icon-btn')[1]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(pluginDelete).toHaveBeenCalledWith('p1'));
  });

  it('取消不删除', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelectorAll('.plugin-item .icon-btn')[1]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(false));
    expect(pluginDelete).not.toHaveBeenCalled();
  });

  it('编辑已有插件', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelectorAll('.plugin-item .icon-btn')[0]);
    const inputs = container.querySelectorAll('.plugin-form input');
    expect((inputs[0] as HTMLInputElement).value).toBe('ClickHouse');
  });

  it('关闭按钮关闭', async () => {
    open();
    const { container } = render(createElement(PluginDialog));
    await waitFor(() => expect(container.querySelector('.plugin-item')).toBeTruthy());
    fireEvent.click(container.querySelector('.dialog-header .icon-btn')!);
    expect(useApp.getState().pluginOpen).toBe(false);
  });
});

describe('ScheduleDialog', () => {
  const open = () => useApp.setState({ scheduleOpen: true });

  it('关闭时不渲染', () => {
    const { container } = render(createElement(ScheduleDialog));
    expect(container.querySelector('.schedule-modal')).toBeNull();
  });

  it('打开时加载任务', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    expect(container.textContent).toContain('每日备份');
  });

  it('空列表显示提示', async () => {
    taskList.mockResolvedValue([]);
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.textContent).toContain('还没有计划任务'));
  });

  it('任务行显示 cron / 库 / 状态', async () => {
    taskList.mockResolvedValue([
      { ...TASK, last_run: '2024-01-01', last_status: 'ok', last_message: '完成' },
    ]);
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-meta')).toBeTruthy());
    expect(container.textContent).toContain('0 3 * * *');
    expect(container.textContent).toContain('shop');
    expect(container.textContent).toContain('成功');
  });

  it('停用的任务有 off 样式', async () => {
    taskList.mockResolvedValue([{ ...TASK, enabled: false }]);
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    expect(container.querySelector('.task-row')!.className).toContain('off');
  });

  it('新建任务显示表单', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    expect(container.querySelector('.schedule-body')).toBeTruthy();
  });

  it('保存时名称空给提示', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    const nameInput = container.querySelector('.schedule-body input') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '  ' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('名称');
  });

  it('备份类型缺输出路径给提示', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('输出路径');
  });

  it('切到 SQL 类型显示 textarea', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    const radios = container.querySelectorAll('.schedule-body input[type="radio"]');
    fireEvent.click(radios[1]);
    expect(container.querySelector('.sched-sql')).toBeTruthy();
  });

  it('SQL 类型缺 SQL 给提示', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    fireEvent.click(container.querySelectorAll('.schedule-body input[type="radio"]')[1]);
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('SQL');
  });

  it('保存成功调用 taskSave', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    fireEvent.change(container.querySelector('.schedule-body input')!, {
      target: { value: '新任务' },
    });
    const pathInput = [...container.querySelectorAll('.schedule-body input')].find(
      (i) => (i as HTMLInputElement).placeholder?.includes('backup'),
    )!;
    fireEvent.change(pathInput, { target: { value: 'D:/b.sql' } });
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')!);
    await waitFor(() => expect(taskSave).toHaveBeenCalled());
    expect(taskSave.mock.calls[0][0].name).toBe('新任务');
  });

  it('cron 常用预设填充', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    const sel = container.querySelector('.path-row select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: '*/15 * * * *' } });
    const cronInput = [...container.querySelectorAll('.path-row input')][0] as HTMLInputElement;
    expect(cronInput.value).toBe('*/15 * * * *');
  });

  it('浏览按钮填输出路径', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '浏览…')!);
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
  });

  it('立即执行显示结果 toast', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '立即执行')!);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(useUi.getState().toasts[0].msg).toContain('完成');
  });

  it('立即执行失败显示失败 toast', async () => {
    taskRunNow.mockResolvedValue({ ok: false, message: '连接失败' });
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '立即执行')!);
    await waitFor(() => expect(useUi.getState().toasts[0]?.msg).toContain('连接失败'));
  });

  it('勾选框切换启用状态', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(container.querySelector('.task-row input[type="checkbox"]')!);
    await waitFor(() => expect(taskSave).toHaveBeenCalled());
    expect(taskSave.mock.calls[0][0].enabled).toBe(false);
  });

  it('编辑按钮进入表单', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '编辑')!);
    const nameInput = container.querySelector('.schedule-body input') as HTMLInputElement;
    expect(nameInput.value).toBe('每日备份');
  });

  it('删除需确认', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.title).toBe('删除任务');
  });

  it('确认后删除任务', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '删除')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    act(() => useUi.getState().resolveConfirm(true));
    await waitFor(() => expect(taskDelete).toHaveBeenCalledWith('t1'));
  });

  it('返回按钮退出表单', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '新建')!);
    fireEvent.click([...container.querySelectorAll('button')].find((b) => b.textContent === '返回')!);
    expect(container.querySelector('.schedule-list')).toBeTruthy();
  });

  it('关闭按钮关闭', async () => {
    open();
    const { container } = render(createElement(ScheduleDialog));
    await waitFor(() => expect(container.querySelector('.task-row')).toBeTruthy());
    fireEvent.click(container.querySelector('.dialog-header .icon-btn')!);
    expect(useApp.getState().scheduleOpen).toBe(false);
  });
});
