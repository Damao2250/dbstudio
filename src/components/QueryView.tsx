import { useEffect, useRef, useState } from 'react';
import { useApp, type Tab } from '../store/app';
import { SqlEditor, type SqlEditorHandle } from './SqlEditor';
import { ResultGrid } from './ResultGrid';
import { ExportDialog } from './ExportDialog';
import { ChartView } from './ChartView';
import { Icon } from './Icon';
import { Splitter } from './Splitter';
import { quoteIdent } from '../lib/filter';
import { driverCapabilities, formatSql } from '../lib/api';
import { REDIS_TEMPLATES } from '../lib/redisCommands';
import { toast } from '../lib/ui';
import type { DriverCapabilities } from '../lib/types';

export function QueryView({ tab }: { tab: Tab }) {
  const session = useApp((s) => s.session);
  const sessions = useApp((s) => s.sessions);
  const version = useApp((s) => s.version);
  const setTabSql = useApp((s) => s.setTabSql);
  const runTab = useApp((s) => s.runTab);
  const cancelTab = useApp((s) => s.cancelTab);
  const setActiveSet = useApp((s) => s.setActiveSet);
  const patchTab = useApp((s) => s.patchTab);
  const openPlanTab = useApp((s) => s.openPlanTab);
  const setAiOpen = useApp((s) => s.setAiOpen);
  const schemaCache = useApp((s) => s.schemaCache);
  const schemaCacheByConn = useApp((s) => s.schemaCacheByConn);
  const loadSchema = useApp((s) => s.loadSchema);
  const resolvedTheme = useApp((s) => s.resolvedTheme);
  const [exportOpen, setExportOpen] = useState(false);
  const editorRef = useRef<SqlEditorHandle | null>(null);
  const [formatting, setFormatting] = useState(false);
  const [caps, setCaps] = useState<DriverCapabilities | null>(null);
  const [chartOpen, setChartOpen] = useState(false);
  const [editorH, setEditorH] = useState(280);
  // 窗口高度变化时更新分隔条上限
  const [winH, setWinH] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setWinH(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    driverCapabilities(session.kind)
      .then((c) => {
        if (alive) setCaps(c);
      })
      .catch(() => {
        // 能力查询失败不影响查询本身
      });
    return () => {
      alive = false;
    };
  }, [session]);

  const rs = tab.resultSets[tab.activeSet];
  // 标签可能属于非活动连接：方言 / 补全必须按标签自己的连接来，
  // 否则在 A 连接写的 SQL 切到 B 连接后会用错方言。
  const tabSession = tab.connId ? (sessions[tab.connId] ?? session) : session;
  const kind = tabSession?.kind ?? 'mysql';
  // 补全用的库：优先当前标签的库，其次连接默认库
  const schemaDb = tab.db ?? tabSession?.database ?? '';
  const connId = tab.connId ?? tabSession?.session_id ?? null;
  const activeConnId = session?.session_id ?? null;
  const effectiveConn = connId ?? activeConnId;
  const schema = schemaDb
    ? (schemaCacheByConn[effectiveConn ?? '']?.[schemaDb] ??
      (effectiveConn === activeConnId ? schemaCache[schemaDb] : undefined))
    : undefined;

  useEffect(() => {
    if (!schemaDb) return;
    // 活动连接沿用旧调用签名；非活动标签才显式传 connId。
    if (connId && connId !== activeConnId) void loadSchema(schemaDb, connId);
    else void loadSchema(schemaDb);
  }, [schemaDb, connId, activeConnId, loadSchema]);
  const maxH = Math.max(140, winH - 260);

  const doFormat = async () => {
    const src = editorRef.current?.getSelectionOrAll() ?? tab.sql;
    if (!src.trim()) return;
    setFormatting(true);
    try {
      const out = await formatSql(src);
      if (out.trim() === src.trim()) {
        toast('已经是格式化后的形式');
        return;
      }
      editorRef.current?.replaceAll(out);
      setTabSql(tab.id, out);
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setFormatting(false);
    }
  };

  // 全局 Ctrl+Shift+F 由 App 转发到这里（只对当前查询标签生效）
  const formatRef = useRef(doFormat);
  formatRef.current = doFormat;
  useEffect(() => {
    const h = () => void formatRef.current();
    window.addEventListener('dbstudio:format', h);
    return () => window.removeEventListener('dbstudio:format', h);
  }, []);

  return (
    <div className="view">
      <div className="toolbar">
        <div className="tb-group">
          <div className="tb-group-body">
            <button
              className="primary"
              disabled={!session || tab.running}
              onClick={() => {
                // 有选区就只执行选区（和 Ctrl+Enter 一致）。
                // 编辑器还没挂载时 getSelectionOrAll 返回空串，退回执行全文。
                const sel = editorRef.current?.getSelectionOrAll();
                void runTab(tab.id, sel && sel.trim() ? sel : undefined);
              }}
              title="Ctrl+Enter（选中一段则只执行选区）"
            >
              <Icon name="play" size={16} /><span className="tb-label">执行</span>
            </button>
            <button
              disabled={!tab.running || caps?.cancel === 'none'}
              onClick={() => cancelTab(tab.id)}
              title={
                caps?.cancel === 'none'
                  ? '该数据源不支持立即取消，长查询依赖超时'
                  : '取消查询'
              }
            >
              <Icon name="stop" size={16} /><span className="tb-label">取消</span>
            </button>
          </div>
          <div className="tb-group-title">执行</div>
        </div>

        <div className="tb-group">
          <div className="tb-group-body">
            <button
              disabled={!session || tab.running}
              onClick={() => {
                const sel = (editorRef.current?.getSelectionOrAll() || tab.sql).trim();
                if (sel) {
                  if (connId && connId !== activeConnId) void openPlanTab(sel, false, connId);
                  else void openPlanTab(sel);
                }
              }}
              title="查看执行计划（EXPLAIN，选中一段则只看选区）"
            >
              <Icon name="er" size={16} /><span className="tb-label">执行计划</span>
            </button>
            <button disabled={!rs} onClick={() => setExportOpen(true)} title="导出当前结果集">
              <Icon name="download" size={16} /><span className="tb-label">导出</span>
            </button>
            <button
              disabled={!rs || !rs.rows.length}
              onClick={() => setChartOpen((v) => !v)}
              title="把结果集画成图表"
              className={chartOpen ? 'active' : ''}
            >
              <Icon name="chart" size={16} /><span className="tb-label">图表</span>
            </button>
          </div>
          <div className="tb-group-title">结果</div>
        </div>

        <div className="tb-group">
          <div className="tb-group-body">
            <button onClick={() => void doFormat()} disabled={formatting} title="格式化 SQL（Ctrl+Shift+F）">
              <Icon name="align" size={16} /><span className="tb-label">格式化</span>
            </button>
            <button onClick={() => editorRef.current?.find()} title="查找 / 替换（Ctrl+F）">
              <Icon name="search" size={16} /><span className="tb-label">查找</span>
            </button>
            <button
              onClick={() =>
                setAiOpen(true, {
                  kind,
                  database: schemaDb,
                  sql: editorRef.current?.getSelectionOrAll() ?? tab.sql,
                  error: tab.error ?? undefined,
                  schema: Object.entries(schema ?? {}),
                })
              }
              title="AI 助手：解释 / 优化 / 修复（Ctrl+I）"
            >
              <Icon name="sparkles" size={16} /><span className="tb-label">AI</span>
            </button>
          </div>
          <div className="tb-group-title">编辑</div>
        </div>

        {kind === 'redis' && (
          <div className="tb-group">
            <div className="tb-group-body">
              <select
                className="tb-select"
                value=""
                title="插入 Redis 命令模板"
                onChange={(e) => {
                  const t = REDIS_TEMPLATES.find((x) => x.label === e.target.value);
                  if (t) editorRef.current?.insertText(t.text);
                }}
              >
                <option value="">命令模板…</option>
                {REDIS_TEMPLATES.map((t) => (
                  <option key={t.label} value={t.label}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="tb-group-title">Redis</div>
          </div>
        )}

        <div className="spacer" />
        <span className="hint">Ctrl+Enter 执行 / Ctrl+F 查找 / Ctrl+Shift+F 格式化</span>
      </div>

      <div className="editor-pane" style={{ height: editorH, flex: '0 0 auto' }}>
        <SqlEditor
          value={tab.sql}
          onChange={(v) => setTabSql(tab.id, v)}
          onRun={(sql) => runTab(tab.id, sql)}
          kind={kind}
          schema={schema}
          handleRef={editorRef}
          dark={resolvedTheme === 'dark'}
        />
      </div>

      <Splitter value={editorH} min={80} max={maxH} onChange={setEditorH} />

      {tab.running && <div className="loading-bar" />}

      {tab.error && (
        <div className="error-bar" onClick={() => patchTab(tab.id, { error: null })}>
          {tab.error}
        </div>
      )}

      {tab.resultSets.length > 1 && (
        <div className="set-tabs">
          {tab.resultSets.map((s, i) => (
            <button
              key={s.stmtIndex}
              className={`set-tab ${i === tab.activeSet ? 'active' : ''}`}
              onClick={() => setActiveSet(tab.id, i)}
            >
              结果 {i + 1}
              <span className="set-tab-rows">{s.rows.length}</span>
            </button>
          ))}
        </div>
      )}

      {chartOpen && rs && (
        <div className="chart-wrap" style={{ height: 320, flex: '0 0 auto' }}>
          <ChartView
            columns={rs.columns}
            rows={rs.rows}
            onClose={() => setChartOpen(false)}
          />
        </div>
      )}

      <div className="result-pane">
        <ResultGrid
          columns={rs?.columns ?? []}
          rows={rs?.rows ?? []}
          version={version}
          quote={(s) => quoteIdent(s, kind)}
        />
      </div>

      <div className="result-footer">
        <span className="seg">
          <Icon name="grid" size={11} />
          {rs ? `${rs.rows.length} 行` : '无结果'}
        </span>
        {rs?.summary && (
          <>
            <span className="sep" />
            <span className="seg">影响 {rs.summary.affected} 行</span>
          </>
        )}
        {tab.elapsedMs != null && (
          <>
            <span className="sep" />
            <span className="seg">
              <Icon name="clock" size={11} />
              {tab.elapsedMs} ms
            </span>
          </>
        )}
        <div className="spacer" />
        {rs?.summary?.truncated && <span className="warn">结果已截断</span>}
      </div>

      {exportOpen && rs && (
        <ExportDialog
          onClose={() => setExportOpen(false)}
          onExport={(path, format) => {
            void useApp.getState().exportTab(tab.id, path, format);
            setExportOpen(false);
          }}
        />
      )}
    </div>
  );
}
