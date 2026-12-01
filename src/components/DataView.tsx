import { useState } from 'react';
import { useApp, type Tab } from '../store/app';
import { ResultGrid } from './ResultGrid';
import { ExportDialog } from './ExportDialog';
import { ChartView } from './ChartView';
import { Icon } from './Icon';
import { quoteIdent } from '../lib/filter';
import { useDialogKeys } from '../lib/useDialogKeys';
import { toggleSort } from '../lib/sort';
import { AdvancedFilterDialog } from './AdvancedFilterDialog';
import { FormView } from './FormView';
import { MongoJsonView } from './MongoJsonView';
import { RedisEditorDialog } from './RedisEditorDialog';
import { countConds } from '../lib/advFilter';

/** 系统库一律只读，避免误改 */
const SYSTEM_DBS = ['information_schema', 'performance_schema', 'mysql', 'sys', 'pg_catalog'];

export function DataView({ tab }: { tab: Tab }) {
  const version = useApp((s) => s.version);
  const sessions = useApp((s) => s.sessions);
  const activeSession = useApp((s) => s.session);
  // 数据标签可能属于非活动连接：方言 / 会话必须按标签自己的连接取。
  const tabSession = tab.connId ? (sessions[tab.connId] ?? activeSession) : activeSession;
  const kind = tabSession?.kind ?? 'mysql';
  const loadData = useApp((s) => s.loadData);
  const updateCell = useApp((s) => s.updateCell);
  const deleteRow = useApp((s) => s.deleteRow);
  const deleteRows = useApp((s) => s.deleteRows);
  const insertRow = useApp((s) => s.insertRow);
  const patchTab = useApp((s) => s.patchTab);
  const setColFilter = useApp((s) => s.setColFilter);
  const setColumnFilter = useApp((s) => s.setColumnFilter);
  const removeColumnFilter = useApp((s) => s.removeColumnFilter);
  const clearColumnFilters = useApp((s) => s.clearColumnFilters);
  const setAdvFilter = useApp((s) => s.setAdvFilter);
  const sessionId = tabSession?.session_id ?? '';
  const readOnlyKind = kind === 'mongodb' || kind === 'redis';

  const [filter, setFilter] = useState(tab.data?.filter ?? '');
  const [exportOpen, setExportOpen] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [redisOpen, setRedisOpen] = useState(false);
  /** 网格 / 表单视图切换（对齐 Navicat） */
  const [viewMode, setViewMode] = useState<'grid' | 'form' | 'json'>('grid');
  const [formRow, setFormRow] = useState(0);
  const [newValues, setNewValues] = useState<Record<string, string>>({});
  const insertRef = useDialogKeys(() => setInsertOpen(false));

  const d = tab.data;
  if (!d) return <div className="grid-empty">加载中…</div>;

  const page = Math.floor(d.offset / d.limit) + 1;
  // total 未知（COUNT 失败或大表跳过计数）时不能把翻页按钮全禁掉，
  // 用「当前页是否满」来推断还有没有下一页
  const totalKnown = d.total != null;
  const pages = totalKnown ? Math.max(1, Math.ceil(d.total! / d.limit)) : null;
  const hasNext = totalKnown
    ? d.offset + d.limit < d.total!
    : d.rows.length >= d.limit;

  const quote = (s: string) => quoteIdent(s, kind);

  /**
   * 排序。
   * - additive=false 且 dir 未指定：在升/降之间切换（点表头）
   * - dir 指定：直接设成该方向（列头筛选菜单用）
   * - dir=null：清除该列排序
   */
  const sortBy = (col: string, additive: boolean, dir?: 'ASC' | 'DESC' | null) => {
    const q = quote(col);
    const asc = `${q} ASC`;
    const desc = `${q} DESC`;
    if (dir === null) {
      const parts = d.orderBy
        ? d.orderBy.split(',').map((x) => x.trim()).filter((x) => x !== asc && x !== desc)
        : [];
      void loadData(tab.id, { orderBy: parts.join(', '), offset: 0 });
      return;
    }
    if (dir) {
      const parts = d.orderBy
        ? d.orderBy.split(',').map((x) => x.trim()).filter((x) => x !== asc && x !== desc)
        : [];
      void loadData(tab.id, { orderBy: [...parts, dir === 'ASC' ? asc : desc].join(', '), offset: 0 });
      return;
    }
    const next = toggleSort(d.orderBy, col, quote, additive);
    void loadData(tab.id, { orderBy: next, offset: 0 });
  };

  const goto = (p: number) => {
    const target = pages ? Math.min(Math.max(1, p), pages) : Math.max(1, p);
    void loadData(tab.id, { offset: (target - 1) * d.limit });
  };

  return (
    <div className="view">
      <div className="toolbar">
        <div className="tb-group">
          <div className="tb-group-body">
            <button onClick={() => loadData(tab.id)} disabled={d.loading} title="刷新 (F5)">
              <Icon name="refresh" size={16} /><span className="tb-label">刷新</span>
            </button>
            {kind === 'redis' && (
              <button
                onClick={() => setRedisOpen(true)}
                title="编辑 Redis 键（String / Hash / List / Set / ZSet / Stream）"
                disabled={!tab.table}
              >
                <Icon name="design" size={16} /><span className="tb-label">编辑键</span>
              </button>
            )}
            {kind !== 'redis' && (
              <button onClick={() => setInsertOpen(true)} title="新增行">
                <Icon name="plus" size={16} /><span className="tb-label">新增行</span>
              </button>
            )}
          </div>
          <div className="tb-group-title">记录</div>
        </div>

        <div className="tb-group">
          <div className="tb-group-body">
            <button
              onClick={() => setChartOpen((v) => !v)}
              disabled={!d.rows.length}
              title={d.rows.length ? '把结果画成图表' : '当前没有数据可出图'}
              className={chartOpen ? 'active' : ''}
            >
              <Icon name="chart" size={16} /><span className="tb-label">图表</span>
            </button>
            <button onClick={() => setExportOpen(true)} title="导出结果">
              <Icon name="download" size={16} /><span className="tb-label">导出</span>
            </button>
          </div>
          <div className="tb-group-title">输出</div>
        </div>

        <div className="tb-group">
          <div className="tb-group-body">
            <div className="view-toggle">
              <button
                className={viewMode === 'grid' ? 'active' : ''}
                onClick={() => setViewMode('grid')}
                title="网格视图"
              >
                <Icon name="grid" size={13} /> 网格
              </button>
              <button
                className={viewMode === 'form' ? 'active' : ''}
                onClick={() => setViewMode('form')}
                title="表单视图（逐条查看，宽表更友好）"
              >
                <Icon name="table" size={13} /> 表单
              </button>
              {kind === 'mongodb' && (
                <button
                  className={viewMode === 'json' ? 'active' : ''}
                  onClick={() => setViewMode('json')}
                  title="JSON / 树视图"
                >
                  <Icon name="file" size={13} /> JSON
                </button>
              )}
            </div>
          </div>
          <div className="tb-group-title">视图</div>
        </div>

        <div className="spacer" />

        <div className="tb-group tb-group-plain">
          <div className="tb-group-body">
            <input
              className="filter-input"
              placeholder="WHERE 条件，如 id > 100 AND name LIKE 'a%'"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void loadData(tab.id, { filter, offset: 0 });
              }}
            />
            <button
              className="tb-compact"
              onClick={() => loadData(tab.id, { filter, offset: 0 })}
              title="应用 WHERE"
            >
              <Icon name="filter" size={13} /> 应用
            </button>
            <button
              className={`tb-compact ${countConds(d.advFilter) > 0 ? 'on' : ''}`}
              onClick={() => setAdvOpen(true)}
              title="高级筛选：AND / OR 任意嵌套"
            >
              <Icon name="sort" size={13} /> 高级筛选
              {countConds(d.advFilter) > 0 && (
                <span className="tb-badge">{countConds(d.advFilter)}</span>
              )}
            </button>
            <select
              value={d.limit}
              onChange={(e) => loadData(tab.id, { limit: Number(e.target.value), offset: 0 })}
              title="每页行数"
            >
              {[50, 100, 200, 500, 1000].map((n) => (
                <option key={n} value={n}>
                  {n} 行/页
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {d.loading && <div className="loading-bar" />}

      {tab.error && (
        <div className="error-bar" onClick={() => patchTab(tab.id, { error: null })}>
          {tab.error}
        </div>
      )}

      <div className="sql-hint" title={d.sql}>
        {d.sql}
      </div>

      {chartOpen && (
        <div className="chart-wrap" style={{ height: 300, flex: '0 0 auto' }}>
          <ChartView columns={d.columns} rows={d.rows} onClose={() => setChartOpen(false)} />
        </div>
      )}

      <div className="result-pane">
        {viewMode === 'json' ? (
          <MongoJsonView
            columns={d.columns}
            rows={d.rows}
            rowIndex={Math.min(formRow, Math.max(0, d.rows.length - 1))}
            onRowChange={setFormRow}
          />
        ) : viewMode === 'form' ? (
          <FormView
            columns={d.columns}
            rows={d.rows}
            rowIndex={Math.min(formRow, Math.max(0, d.rows.length - 1))}
            onRowChange={setFormRow}
            editable={!readOnlyKind && !SYSTEM_DBS.includes(tab.db ?? '')}
            pk={d.pk}
            onCommit={(r, c, text) => updateCell(tab.id, r, c, text)}
            onDeleteRow={(r) => deleteRow(tab.id, r)}
          />
        ) : (
        <ResultGrid
          columns={d.columns}
          rows={d.rows}
          version={version}
          editable={!readOnlyKind && !SYSTEM_DBS.includes(tab.db ?? '')}
          orderBy={d.orderBy}
          onSort={sortBy}
          quote={quote}
          // 带上连接 id：不同连接的同名表列宽/隐藏列/列序不该互相覆盖
          storageKey={`${tab.connId ?? 'default'}.${tab.db}.${tab.table}`}
          tableName={tab.table}
          onCommit={(r, c, text) => updateCell(tab.id, r, c, text)}
          onDeleteRow={(r) => deleteRow(tab.id, r)}
          onDeleteRows={(idxs) => void deleteRows(tab.id, idxs)}
          filterRow={{
            values: d.colFilters,
            onChange: (col, v) => setColFilter(tab.id, col, v),
            onApply: () => void loadData(tab.id, { offset: 0 }),
          }}
          filterMenu={{
            sessionId,
            db: tab.db ?? '',
            table: tab.table ?? '',
            filters: d.filters ?? [],
            onApply: (col, f) => setColumnFilter(tab.id, col, f),
            onRemove: (col) => removeColumnFilter(tab.id, col),
            onClearAll: () => clearColumnFilters(tab.id),
            onSort: (col, dir) => sortBy(col, false, dir),
            onClearSort: (col) => sortBy(col, false, null),
            advCount: countConds(d.advFilter),
            onOpenAdvanced: () => setAdvOpen(true),
            onClearAdvanced: () => setAdvFilter(tab.id, null),
          }}
        />
        )}
      </div>

      {/* 底部记录导航条（Navicat 风格） */}
      <div className="recordbar">
        <button
          className="nav-btn"
          disabled={d.offset === 0}
          onClick={() => goto(1)}
          title="第一页"
        >
          <Icon name="first" size={12} />
        </button>
        <button
          className="nav-btn"
          disabled={d.offset === 0}
          onClick={() => goto(page - 1)}
          title="上一页"
        >
          <Icon name="chevron-left" size={12} />
        </button>
        <span className="record-page">
          <input
            className="page-input"
            value={page}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (!Number.isNaN(n) && n > 0) goto(n);
            }}
            title="跳转到页"
          />
          <span className="muted">/ {pages ?? '?'}</span>
        </span>
        <button
          className="nav-btn"
          disabled={!hasNext}
          onClick={() => goto(page + 1)}
          title="下一页"
        >
          <Icon name="chevron-right" size={12} />
        </button>
        <button
          className="nav-btn"
          disabled={!pages || !hasNext}
          onClick={() => goto(pages!)}
          title="最后一页"
        >
          <Icon name="last" size={12} />
        </button>
        <span className="sep" />
        <span className="muted">
          记录 {d.rows.length ? d.offset + 1 : 0} - {d.offset + d.rows.length} / 共{' '}
          {d.total ?? '?'} 行
        </span>
        <div className="spacer" />
        <span className="muted">
          {SYSTEM_DBS.includes(tab.db ?? '')
            ? '🔒 系统库（只读）'
            : d.pk.length
              ? `主键：${d.pk.join(', ')}`
              : '⚠ 无主键（只读）'}
        </span>
      </div>

      {exportOpen && (
        <ExportDialog
          onClose={() => setExportOpen(false)}
          onExport={(path, format) => {
            void useApp.getState().exportTab(tab.id, path, format);
            setExportOpen(false);
          }}
        />
      )}

      {advOpen && (
        <AdvancedFilterDialog
          columns={d.columns}
          kind={kind}
          initial={d.advFilter ?? null}
          db={tab.db ?? ''}
          table={tab.table ?? ''}
          onApply={(g) => setAdvFilter(tab.id, g)}
          onClose={() => setAdvOpen(false)}
        />
      )}

      <RedisEditorDialog
        open={redisOpen}
        sessionId={sessionId}
        redisKey={tab.table ?? ''}
        onClose={() => setRedisOpen(false)}
        onSaved={() => void loadData(tab.id)}
      />

      {insertOpen && (
        <div className="modal-mask" onClick={() => setInsertOpen(false)}>
          <div
            className="modal"
            ref={insertRef}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              const t = e.target as HTMLElement;
              if (t.tagName === 'TEXTAREA') return;
              e.preventDefault();
              void insertRow(tab.id, newValues);
              setNewValues({});
              setInsertOpen(false);
            }}
          >
            <h3>新增行 · {tab.table}</h3>
            <div className="insert-grid">
              {d.columns.map((c) => (
                <label key={c.name}>
                  <span>
                    {c.name} <em>{c.type_name}</em>
                  </span>
                  <input
                    value={newValues[c.name] ?? ''}
                    placeholder={c.nullable ? 'NULL' : '必填'}
                    onChange={(e) => setNewValues({ ...newValues, [c.name]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <div className="modal-actions">
              <div style={{ flex: 1 }} />
              <button onClick={() => setInsertOpen(false)}>取消</button>
              <button
                className="primary"
                onClick={() => {
                  void insertRow(tab.id, newValues);
                  setNewValues({});
                  setInsertOpen(false);
                }}
              >
                插入
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
