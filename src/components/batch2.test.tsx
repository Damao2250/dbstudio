import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 第 2 批新功能：数据生成器 / 数据分析 / 模式分析 / 角色管理。
 */

const {
  datagenKinds,
  datagenSuggest,
  datagenPreview,
  datagenInsert,
  dbProfile,
  dbAnalyze,
  roleList,
  roleCreate,
  roleDrop,
  roleGrant,
  roleRevoke,
  usersList,
} = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    datagenKinds: f(),
    datagenSuggest: f(),
    datagenPreview: f(),
    datagenInsert: f(),
    dbProfile: f(),
    dbAnalyze: f(),
    roleList: f(),
    roleCreate: f(),
    roleDrop: f(),
    roleGrant: f(),
    roleRevoke: f(),
    usersList: f(),
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.resolve(null),
  save: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const overrides: Record<string, unknown> = {
    datagenKinds,
    datagenSuggest,
    datagenPreview,
    datagenInsert,
    dbProfile,
    dbAnalyze,
    roleList,
    roleCreate,
    roleDrop,
    roleGrant,
    roleRevoke,
    usersList,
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

import { DataGenDialog } from './DataGenDialog';
import { ProfileDialog } from './ProfileDialog';
import { SchemaAnalysisDialog } from './SchemaAnalysisDialog';
import { RoleDialog } from './RoleDialog';
import { useUi } from '../lib/ui';

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLElement
    | undefined;

const KINDS: [string, string][] = [
  ['sequence', '序列'],
  ['integer', '整数'],
  ['decimal', '小数'],
  ['text', '文本'],
  ['enum', '枚举'],
  ['regex', '正则'],
  ['fixed', '固定值'],
  ['person_name', '姓名'],
  ['email', '电子邮箱'],
  ['date_time', '日期时间'],
  ['null', '空值'],
];

const COLS = [
  { name: 'id', type_name: 'int' },
  { name: 'name', type_name: 'varchar(50)' },
  { name: 'email', type_name: 'varchar(100)' },
];

beforeEach(() => {
  cleanup();
  datagenKinds.mockReset().mockResolvedValue(KINDS);
  datagenSuggest.mockReset().mockResolvedValue([
    ['id', 'sequence'],
    ['name', 'person_name'],
    ['email', 'email'],
  ]);
  datagenPreview.mockReset().mockResolvedValue([
    ['1', '王伟', 'a@b.com'],
    ['2', '李芳', 'c@d.com'],
  ]);
  datagenInsert.mockReset().mockResolvedValue(100);
  dbProfile.mockReset().mockResolvedValue({
    db: 'shop',
    table: 'orders',
    rows: 100,
    quality: 88,
    warnings: [],
    columns: [
      {
        column: 'id',
        type_name: 'int',
        total: 100,
        non_null: 100,
        nulls: 0,
        empty_strings: 0,
        distinct: 100,
        unique: 100,
        min: '1',
        max: '100',
        avg: 50.5,
        buckets: [
          { value: '1', count: 1 },
          { value: '2', count: 1 },
        ],
        buckets_truncated: false,
        quality: 100,
        issues: [],
      },
      {
        column: 'note',
        type_name: 'text',
        total: 100,
        non_null: 40,
        nulls: 60,
        empty_strings: 5,
        distinct: 3,
        unique: 0,
        min: null,
        max: null,
        avg: null,
        buckets: [{ value: 'x', count: 20 }],
        buckets_truncated: true,
        quality: 46,
        issues: ['空值率 60%', '空串率 5%'],
      },
    ],
  });
  dbAnalyze.mockReset().mockResolvedValue({
    db: 'shop',
    score: 72,
    errors: 1,
    warnings: 2,
    infos: 3,
    tables: [
      { table: 'orders', columns: 5, indexes: 2, has_pk: true, nullable_columns: 1 },
      { table: 'logs', columns: 3, indexes: 0, has_pk: false, nullable_columns: 3 },
    ],
    issues: [
      {
        severity: 'error',
        rule: 'no_primary_key',
        table: 'logs',
        target: '',
        message: '表 logs 没有主键',
        suggestion: '加一个自增主键',
      },
      {
        severity: 'warning',
        rule: 'redundant_index',
        table: 'orders',
        target: 'idx_a',
        message: '索引 idx_a 是 idx_b 的前缀',
        suggestion: '删除索引 idx_a',
      },
      {
        severity: 'info',
        rule: 'camel_case_column',
        table: 'orders',
        target: 'userName',
        message: '列名 userName 是驼峰式',
        suggestion: '用下划线式',
      },
    ],
  });
  roleList.mockReset().mockResolvedValue([
    { name: 'readonly', builtin: false, members: ['alice'] },
    { name: 'writer', builtin: false, members: [] },
  ]);
  roleCreate.mockReset().mockResolvedValue(undefined);
  roleDrop.mockReset().mockResolvedValue(undefined);
  roleGrant.mockReset().mockResolvedValue(undefined);
  roleRevoke.mockReset().mockResolvedValue(undefined);
  usersList.mockReset().mockResolvedValue([
    { name: 'alice', host: '%', is_super: false, can_login: true },
    { name: 'bob', host: '%', is_super: false, can_login: true },
  ]);
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
});

// ================================================================ 数据生成器

describe('DataGenDialog', () => {
  const open = (over: Record<string, unknown> = {}) =>
    render(
      createElement(DataGenDialog, {
        sessionId: 's1',
        db: 'shop',
        table: 'orders',
        columns: COLS,
        onClose: vi.fn(),
        onDone: vi.fn(),
        ...over,
      }),
    );

  it('加载生成器清单并按列类型推荐', async () => {
    const { container } = open();
    await waitFor(() => expect(datagenSuggest).toHaveBeenCalledWith('s1', 'shop', 'orders'));
    await waitFor(() => {
      const sels = container.querySelectorAll('.datagen-row select');
      expect(sels.length).toBe(3);
      expect((sels[0] as HTMLSelectElement).value).toBe('sequence');
      expect((sels[1] as HTMLSelectElement).value).toBe('person_name');
      expect((sels[2] as HTMLSelectElement).value).toBe('email');
    });
  });

  it('生成器下拉包含全部选项', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const opts = container.querySelectorAll('.datagen-row select')[0].querySelectorAll('option');
    expect(opts.length).toBe(KINDS.length);
  });

  it('推荐失败时回退到 text', async () => {
    datagenSuggest.mockRejectedValue(new Error('boom'));
    const { container } = open();
    await waitFor(() => {
      const sels = container.querySelectorAll('.datagen-row select');
      expect(sels.length).toBe(3);
      expect((sels[0] as HTMLSelectElement).value).toBe('text');
    });
  });

  it('预览调用后端并渲染表格', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    fireEvent.click(btn(container, '预览')!);
    await waitFor(() => expect(datagenPreview).toHaveBeenCalled());
    await waitFor(() => {
      const cells = [...container.querySelectorAll('.datagen-preview td')].map((t) => t.textContent);
      expect(cells).toContain('王伟');
    });
  });

  it('预览只取前 50 行', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const rowsInput = container.querySelector('.datagen-top input') as HTMLInputElement;
    fireEvent.change(rowsInput, { target: { value: '500' } });
    fireEvent.click(btn(container, '预览')!);
    await waitFor(() => expect(datagenPreview).toHaveBeenCalled());
    const spec = datagenPreview.mock.calls[0][0];
    expect(spec.rows).toBe(50);
  });

  it('预览失败显示错误', async () => {
    datagenPreview.mockRejectedValue(new Error('预览炸了'));
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    fireEvent.click(btn(container, '预览')!);
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('预览炸了');
    });
  });

  it('生成并插入成功后关闭', async () => {
    const onClose = vi.fn();
    const onDone = vi.fn();
    const { container } = open({ onClose, onDone });
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    fireEvent.click(btn(container, '生成并插入')!);
    await waitFor(() => expect(datagenInsert).toHaveBeenCalled());
    expect(datagenInsert.mock.calls[0][0]).toBe('s1');
    expect(datagenInsert.mock.calls[0][1]).toBe('shop');
    expect(datagenInsert.mock.calls[0][2]).toBe('orders');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalled();
  });

  it('插入失败显示错误且不关闭', async () => {
    const onClose = vi.fn();
    datagenInsert.mockRejectedValue(new Error('插入失败'));
    const { container } = open({ onClose });
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    fireEvent.click(btn(container, '生成并插入')!);
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('插入失败');
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('行数不能小于 1', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const rowsInput = container.querySelector('.datagen-top input') as HTMLInputElement;
    fireEvent.change(rowsInput, { target: { value: '0' } });
    expect(Number(rowsInput.value)).toBe(1);
  });

  it('切换生成器到 enum 显示参数输入', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const sel = container.querySelectorAll('.datagen-row select')[0] as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'enum' } });
    await waitFor(() => {
      const args = container.querySelectorAll('.datagen-args input');
      expect(args.length).toBeGreaterThan(0);
    });
  });

  it('切换生成器到 integer 显示 min/max', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const sel = container.querySelectorAll('.datagen-row select')[0] as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'integer' } });
    await waitFor(() => {
      const args = container.querySelectorAll('.datagen-args input.num');
      expect(args.length).toBe(2);
    });
  });

  it('切换生成器到 text 显示长度输入', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const sel = container.querySelectorAll('.datagen-row select')[0] as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'text' } });
    await waitFor(() => {
      const args = container.querySelectorAll('.datagen-args input.num');
      expect(args.length).toBe(1);
    });
  });

  it('enum 参数按逗号切分', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const sel = container.querySelectorAll('.datagen-row select')[0] as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'enum' } });
    await waitFor(() => expect(container.querySelectorAll('.datagen-args input').length).toBe(1));
    const argInput = container.querySelector('.datagen-args input') as HTMLInputElement;
    fireEvent.change(argInput, { target: { value: 'a, b ,c' } });
    fireEvent.click(btn(container, '生成并插入')!);
    await waitFor(() => expect(datagenInsert).toHaveBeenCalled());
    const spec = datagenInsert.mock.calls[0][3];
    expect(spec.columns[0].args).toEqual(['a', 'b', 'c']);
  });

  it('空值率可修改', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    const nr = container.querySelector('.datagen-row input[type="number"]') as HTMLInputElement;
    fireEvent.change(nr, { target: { value: '0.3' } });
    fireEvent.click(btn(container, '生成并插入')!);
    await waitFor(() => expect(datagenInsert).toHaveBeenCalled());
    expect(datagenInsert.mock.calls[0][3].columns[0].nullRatio).toBe(0.3);
  });

  it('Esc 关闭', async () => {
    const onClose = vi.fn();
    open({ onClose });
    await waitFor(() => expect(datagenSuggest).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('点遮罩关闭', async () => {
    const onClose = vi.fn();
    const { container } = open({ onClose });
    fireEvent.mouseDown(container.querySelector('.dialog-overlay')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('点关闭按钮关闭', async () => {
    const onClose = vi.fn();
    const { container } = open({ onClose });
    fireEvent.click(container.querySelector('.dialog-header .icon-btn')!);
    expect(onClose).toHaveBeenCalled();
  });

  it('预览里空值显示 NULL', async () => {
    datagenPreview.mockResolvedValue([['1', '', 'x@y.com']]);
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.datagen-row select').length).toBe(3));
    fireEvent.click(btn(container, '预览')!);
    await waitFor(() => {
      expect(container.querySelector('.datagen-preview td .dim')?.textContent).toBe('NULL');
    });
  });
});

// ================================================================ 数据分析

describe('ProfileDialog', () => {
  const open = (over: Record<string, unknown> = {}) =>
    render(
      createElement(ProfileDialog, {
        sessionId: 's1',
        db: 'shop',
        table: 'orders',
        onClose: vi.fn(),
        ...over,
      }),
    );

  it('加载并显示质量分与行数', async () => {
    const { container } = open();
    await waitFor(() => expect(dbProfile).toHaveBeenCalledWith('s1', 'shop', 'orders'));
    await waitFor(() => {
      expect(container.querySelector('.prof-score b')?.textContent).toBe('88');
      expect(container.textContent).toContain('100');
    });
  });

  it('渲染每列的统计', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.prof-col').length).toBe(2));
    const first = container.querySelectorAll('.prof-col')[0];
    expect(first.querySelector('.prof-col-name')?.textContent).toBe('id');
    expect(first.textContent).toContain('100');
  });

  it('显示问题标签', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.prof-issue').length).toBe(2));
    const txt = [...container.querySelectorAll('.prof-issue')].map((e) => e.textContent);
    expect(txt).toContain('空值率 60%');
  });

  it('点击列头展开值分布', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.prof-col').length).toBe(2));
    expect(container.querySelectorAll('.prof-bucket').length).toBe(0);
    fireEvent.click(container.querySelectorAll('.prof-col-hd')[0]);
    await waitFor(() => {
      expect(container.querySelectorAll('.prof-bucket').length).toBe(2);
    });
  });

  it('分布截断时显示提示', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.prof-col').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.prof-col-hd')[1]);
    await waitFor(() => {
      expect(container.querySelector('.prof-trunc')?.textContent).toContain('截断');
    });
  });

  it('加载失败显示错误', async () => {
    dbProfile.mockRejectedValue(new Error('分析失败'));
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('分析失败');
    });
  });

  it('警告列表渲染', async () => {
    dbProfile.mockResolvedValue({
      db: 'shop',
      table: 'orders',
      rows: 10,
      quality: 100,
      warnings: ['某列统计失败'],
      columns: [],
    });
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.prof-warn')?.textContent).toContain('某列统计失败');
    });
  });

  it('Esc 关闭', async () => {
    const onClose = vi.fn();
    open({ onClose });
    await waitFor(() => expect(dbProfile).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('质量分档位样式', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.prof-col').length).toBe(2));
    const qs = [...container.querySelectorAll('.prof-q')];
    expect(qs[0].className).toContain('q-good');
    expect(qs[1].className).toContain('q-bad');
  });
});

