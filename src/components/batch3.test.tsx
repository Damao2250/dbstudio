import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 第 3 批新功能：数据模型器 / BI 工作区 / 调试器。
 */

const {
  modelList,
  modelSave,
  modelDelete,
  modelBuild,
  modelAutoLayout,
  modelCompare,
  modelConvert,
  modelToSql,
  modelKinds,
  dashboardList,
  dashboardSave,
  dashboardDelete,
  dashboardDuplicate,
  dashboardWidgetKinds,
  dashboardPalettes,
  dashboardAutoArrange,
  dashboardRunWidget,
  debugRoutines,
  debugRun,
  debugScript,
} = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    modelList: f(),
    modelSave: f(),
    modelDelete: f(),
    modelBuild: f(),
    modelAutoLayout: f(),
    modelCompare: f(),
    modelConvert: f(),
    modelToSql: f(),
    modelKinds: f(),
    dashboardList: f(),
    dashboardSave: f(),
    dashboardDelete: f(),
    dashboardDuplicate: f(),
    dashboardWidgetKinds: f(),
    dashboardPalettes: f(),
    dashboardAutoArrange: f(),
    dashboardRunWidget: f(),
    debugRoutines: f(),
    debugRun: f(),
    debugScript: f(),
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
    modelList,
    modelSave,
    modelDelete,
    modelBuild,
    modelAutoLayout,
    modelCompare,
    modelConvert,
    modelToSql,
    modelKinds,
    dashboardList,
    dashboardSave,
    dashboardDelete,
    dashboardDuplicate,
    dashboardWidgetKinds,
    dashboardPalettes,
    dashboardAutoArrange,
    dashboardRunWidget,
    debugRoutines,
    debugRun,
    debugScript,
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

import { ModelDialog } from './ModelDialog';
import { DashboardDialog } from './DashboardDialog';
import { DebuggerDialog } from './DebuggerDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import type { Dashboard, ModelDoc, Routine } from '../lib/types';

const btn = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLElement
    | undefined;

const MODEL_KINDS: [string, string][] = [
  ['conceptual', '概念模型'],
  ['logical', '逻辑模型'],
  ['physical_relational', '物理模型（关系型）'],
  ['physical_dimensional', '物理模型（维度）'],
  ['physical_warehouse', '物理模型（数据仓库）'],
];

const WIDGET_KINDS: [string, string][] = [
  ['bar', '柱状图'],
  ['line', '折线图'],
  ['pie', '饼图'],
  ['donut', '环形图'],
  ['table', '表格'],
  ['kpi', '指标卡'],
  ['text', '文本'],
];

const PALETTES: [string, string[]][] = [
  ['default', ['#4c8dff', '#4ec9b0', '#dcdcaa', '#ce9178', '#c586c0', '#9cdcfe']],
  ['warm', ['#e06c75', '#e5c07b', '#d19a66', '#98c379', '#56b6c2', '#c678dd']],
];

function model(over: Partial<ModelDoc> = {}): ModelDoc {
  return {
    id: 'm1',
    name: 'shop 模型',
    kind: 'physical_relational',
    conn_id: '',
    db: 'shop',
    updated_at: 0,
    tables: [
      {
        name: 'users',
        label: 'users',
        x: 40,
        y: 40,
        columns: [
          { name: 'id', type_name: 'int', primary: true, nullable: false },
          { name: 'name', type_name: 'varchar(50)', primary: false, nullable: true },
        ],
      },
      {
        name: 'orders',
        label: 'orders',
        x: 40,
        y: 240,
        columns: [
          { name: 'id', type_name: 'int', primary: true, nullable: false },
          { name: 'user_id', type_name: 'int', primary: false, nullable: true },
        ],
      },
    ],
    relations: [
      {
        from: 'orders',
        from_column: 'user_id',
        to: 'users',
        to_column: 'id',
        inferred: false,
      },
    ],
    zoom: 1,
    ...over,
  };
}

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    id: 'd1',
    name: '销售看板',
    description: '',
    widgets: [
      {
        id: 'w1',
        title: '订单状态',
        kind: 'bar',
        sql: 'SELECT status, COUNT(*) FROM orders GROUP BY status',
        x: 0,
        y: 0,
        w: 6,
        h: 4,
        palette: '',
      },
    ],
    refresh: 'manual',
    interval_secs: 60,
    theme: 'dark',
    updated_at: 0,
    ...over,
  };
}

const ROUTINE: Routine = {
  name: 'sp_demo',
  kind: 'procedure',
  params: [
    { name: 'p_id', type_name: 'int', mode: 'IN', ordinal: 1 },
    { name: 'p_name', type_name: 'varchar(50)', mode: 'IN', ordinal: 2 },
  ],
  returns: '',
  body: 'SELECT 1;\nINSERT INTO t VALUES (1);',
  comment: '演示过程',
};

beforeEach(() => {
  cleanup();
  modelList.mockReset().mockResolvedValue([model()]);
  modelSave.mockReset().mockImplementation((d: ModelDoc) => Promise.resolve(d));
  modelDelete.mockReset().mockResolvedValue(undefined);
  modelBuild.mockReset().mockResolvedValue(model({ id: 'm2', name: 'new' }));
  modelAutoLayout.mockReset().mockImplementation((d: ModelDoc) => Promise.resolve(d));
  modelCompare.mockReset().mockResolvedValue({
    left: '演示模型',
    right: '另一个模型',
    tables: [
      {
        name: 'orders',
        change: 'changed',
        before: null,
        after: null,
        columns: [
          { name: 'amount', change: 'changed', before: { name: 'amount', type_name: 'int' }, after: { name: 'amount', type_name: 'decimal' } },
        ],
      },
    ],
    relations: [],
    summary: {
      tables_added: 0,
      tables_removed: 0,
      tables_changed: 1,
      tables_same: 0,
      columns_added: 0,
      columns_removed: 0,
      columns_changed: 1,
      relations_added: 0,
      relations_removed: 0,
    },
  });
  modelConvert.mockReset().mockImplementation((d: ModelDoc, target: string) =>
    Promise.resolve({ ...d, kind: target as ModelDoc['kind'] }),
  );
  modelToSql.mockReset().mockResolvedValue('CREATE TABLE `orders` (`id` bigint NOT NULL);');
  modelKinds.mockReset().mockResolvedValue(MODEL_KINDS);

  dashboardList.mockReset().mockResolvedValue([dashboard()]);
  dashboardSave.mockReset().mockImplementation((d: Dashboard) => Promise.resolve(d));
  dashboardDelete.mockReset().mockResolvedValue(undefined);
  dashboardDuplicate.mockReset().mockResolvedValue(dashboard({ id: 'd2', name: '副本' }));
  dashboardWidgetKinds.mockReset().mockResolvedValue(WIDGET_KINDS);
  dashboardPalettes.mockReset().mockResolvedValue(PALETTES);
  dashboardAutoArrange.mockReset().mockImplementation((d: Dashboard) => Promise.resolve(d));
  dashboardRunWidget.mockReset().mockResolvedValue([
    ['status', 'cnt'],
    [
      [{ t: 'Text', v: 'paid' }, { t: 'Int', v: 10 }],
      [{ t: 'Text', v: 'open' }, { t: 'Int', v: 5 }],
    ],
  ]);

  debugRoutines.mockReset().mockResolvedValue([ROUTINE]);
  debugRun.mockReset().mockResolvedValue({
    routine: 'sp_demo',
    call_sql: 'CALL `shop`.`sp_demo`(1, \'\')',
    steps: [
      {
        index: 0,
        sql: 'CALL `shop`.`sp_demo`(1, \'\')',
        ok: true,
        affected: 0,
        rows: [],
        columns: [],
        elapsed_ms: 3,
      },
      {
        index: 1,
        sql: 'SELECT 1',
        ok: true,
        affected: 1,
        rows: [[{ t: 'Int', v: 1 }]],
        columns: ['1'],
        elapsed_ms: 1,
      },
    ],
    rolled_back: true,
    error: '',
  });
  debugScript.mockReset().mockResolvedValue('BEGIN;\nCALL x();\nROLLBACK;');

  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  useApp.setState({
    session: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' },
    sessions: { c1: { session_id: 's1', kind: 'mysql', version: '8.0.45', database: 'shop' } },
    activeConnId: 'c1',
  });
});