// ================================================================ 模式分析

describe('SchemaAnalysisDialog', () => {
  const open = (over: Record<string, unknown> = {}) =>
    render(
      createElement(SchemaAnalysisDialog, {
        sessionId: 's1',
        db: 'shop',
        onClose: vi.fn(),
        ...over,
      }),
    );

  it('加载并显示健康分与计数', async () => {
    const { container } = open();
    await waitFor(() => expect(dbAnalyze).toHaveBeenCalledWith('s1', 'shop'));
    await waitFor(() => {
      expect(container.querySelector('.prof-score b')?.textContent).toBe('72');
      expect(container.textContent).toContain('错误');
    });
  });

  it('渲染全部问题', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(3));
    expect(container.textContent).toContain('表 logs 没有主键');
  });

  it('按严重度筛选', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(3));
    fireEvent.click(container.querySelector('.sa-count.sev-error')!);
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(1));
    expect(container.textContent).toContain('没有主键');
  });

  it('再点一次取消筛选', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(3));
    fireEvent.click(container.querySelector('.sa-count.sev-error')!);
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(1));
    fireEvent.click(container.querySelector('.sa-count.sev-error')!);
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(3));
  });

  it('搜索过滤', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(3));
    const q = container.querySelector('.sa-search') as HTMLInputElement;
    fireEvent.change(q, { target: { value: 'logs' } });
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(1));
  });

  it('搜索无结果显示提示', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.sa-issue').length).toBe(3));
    const q = container.querySelector('.sa-search') as HTMLInputElement;
    fireEvent.change(q, { target: { value: 'zzzzz' } });
    await waitFor(() => {
      expect(container.querySelector('.sa-empty')?.textContent).toContain('没有匹配');
    });
  });

  it('无问题时显示通过提示', async () => {
    dbAnalyze.mockResolvedValue({
      db: 'shop',
      score: 100,
      errors: 0,
      warnings: 0,
      infos: 0,
      tables: [],
      issues: [],
    });
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.sa-empty')?.textContent).toContain('没有发现问题');
    });
  });

  it('表概览显示无主键标记', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.sa-table-row').length).toBe(2));
    expect(container.querySelector('.sa-nopk')?.textContent).toBe('无主键');
  });

  it('加载失败显示错误', async () => {
    dbAnalyze.mockRejectedValue(new Error('分析炸了'));
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('分析炸了');
    });
  });

  it('Esc 关闭', async () => {
    const onClose = vi.fn();
    open({ onClose });
    await waitFor(() => expect(dbAnalyze).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

// ================================================================ 角色管理

describe('RoleDialog', () => {
  const open = (over: Record<string, unknown> = {}) =>
    render(createElement(RoleDialog, { sessionId: 's1', onClose: vi.fn(), ...over }));

  it('加载角色与用户', async () => {
    const { container } = open();
    await waitFor(() => expect(roleList).toHaveBeenCalledWith('s1'));
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    expect(container.textContent).toContain('readonly');
    expect(container.textContent).toContain('writer');
  });

  it('点角色显示成员', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item')[0]);
    await waitFor(() => {
      expect(container.querySelector('.role-detail-hd')?.textContent).toBe('readonly');
      expect(container.textContent).toContain('alice');
    });
  });

  it('无成员时显示提示', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item')[1]);
    await waitFor(() => expect(container.textContent).toContain('还没有成员'));
  });

  it('创建角色', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    const inp = container.querySelector('.role-new input') as HTMLInputElement;
    fireEvent.change(inp, { target: { value: 'analyst' } });
    fireEvent.click(btn(container, '创建')!);
    await waitFor(() => expect(roleCreate).toHaveBeenCalledWith('s1', { name: 'analyst' }));
  });

  it('创建后清空输入并刷新', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    const inp = container.querySelector('.role-new input') as HTMLInputElement;
    fireEvent.change(inp, { target: { value: 'analyst' } });
    fireEvent.click(btn(container, '创建')!);
    await waitFor(() => expect(roleCreate).toHaveBeenCalled());
    await waitFor(() => expect(inp.value).toBe(''));
    expect(roleList.mock.calls.length).toBeGreaterThan(1);
  });

  it('创建失败显示错误', async () => {
    roleCreate.mockRejectedValue(new Error('创建失败'));
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    const inp = container.querySelector('.role-new input') as HTMLInputElement;
    fireEvent.change(inp, { target: { value: 'x' } });
    fireEvent.click(btn(container, '创建')!);
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('创建失败');
    });
  });

  it('空名不能创建', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    const createBtn = btn(container, '创建')!;
    expect(createBtn.hasAttribute('disabled')).toBe(true);
  });

  it('删除角色需确认', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item .icon-btn.danger')[0]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.message).toContain('readonly');
  });

  it('确认后删除角色', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item .icon-btn.danger')[0]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    useUi.getState().confirmReq?.resolve(true);
    await waitFor(() => expect(roleDrop).toHaveBeenCalledWith('s1', 'readonly'));
  });

  it('取消则不删除', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item .icon-btn.danger')[0]);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    useUi.getState().confirmReq?.resolve(false);
    expect(roleDrop).not.toHaveBeenCalled();
  });

  it('授予角色给用户', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item')[0]);
    await waitFor(() => expect(container.querySelector('.role-grant select')).toBeTruthy());
    const sel = container.querySelector('.role-grant select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'bob' } });
    fireEvent.click(btn(container, '授予')!);
    await waitFor(() => expect(roleGrant).toHaveBeenCalledWith('s1', 'readonly', 'bob'));
  });

  it('回收成员', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item')[0]);
    await waitFor(() => expect(container.querySelector('.role-member')).toBeTruthy());
    fireEvent.click(btn(container.querySelector('.role-member') as HTMLElement, '回收')!);
    await waitFor(() => expect(roleRevoke).toHaveBeenCalledWith('s1', 'readonly', 'alice'));
  });

  it('授予失败显示错误', async () => {
    roleGrant.mockRejectedValue(new Error('授予失败'));
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item')[0]);
    await waitFor(() => expect(container.querySelector('.role-grant select')).toBeTruthy());
    const sel = container.querySelector('.role-grant select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'bob' } });
    fireEvent.click(btn(container, '授予')!);
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('授予失败');
    });
  });

  it('没有角色时显示说明', async () => {
    roleList.mockResolvedValue([]);
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.role-empty')?.textContent).toContain('没有角色');
    });
  });

  it('用户列表加载失败不影响角色显示', async () => {
    usersList.mockRejectedValue(new Error('无权限'));
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
  });

  it('Esc 关闭', async () => {
    const onClose = vi.fn();
    open({ onClose });
    await waitFor(() => expect(roleList).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('已授予的用户不出现在下拉里', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.role-item').length).toBe(2));
    fireEvent.click(container.querySelectorAll('.role-item')[0]);
    await waitFor(() => expect(container.querySelector('.role-grant select')).toBeTruthy());
    const opts = [...(container.querySelector('.role-grant select') as HTMLSelectElement).options]
      .map((o) => o.value)
      .filter(Boolean);
    expect(opts).toEqual(['bob']);
  });
});