// ================================================================ 数据模型器

describe('ModelDialog', () => {
  const open = (over: Record<string, unknown> = {}) =>
    render(createElement(ModelDialog, { onClose: vi.fn(), ...over }));

  it('加载模型列表并选中第一个', async () => {
    const { container } = open();
    await waitFor(() => expect(modelList).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.model-item').length).toBe(1));
    expect(container.querySelector('.model-item.active')).toBeTruthy();
  });

  it('渲染表节点与列', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.model-node').length).toBe(2));
    const txt = container.querySelector('.model-canvas')?.textContent ?? '';
    expect(txt).toContain('users');
    expect(txt).toContain('user_id');
  });

  it('渲染关系连线', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.model-edge').length).toBe(1));
  });

  it('推断关系用虚线样式', async () => {
    modelList.mockResolvedValue([
      model({
        relations: [
          {
            from: 'orders',
            from_column: 'user_id',
            to: 'users',
            to_column: 'id',
            inferred: true,
          },
        ],
      }),
    ]);
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.model-edge.inferred')).toBeTruthy();
    });
  });

  it('自动布局调用后端', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.model-node').length).toBe(2));
    fireEvent.click(btn(container, '自动布局')!);
    await waitFor(() => expect(modelAutoLayout).toHaveBeenCalled());
  });

  it('缩放按钮改变百分比', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-zoom')).toBeTruthy());
    expect(container.querySelector('.model-zoom')?.textContent).toBe('100%');
    fireEvent.click(container.querySelectorAll('.model-toolbar button')[1]);
    await waitFor(() => {
      expect(container.querySelector('.model-zoom')?.textContent).toBe('110%');
    });
  });

  it('重置视图回到 100%', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-zoom')).toBeTruthy());
    fireEvent.click(container.querySelectorAll('.model-toolbar button')[1]);
    await waitFor(() => {
      expect(container.querySelector('.model-zoom')?.textContent).toBe('110%');
    });
    fireEvent.click(btn(container, '重置视图')!);
    await waitFor(() => {
      expect(container.querySelector('.model-zoom')?.textContent).toBe('100%');
    });
  });

  it('改名后出现未保存标记', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-name')).toBeTruthy());
    const inp = container.querySelector('.model-name') as HTMLInputElement;
    fireEvent.change(inp, { target: { value: '新名字' } });
    await waitFor(() => expect(container.querySelector('.dirty-dot')).toBeTruthy());
  });

  it('保存调用后端并清掉未保存标记', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-name')).toBeTruthy());
    fireEvent.change(container.querySelector('.model-name')!, { target: { value: 'X' } });
    await waitFor(() => expect(container.querySelector('.dirty-dot')).toBeTruthy());
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(modelSave).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.dirty-dot')).toBeFalsy());
  });

  it('没改动时保存按钮禁用', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-name')).toBeTruthy());
    expect(btn(container, '保存')!.hasAttribute('disabled')).toBe(true);
  });

  it('删除模型需确认', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.model-item').length).toBe(1));
    fireEvent.click(container.querySelector('.model-item .icon-btn.danger')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    expect(useUi.getState().confirmReq?.message).toContain('shop 模型');
  });

  it('确认后删除模型', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.model-item').length).toBe(1));
    fireEvent.click(container.querySelector('.model-item .icon-btn.danger')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    useUi.getState().confirmReq?.resolve(true);
    await waitFor(() => expect(modelDelete).toHaveBeenCalledWith('m1'));
  });

  it('从数据库生成模型', async () => {
    modelList.mockResolvedValue([]);
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-build')).toBeTruthy());
    fireEvent.click(btn(container, '生成')!);
    await waitFor(() => expect(modelBuild).toHaveBeenCalled());
    expect(modelBuild.mock.calls[0][1]).toBe('shop');
  });

  it('没有模型时显示提示', async () => {
    modelList.mockResolvedValue([]);
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.model-side-empty')?.textContent).toContain('还没有模型');
    });
  });

  it('模型类型下拉包含 5 种', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-toolbar select')).toBeTruthy());
    const opts = (container.querySelector('.model-toolbar select') as HTMLSelectElement).options;
    expect(opts.length).toBe(5);
  });

  it('比较模型显示差异摘要', async () => {
    modelList.mockResolvedValue([model(), model({ id: 'm2', name: '另一个模型' })]);
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-toolbar')).toBeTruthy());
    fireEvent.click(btn(container, '比较')!);
    await waitFor(() => expect(container.querySelector('.model-diff-modal')).toBeTruthy());
    fireEvent.click(btn(container, '开始比较')!);
    await waitFor(() => expect(modelCompare).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toContain('表 ~1'));
    expect(container.textContent).toContain('amount');
  });

  it('转换模型调用后端并标记未保存', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-toolbar')).toBeTruthy());
    fireEvent.click(btn(container, '转换')!);
    await waitFor(() => expect(container.querySelector('.model-convert-modal')).toBeTruthy());
    const sel = container.querySelector('.model-convert-modal select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'logical' } });
    const convertBtn = container.querySelector(
      '.model-convert-modal .dialog-footer button.primary',
    ) as HTMLElement;
    fireEvent.click(convertBtn);
    await waitFor(() => expect(modelConvert).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.dirty-dot')).toBeTruthy());
  });

  it('导出 SQL 显示脚本', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-toolbar')).toBeTruthy());
    fireEvent.click(btn(container, '导出 SQL')!);
    await waitFor(() => expect(modelToSql).toHaveBeenCalled());
    await waitFor(() =>
      expect(container.querySelector('.model-sql-pre')?.textContent).toContain('CREATE TABLE'),
    );
  });

  it('Esc 关闭', async () => {
    const onClose = vi.fn();
    open({ onClose });
    await waitFor(() => expect(modelList).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('加载失败显示错误', async () => {
    modelList.mockRejectedValue(new Error('加载炸了'));
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('加载炸了');
    });
  });

  it('维度模型标记事实表', async () => {
    modelList.mockResolvedValue([
      model({
        kind: 'physical_dimensional',
        tables: [
          { name: 'users', x: 0, y: 0, columns: [{ name: 'id', primary: true }] },
          { name: 'sales', x: 0, y: 200, is_fact: true, columns: [{ name: 'id', primary: true }] },
        ],
        relations: [],
      }),
    ]);
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.model-node.fact')).toBeTruthy());
  });

  it('数仓模型显示分层标签', async () => {
    modelList.mockResolvedValue([
      model({
        kind: 'physical_warehouse',
        tables: [{ name: 'ods_orders', x: 0, y: 0, layer: 'ODS', columns: [] }],
        relations: [],
      }),
    ]);
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.model-canvas')?.textContent).toContain('ODS');
    });
  });
});

// ================================================================ BI 工作区

describe('DashboardDialog', () => {
  const open = (over: Record<string, unknown> = {}) =>
    render(createElement(DashboardDialog, { onClose: vi.fn(), ...over }));

  it('加载仪表板列表', async () => {
    const { container } = open();
    await waitFor(() => expect(dashboardList).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.bi-item').length).toBe(1));
    expect(container.textContent).toContain('销售看板');
  });

  it('渲染卡片标题', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.bi-card').length).toBe(1));
    expect(container.querySelector('.bi-card-title')?.textContent).toBe('订单状态');
  });

  it('手动刷新执行卡片 SQL', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.bi-card').length).toBe(1));
    fireEvent.click(btn(container, '刷新数据')!);
    await waitFor(() => expect(dashboardRunWidget).toHaveBeenCalled());
    expect(dashboardRunWidget.mock.calls[0][0]).toBe('s1');
  });

  it('打开时刷新策略自动执行', async () => {
    dashboardList.mockResolvedValue([dashboard({ refresh: 'on_open' })]);
    open();
    await waitFor(() => expect(dashboardRunWidget).toHaveBeenCalled());
  });

  it('手动策略不自动执行', async () => {
    open();
    await waitFor(() => expect(dashboardList).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 60));
    expect(dashboardRunWidget).not.toHaveBeenCalled();
  });

  it('新建仪表板', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.bi-side-hd')).toBeTruthy());
    fireEvent.click(container.querySelector('.bi-side-hd .icon-btn')!);
    await waitFor(() => {
      expect((container.querySelector('.bi-name') as HTMLInputElement).value).toBe('新仪表板');
    });
  });

  it('添加卡片', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.bi-add')).toBeTruthy());
    const sel = container.querySelector('.bi-add') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'pie' } });
    await waitFor(() => expect(container.querySelectorAll('.bi-card').length).toBe(2));
  });

  it('删除卡片', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.bi-card').length).toBe(1));
    fireEvent.click(container.querySelector('.bi-card .icon-btn.danger')!);
    await waitFor(() => expect(container.querySelectorAll('.bi-card').length).toBe(0));
  });

  it('编辑卡片打开面板', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.bi-card').length).toBe(1));
    fireEvent.click(container.querySelector('.bi-card .icon-btn')!);
    await waitFor(() => expect(container.querySelector('.bi-edit')).toBeTruthy());
  });

  it('编辑面板改标题生效', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.bi-card').length).toBe(1));
    fireEvent.click(container.querySelector('.bi-card .icon-btn')!);
    await waitFor(() => expect(container.querySelector('.bi-edit')).toBeTruthy());
    const inp = container.querySelector('.bi-edit input') as HTMLInputElement;
    fireEvent.change(inp, { target: { value: '改过的标题' } });
    await waitFor(() => {
      expect(container.querySelector('.bi-card-title')?.textContent).toBe('改过的标题');
    });
  });

  it('保存仪表板', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.bi-name')).toBeTruthy());
    fireEvent.change(container.querySelector('.bi-name')!, { target: { value: 'X' } });
    await waitFor(() => expect(container.querySelector('.dirty-dot')).toBeTruthy());
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(dashboardSave).toHaveBeenCalled());
  });

  it('自动排布调用后端', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.bi-toolbar')).toBeTruthy());
    fireEvent.click(btn(container, '自动排布')!);
    await waitFor(() => expect(dashboardAutoArrange).toHaveBeenCalled());
  });

  it('复制仪表板', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.bi-item').length).toBe(1));
    fireEvent.click(container.querySelectorAll('.bi-item .icon-btn')[0]);
    await waitFor(() => expect(dashboardDuplicate).toHaveBeenCalledWith('d1'));
    await waitFor(() => expect(container.querySelectorAll('.bi-item').length).toBe(2));
  });

  it('删除仪表板需确认', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.bi-item').length).toBe(1));
    fireEvent.click(container.querySelector('.bi-item .icon-btn.danger')!);
    await waitFor(() => expect(useUi.getState().confirmReq).toBeTruthy());
    useUi.getState().confirmReq?.resolve(true);
    await waitFor(() => expect(dashboardDelete).toHaveBeenCalledWith('d1'));
  });

  it('没有仪表板时显示提示', async () => {
    dashboardList.mockResolvedValue([]);
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.bi-side-empty')?.textContent).toContain('还没有仪表板');
    });
  });

  it('KPI 卡片显示数值', async () => {
    dashboardList.mockResolvedValue([
      dashboard({
        widgets: [
          {
            id: 'k1',
            title: '总订单',
            kind: 'kpi',
            sql: 'SELECT COUNT(*) FROM orders',
            x: 0,
            y: 0,
            w: 3,
            h: 2,
            prefix: '¥',
            suffix: ' 单',
          },
        ],
      }),
    ]);
    dashboardRunWidget.mockResolvedValue([['cnt'], [[{ t: 'Int', v: 1234 }]]]);
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.bi-card')).toBeTruthy());
    fireEvent.click(btn(container, '刷新数据')!);
    await waitFor(() => expect(container.querySelector('.bi-kpi')).toBeTruthy());
    expect(container.querySelector('.bi-kpi')?.textContent).toContain('¥');
  });

  it('文本卡片显示正文', async () => {
    dashboardList.mockResolvedValue([
      dashboard({
        widgets: [
          { id: 't1', title: '说明', kind: 'text', text: '这是一段说明', x: 0, y: 0, w: 6, h: 2 },
        ],
      }),
    ]);
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.bi-text')?.textContent).toBe('这是一段说明');
    });
  });

  it('卡片 SQL 失败显示错误', async () => {
    dashboardRunWidget.mockRejectedValue(new Error('SQL 炸了'));
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.bi-card')).toBeTruthy());
    fireEvent.click(btn(container, '刷新数据')!);
    await waitFor(() => {
      expect(container.querySelector('.bi-err')?.textContent).toContain('SQL 炸了');
    });
  });

  it('未连接时提示无法取数', async () => {
    useApp.setState({ session: null });
    const { container } = open();
    await waitFor(() => {
      expect(container.textContent).toContain('未连接数据库');
    });
  });

  it('Esc 关闭', async () => {
    const onClose = vi.fn();
    open({ onClose });
    await waitFor(() => expect(dashboardList).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('定时刷新策略显示间隔输入', async () => {
    dashboardList.mockResolvedValue([dashboard({ refresh: 'interval', interval_secs: 30 })]);
    const { container } = open();
    await waitFor(() => expect(container.querySelector('.bi-interval')).toBeTruthy());
    expect((container.querySelector('.bi-interval') as HTMLInputElement).value).toBe('30');
  });
});

// ================================================================ 调试器

describe('DebuggerDialog', () => {
  const open = (over: Record<string, unknown> = {}) =>
    render(createElement(DebuggerDialog, { db: 'shop', onClose: vi.fn(), ...over }));

  it('加载例程列表', async () => {
    const { container } = open();
    await waitFor(() => expect(debugRoutines).toHaveBeenCalledWith('s1', 'shop'));
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    expect(container.textContent).toContain('sp_demo');
  });

  it('选中例程显示参数', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    await waitFor(() => expect(container.querySelectorAll('.dbg-param').length).toBe(2));
  });

  it('选中例程显示定义体', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    await waitFor(() => {
      expect(container.querySelector('.dbg-pre')?.textContent).toContain('SELECT 1');
    });
  });

  it('执行调试并显示步骤', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    await waitFor(() => expect(btn(container, '执行')).toBeTruthy());
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(debugRun).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.dbg-step').length).toBe(2));
  });

  it('显示已回滚标记', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(container.querySelector('.dbg-rb')?.textContent).toBe('已回滚'));
  });

  it('参数值传给后端', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    await waitFor(() => expect(container.querySelectorAll('.dbg-param input').length).toBe(2));
    fireEvent.change(container.querySelectorAll('.dbg-param input')[0], {
      target: { value: '42' },
    });
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(debugRun).toHaveBeenCalled());
    const opts = debugRun.mock.calls[0][3];
    expect(opts.args[0]).toBe('42');
  });

  it('回滚开关默认开启且可关', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    await waitFor(() => expect(container.querySelector('.dbg-rollback')).toBeTruthy());
    const cb = container.querySelector('.dbg-rollback input') as HTMLInputElement;
    expect(cb.checked).toBe(true);
    fireEvent.click(cb);
    await waitFor(() => expect(cb.checked).toBe(false));
  });

  it('关掉回滚后传给后端 false', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(container.querySelector('.dbg-rollback input')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(debugRun).toHaveBeenCalled());
    expect(debugRun.mock.calls[0][3].rollback).toBe(false);
  });

  it('复制调试脚本', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '复制调试脚本')!);
    await waitFor(() => expect(debugScript).toHaveBeenCalled());
    // 必须带上 sessionId，否则后端拿不到连接
    expect(debugScript.mock.calls[0][0]).toBe('s1');
  });

  it('搜索过滤例程', async () => {
    debugRoutines.mockResolvedValue([
      ROUTINE,
      { ...ROUTINE, name: 'sp_other', comment: '别的' },
    ]);
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(2));
    fireEvent.change(container.querySelector('.dbg-filter')!, { target: { value: 'other' } });
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
  });

  it('没有例程时显示提示', async () => {
    debugRoutines.mockResolvedValue([]);
    const { container } = open();
    await waitFor(() => {
      expect(container.querySelector('.dbg-empty')?.textContent).toContain('没有可调试的例程');
    });
  });

  it('执行失败显示错误', async () => {
    debugRun.mockResolvedValue({
      routine: 'sp_demo',
      call_sql: 'CALL x()',
      steps: [
        { index: 0, sql: 'CALL x()', ok: false, error: '过程不存在', affected: 0, rows: [], columns: [], elapsed_ms: 1 },
      ],
      rolled_back: true,
      error: '过程不存在',
    });
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('过程不存在');
    });
  });

  it('步骤结果集渲染成表格', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(container.querySelector('.dbg-step-rows')).toBeTruthy());
  });

  it('Esc 关闭', async () => {
    const onClose = vi.fn();
    open({ onClose });
    await waitFor(() => expect(debugRoutines).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  // ---- review 回归 ----

  it('默认不勾「模拟执行过程体」，避免和 CALL 一起跑两遍', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(debugRun).toHaveBeenCalled());
    expect(debugRun.mock.calls[0][3].stepBody ?? false).toBe(false);
  });

  it('勾「模拟执行过程体」后传给后端 stepBody=true', async () => {
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    await waitFor(() => expect(container.querySelectorAll('.dbg-rollback').length).toBe(2));
    // 第二个开关是「模拟执行过程体」
    fireEvent.click(container.querySelectorAll('.dbg-rollback input')[1]);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(debugRun).toHaveBeenCalled());
    expect(debugRun.mock.calls[0][3].stepBody).toBe(true);
  });

  it('模拟执行时显示「模拟执行」标记', async () => {
    debugRun.mockResolvedValue({
      routine: 'sp_demo',
      call_sql: '',
      steps: [{ index: 0, sql: 'SELECT 1', ok: true, affected: 0, rows: [], columns: [], elapsed_ms: 1 }],
      rolled_back: true,
      in_transaction: true,
      simulated: true,
      error: '',
    });
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => expect(container.querySelector('.dbg-sim')?.textContent).toBe('模拟执行'));
  });

  it('没开成事务时显示「未受事务保护」', async () => {
    debugRun.mockResolvedValue({
      routine: 'sp_demo',
      call_sql: 'CALL x()',
      steps: [{ index: 0, sql: 'CALL x()', ok: true, affected: 0, rows: [], columns: [], elapsed_ms: 1 }],
      rolled_back: false,
      in_transaction: false,
      simulated: false,
      error: '',
    });
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => {
      expect(container.querySelector('.dbg-notx')?.textContent).toBe('未受事务保护');
    });
  });

  it('回滚失败时不能显示「已回滚」', async () => {
    debugRun.mockResolvedValue({
      routine: 'sp_demo',
      call_sql: 'CALL x()',
      steps: [{ index: 0, sql: 'CALL x()', ok: true, affected: 0, rows: [], columns: [], elapsed_ms: 1 }],
      rolled_back: false,
      in_transaction: false,
      simulated: false,
      error: '无法开启事务，语句已直接执行（未受回滚保护）',
    });
    const { container } = open();
    await waitFor(() => expect(container.querySelectorAll('.dbg-item').length).toBe(1));
    fireEvent.click(container.querySelector('.dbg-item')!);
    fireEvent.click(btn(container, '执行')!);
    await waitFor(() => {
      expect(container.querySelector('.dialog-msg')?.textContent).toContain('未受回滚保护');
    });
    expect(container.querySelector('.dbg-rb'), '不该显示已回滚').toBeFalsy();
  });
});
