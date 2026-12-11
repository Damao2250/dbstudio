import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import {
  modelAutoLayout,
  modelBuild,
  modelCompare,
  modelConvert,
  modelDelete,
  modelKinds,
  modelList,
  modelSave,
  modelToSql,
  saveTextFile,
} from '../lib/api';
import type { ModelDiff, ModelDoc, ModelKind, ModelTable } from '../lib/types';
import { confirmDialog, toast } from '../lib/ui';
import { copyText } from '../lib/clipboard';
import { useApp } from '../store/app';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';

const NODE_W = 210;
const HEAD_H = 26;
const ROW_H = 18;
const PAD = 8;

function nodeHeight(t: ModelTable): number {
  const n = Math.min(t.columns?.length ?? 0, 14);
  return HEAD_H + n * ROW_H + PAD;
}

/** 模型器主对话框：左侧模型列表，右侧画布 */
export function ModelDialog({ onClose }: { onClose: () => void }) {
  const ref = useDialogKeys(onClose);

  const [docs, setDocs] = useState<ModelDoc[]>([]);
  const [cur, setCur] = useState<ModelDoc | null>(null);
  const [kinds, setKinds] = useState<[string, string][]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [dirty, setDirty] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [sel, setSel] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [sqlOpen, setSqlOpen] = useState(false);
  const [objectsOpen, setObjectsOpen] = useState(false);
  const [dictOpen, setDictOpen] = useState(false);

  const dragRef = useRef<{ name: string; dx: number; dy: number } | null>(null);
  const panRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [list, ks] = await Promise.all([modelList(), modelKinds()]);
        if (!alive) return;
        setDocs(list);
        setKinds(ks);
        if (list.length) setCur(list[0]);
      } catch (e) {
        if (alive) setErr(String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const patchTable = useCallback((name: string, p: Partial<ModelTable>) => {
    setCur((d) =>
      d
        ? { ...d, tables: d.tables.map((t) => (t.name === name ? { ...t, ...p } : t)) }
        : d,
    );
    setDirty(true);
  }, []);

  async function doSave() {
    if (!cur) return;
    setBusy(true);
    setErr('');
    try {
      const saved = await modelSave(cur);
      setCur(saved);
      setDocs((prev) => {
        const i = prev.findIndex((m) => m.id === saved.id);
        return i >= 0 ? prev.map((m) => (m.id === saved.id ? saved : m)) : [...prev, saved];
      });
      setDirty(false);
      toast('模型已保存', 'success');
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doLayout() {
    if (!cur) return;
    try {
      const next = await modelAutoLayout(cur);
      setCur(next);
      setDirty(true);
    } catch (e) {
      setErr(String(e));
    }
  }

  async function doDelete(d: ModelDoc) {
    const ok = await confirmDialog({
      title: '删除模型',
      message: `确定删除模型「${d.name}」？`,
      danger: true,
      okText: '删除',
    });
    if (!ok) return;
    try {
      await modelDelete(d.id);
      setDocs((prev) => prev.filter((m) => m.id !== d.id));
      if (cur?.id === d.id) setCur(null);
      toast('已删除', 'success');
    } catch (e) {
      setErr(String(e));
    }
  }

  // 画布尺寸
  const bounds = useMemo(() => {
    if (!cur || cur.tables.length === 0) return { w: 600, h: 400 };
    const w = Math.max(...cur.tables.map((t) => (t.x ?? 0) + NODE_W)) + 80;
    const h = Math.max(...cur.tables.map((t) => (t.y ?? 0) + nodeHeight(t))) + 80;
    return { w: Math.max(w, 600), h: Math.max(h, 400) };
  }, [cur]);

  const pos = useMemo(() => {
    const m = new Map<string, ModelTable>();
    cur?.tables.forEach((t) => m.set(t.name, t));
    return m;
  }, [cur]);

  // 拖拽节点
  function onNodeDown(e: React.MouseEvent, t: ModelTable) {
    e.stopPropagation();
    setSel(t.name);
    const rect = (e.currentTarget as SVGElement).ownerSVGElement?.getBoundingClientRect();
    if (!rect) return;
    const sx = (e.clientX - rect.left) / zoom - pan.x;
    const sy = (e.clientY - rect.top) / zoom - pan.y;
    dragRef.current = { name: t.name, dx: sx - (t.x ?? 0), dy: sy - (t.y ?? 0) };
  }

  function onCanvasMove(e: React.MouseEvent) {
    if (dragRef.current) {
      const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
      const sx = (e.clientX - rect.left) / zoom - pan.x;
      const sy = (e.clientY - rect.top) / zoom - pan.y;
      const { name, dx, dy } = dragRef.current;
      patchTable(name, { x: Math.max(0, sx - dx), y: Math.max(0, sy - dy) });
      return;
    }
    if (panRef.current) {
      const { x, y, px, py } = panRef.current;
      setPan({ x: x + (e.clientX - px), y: y + (e.clientY - py) });
    }
  }

  function onCanvasUp() {
    dragRef.current = null;
    panRef.current = null;
  }

  function onCanvasDown(e: React.MouseEvent) {
    // 空白处按下 = 平移
    if (e.button !== 0) return;
    panRef.current = { x: pan.x, y: pan.y, px: e.clientX, py: e.clientY };
    setSel(null);
  }

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog full" ref={ref} role="dialog" aria-label="数据模型器">
        <div className="dialog-header">
          <span>
            <Icon name="er" /> 数据模型器
            {dirty && <em className="dirty-dot" title="有未保存的改动" />}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" />
          </button>
        </div>

        <div className="dialog-body model-bd">
          <div className="model-side">
            <div className="model-side-hd">模型（{docs.length}）</div>
            <div className="model-side-list">
              {docs.length === 0 && (
                <div className="dim model-side-empty">
                  还没有模型。用「从数据库生成」创建第一个。
                </div>
              )}
              {docs.map((d) => (
                <div
                  key={d.id}
                  className={`model-item ${cur?.id === d.id ? 'active' : ''}`}
                  onClick={() => {
                    void (async () => {
                      if (
                        dirty &&
                        !(await confirmDialog({
                          title: '放弃未保存的改动',
                          message: '当前模型有未保存的改动，切换会丢失。继续？',
                          danger: true,
                          okText: '放弃并切换',
                        }))
                      ) {
                        return;
                      }
                      setCur(d);
                      setDirty(false);
                      setPan({ x: 0, y: 0 });
                      setZoom(1);
                    })();
                  }}
                >
                  <Icon name="er" size={12} />
                  <span className="model-item-name" title={d.name}>
                    {d.name}
                  </span>
                  <span className="dim">{d.tables.length}</span>
                  <button
                    className="icon-btn danger"
                    title="删除模型"
                    onClick={(e) => {
                      e.stopPropagation();
                      void doDelete(d);
                    }}
                  >
                    <Icon name="trash" size={11} />
                  </button>
                </div>
              ))}
            </div>
            <div className="model-side-ft">
              <BuildForm kinds={kinds} onBuilt={(d) => {
                setDocs((prev) => [...prev, d]);
                setCur(d);
                setDirty(true);
                setPan({ x: 0, y: 0 });
                setZoom(1);
              }} onErr={setErr} />
            </div>
          </div>

          <div className="model-main">
            <div className="model-toolbar">
              <button className="btn" onClick={doLayout} disabled={!cur || busy}>
                <Icon name="align" /> 自动布局
              </button>
              <button className="btn" onClick={() => setZoom((z) => Math.min(2, z + 0.1))}>
                <Icon name="plus" />
              </button>
              <span className="model-zoom">{Math.round(zoom * 100)}%</span>
              <button className="btn" onClick={() => setZoom((z) => Math.max(0.3, z - 0.1))}>
                <Icon name="minus" />
              </button>
              <button
                className="btn"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
              >
                重置视图
              </button>
              <button
                className="btn"
                onClick={() => setCompareOpen(true)}
                disabled={!cur || docs.length < 2}
                title="比较两个模型的表 / 列 / 关系差异"
              >
                <Icon name="link" /> 比较
              </button>
              <button
                className="btn"
                onClick={() => setConvertOpen(true)}
                disabled={!cur}
                title="概念 / 逻辑 / 物理模型互相转换"
              >
                <Icon name="refresh" /> 转换
              </button>
              <button
                className="btn"
                onClick={() => setSqlOpen(true)}
                disabled={!cur}
                title="正向工程：导出 CREATE TABLE / ALTER TABLE 脚本"
              >
                <Icon name="file" /> 导出 SQL
              </button>
              <button
                className="btn"
                onClick={() => setObjectsOpen(true)}
                disabled={!cur}
                title="查看模型里的视图 / 函数 / 集合"
              >
                <Icon name="table" /> 对象
              </button>
              <button
                className="btn"
                onClick={() => setDictOpen(true)}
                disabled={!cur}
                title="导出模型数据字典"
              >
                <Icon name="file" /> 数据字典
              </button>
              <div className="grow" />
              {cur && (
                <>
                  <input
                    className="model-name"
                    value={cur.name}
                    onChange={(e) => {
                      setCur({ ...cur, name: e.target.value });
                      setDirty(true);
                    }}
                    title="模型名"
                  />
                  <select
                    value={cur.kind}
                    onChange={(e) => {
                      setCur({ ...cur, kind: e.target.value as ModelKind });
                      setDirty(true);
                    }}
                    title="模型类型"
                  >
                    {kinds.map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <button className="btn primary" onClick={doSave} disabled={busy || !dirty}>
                    <Icon name="save" /> 保存
                  </button>
                </>
              )}
            </div>

            {err && <div className="dialog-msg">{err}</div>}

            {!cur && <div className="dim model-empty">选择左侧模型，或从数据库生成一个</div>}

            {cur && (
              <div className="model-canvas-wrap">
                <svg
                  className="model-canvas"
                  width="100%"
                  height="100%"
                  onMouseMove={onCanvasMove}
                  onMouseUp={onCanvasUp}
                  onMouseLeave={onCanvasUp}
                  onMouseDown={onCanvasDown}
                >
                  <g transform={`translate(${pan.x},${pan.y}) scale(${zoom})`}>
                    {/* 连线 */}
                    {cur.relations.map((r, i) => {
                      const a = pos.get(r.from);
                      const b = pos.get(r.to);
                      if (!a || !b) return null;
                      const x1 = (a.x ?? 0) + NODE_W / 2;
                      const y1 = (a.y ?? 0) + nodeHeight(a);
                      const x2 = (b.x ?? 0) + NODE_W / 2;
                      const y2 = b.y ?? 0;
                      const my = (y1 + y2) / 2;
                      return (
                        <path
                          key={`${r.from}-${r.from_column}-${r.to}-${i}`}
                          d={`M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`}
                          className={`model-edge ${r.inferred ? 'inferred' : ''}`}
                          markerEnd={r.inferred ? 'url(#arrow-i)' : 'url(#arrow)'}
                        >
                          <title>
                            {r.from}.{r.from_column} → {r.to}.{r.to_column}
                            {r.inferred ? '（推断）' : ''}
                          </title>
                        </path>
                      );
                    })}

                    {/* 节点 */}
                    {cur.tables.map((t) => {
                      const h = nodeHeight(t);
                      const cols = (t.columns ?? []).slice(0, 14);
                      const more = (t.columns?.length ?? 0) - cols.length;
                      return (
                        <g
                          key={t.name}
                          transform={`translate(${t.x ?? 0},${t.y ?? 0})`}
                          className={`model-node ${sel === t.name ? 'sel' : ''} ${t.is_fact ? 'fact' : ''}`}
                          onMouseDown={(e) => onNodeDown(e, t)}
                        >
                          <rect className="model-node-bg" width={NODE_W} height={h} rx={5} />
                          <rect className="model-node-hd" width={NODE_W} height={HEAD_H} rx={5} />
                          <text className="model-node-title" x={9} y={17}>
                            {t.label || t.name}
                          </text>
                          {t.layer && (
                            <text className="model-node-layer" x={NODE_W - 8} y={17} textAnchor="end">
                              {t.layer}
                            </text>
                          )}
                          {cols.map((c, ci) => (
                            <g key={c.name} transform={`translate(0,${HEAD_H + ci * ROW_H})`}>
                              <text className="model-col" x={9} y={13}>
                                {c.primary ? '🔑 ' : ''}
                                {c.name}
                              </text>
                              <text
                                className="model-col-type"
                                x={NODE_W - 8}
                                y={13}
                                textAnchor="end"
                              >
                                {c.type_name}
                              </text>
                            </g>
                          ))}
                          {more > 0 && (
                            <text
                              className="model-col dim"
                              x={9}
                              y={HEAD_H + cols.length * ROW_H + 12}
                            >
                              …还有 {more} 列
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </g>
                  <defs>
                    <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
                      <path d="M0,0 L0,6 L7,3 z" fill="var(--accent)" />
                    </marker>
                    <marker
                      id="arrow-i"
                      markerWidth="8"
                      markerHeight="8"
                      refX="7"
                      refY="3"
                      orient="auto"
                    >
                      <path d="M0,0 L0,6 L7,3 z" fill="var(--fg-dim)" />
                    </marker>
                  </defs>
                </svg>
                <div className="model-legend">
                  <span>
                    <i className="lg-solid" /> 真实外键
                  </span>
                  <span>
                    <i className="lg-dash" /> 推断关系
                  </span>
                  <span className="dim">拖节点移动 · 空白处拖动平移 · {bounds.w}×{bounds.h}</span>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="dialog-footer">
          <span className="dim">
            {cur
              ? `${cur.tables.length} 张表 · ${cur.relations.length} 条关系 · ${
                  (cur.views?.length ?? 0) +
                  (cur.functions?.length ?? 0) +
                  (cur.collections?.length ?? 0)
                } 个对象`
              : '未选择模型'}
          </span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>

      {compareOpen && cur && (
        <ModelCompareDialog
          current={cur}
          docs={docs}
          onClose={() => setCompareOpen(false)}
        />
      )}
      {convertOpen && cur && (
        <ModelConvertDialog
          current={cur}
          kinds={kinds}
          onClose={() => setConvertOpen(false)}
          onConverted={(d) => {
            setCur(d);
            setDirty(true);
            setConvertOpen(false);
            toast(`已转换为${d.kind}`, 'success');
          }}
        />
      )}
      {sqlOpen && cur && (
        <ModelSqlDialog current={cur} onClose={() => setSqlOpen(false)} />
      )}
      {objectsOpen && cur && (
        <ModelObjectsDialog doc={cur} onClose={() => setObjectsOpen(false)} />
      )}
      {dictOpen && cur && (
        <ModelDictDialog doc={cur} onClose={() => setDictOpen(false)} />
      )}
    </div>
  );
}

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function modelMarkdown(doc: ModelDoc): string {
  const out: string[] = [];
  out.push(`# ${doc.name} 数据字典`, '', `> 模型类型：${doc.kind}`, '');
  out.push('## 表', '');
  for (const t of doc.tables) {
    out.push(`### ${t.name}${t.label && t.label !== t.name ? `（${t.label}）` : ''}`, '');
    if (t.comment) out.push(t.comment, '');
    out.push('| 字段 | 类型 | 主键 | 可空 | 注释 |', '|---|---|---|---|---|');
    for (const c of t.columns ?? []) {
      out.push(
        `| ${c.name} | ${c.type_name ?? ''} | ${c.primary ? '是' : ''} | ${
          c.nullable ? '是' : ''
        } | ${c.comment ?? ''} |`,
      );
    }
    out.push('');
  }
  if (doc.views?.length) {
    out.push('## 视图', '');
    for (const v of doc.views) out.push(`- **${v.name}**${v.comment ? `：${v.comment}` : ''}`);
    out.push('');
  }
  if (doc.functions?.length) {
    out.push('## 函数 / 存储过程', '');
    for (const f of doc.functions) out.push(`- **${f.name}**（${f.kind ?? ''}）`);
    out.push('');
  }
  if (doc.collections?.length) {
    out.push('## 集合', '');
    for (const c of doc.collections) {
      out.push(`### ${c.name}`, '');
      out.push('| 字段 | 类型 | 注释 |', '|---|---|---|');
      for (const f of c.fields ?? []) {
        out.push(`| ${f.name} | ${f.type_name ?? ''} | ${f.comment ?? ''} |`);
      }
      out.push('');
    }
  }
  return out.join('\n');
}

function modelHtml(doc: ModelDoc): string {
  const rows = (cols: { name: string; type_name?: string; primary?: boolean; nullable?: boolean; comment?: string }[]) =>
    cols
      .map(
        (c) =>
          `<tr><td>${escHtml(c.name)}</td><td>${escHtml(c.type_name ?? '')}</td><td>${
            c.primary ? '是' : ''
          }</td><td>${c.nullable ? '是' : ''}</td><td>${escHtml(c.comment ?? '')}</td></tr>`,
      )
      .join('');
  const tables = doc.tables
    .map(
      (t) =>
        `<h3>${escHtml(t.name)}${t.label && t.label !== t.name ? `（${escHtml(t.label)}）` : ''}</h3>` +
        (t.comment ? `<p>${escHtml(t.comment)}</p>` : '') +
        `<table><thead><tr><th>字段</th><th>类型</th><th>主键</th><th>可空</th><th>注释</th></tr></thead><tbody>${rows(
          t.columns ?? [],
        )}</tbody></table>`,
    )
    .join('');
  const views = (doc.views ?? []).map((v) => `<li><b>${escHtml(v.name)}</b> ${escHtml(v.comment ?? '')}</li>`).join('');
  const funcs = (doc.functions ?? [])
    .map((f) => `<li><b>${escHtml(f.name)}</b>（${escHtml(f.kind ?? '')}）</li>`)
    .join('');
  const colls = (doc.collections ?? [])
    .map(
      (c) =>
        `<h3>${escHtml(c.name)}</h3><table><thead><tr><th>字段</th><th>类型</th><th>注释</th></tr></thead><tbody>${(c.fields ?? [])
          .map(
            (f) =>
              `<tr><td>${escHtml(f.name)}</td><td>${escHtml(f.type_name ?? '')}</td><td>${escHtml(
                f.comment ?? '',
              )}</td></tr>`,
          )
          .join('')}</tbody></table>`,
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(doc.name)} 数据字典</title>
<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#222}
h1{border-bottom:2px solid #333;padding-bottom:8px}h3{margin-top:24px}
table{border-collapse:collapse;width:100%;margin:8px 0 18px}th,td{border:1px solid #ccc;padding:5px 8px;text-align:left;font-size:13px}
th{background:#f3f3f3}code{background:#f3f3f3;padding:1px 4px;border-radius:3px}</style></head><body>
<h1>${escHtml(doc.name)} 数据字典</h1><p>模型类型：${escHtml(doc.kind)}</p>
<h2>表</h2>${tables}
${views ? `<h2>视图</h2><ul>${views}</ul>` : ''}
${funcs ? `<h2>函数 / 存储过程</h2><ul>${funcs}</ul>` : ''}
${colls ? `<h2>集合</h2>${colls}` : ''}
</body></html>`;
}

/** 模型内数据字典 */
function ModelDictDialog({ doc, onClose }: { doc: ModelDoc; onClose: () => void }) {
  const ref = useDialogKeys(onClose);
  const [tab, setTab] = useState<'md' | 'html'>('md');
  const text = useMemo(() => (tab === 'md' ? modelMarkdown(doc) : modelHtml(doc)), [doc, tab]);
  const saveFile = async () => {
    const p = await save({
      title: '保存数据字典',
      defaultPath: `${doc.name}-数据字典.${tab === 'md' ? 'md' : 'html'}`,
      filters: [{ name: tab === 'md' ? 'Markdown' : 'HTML', extensions: [tab === 'md' ? 'md' : 'html'] }],
    });
    if (!p) return;
    await saveTextFile(p, text);
    toast(`已保存到 ${p}`, 'success');
  };
  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog model-dict" ref={ref} role="dialog" aria-label="模型数据字典">
        <div className="dialog-header">
          <span>模型数据字典</span>
          <button className="icon-btn" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">
          <div className="model-diff-toolbar">
            <button className={tab === 'md' ? 'active' : ''} onClick={() => setTab('md')}>
              Markdown
            </button>
            <button className={tab === 'html' ? 'active' : ''} onClick={() => setTab('html')}>
              HTML
            </button>
            <div className="grow" />
            <button
              className="btn"
              onClick={() => void copyText(text).then((ok) => toast(ok ? '已复制' : '复制失败', ok ? 'success' : 'error'))}
            >
              <Icon name="copy" /> 复制
            </button>
            <button className="btn primary" onClick={() => void saveFile()}>
              <Icon name="save" /> 保存
            </button>
          </div>
          <pre className="model-dict-pre">{text}</pre>
        </div>
        <div className="dialog-footer">
          <span className="dim">{doc.tables.length} 张表</span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

/** 模型内建视图 / 函数 / 集合 */
function ModelObjectsDialog({ doc, onClose }: { doc: ModelDoc; onClose: () => void }) {
  const ref = useDialogKeys(onClose);
  const views = doc.views ?? [];
  const functions = doc.functions ?? [];
  const collections = doc.collections ?? [];
  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog model-objects" ref={ref} role="dialog" aria-label="模型对象">
        <div className="dialog-header">
          <span>模型对象</span>
          <button className="icon-btn" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">
          <div className="model-obj-group">
            <div className="model-obj-title">视图（{views.length}）</div>
            {views.length === 0 && <div className="dim">没有视图</div>}
            {views.map((v) => (
              <div key={v.name} className="model-obj-row">
                <b>{v.name}</b>
                <span className="dim">{v.comment || v.sql?.slice(0, 80) || ''}</span>
              </div>
            ))}
          </div>
          <div className="model-obj-group">
            <div className="model-obj-title">函数 / 存储过程（{functions.length}）</div>
            {functions.length === 0 && <div className="dim">没有函数或存储过程</div>}
            {functions.map((f) => (
              <div key={`${f.kind}-${f.name}`} className="model-obj-row">
                <b>{f.name}</b>
                <span className="dim">{f.kind}</span>
              </div>
            ))}
          </div>
          <div className="model-obj-group">
            <div className="model-obj-title">集合（{collections.length}）</div>
            {collections.length === 0 && <div className="dim">没有集合</div>}
            {collections.map((c) => (
              <div key={c.name} className="model-obj-row">
                <b>{c.name}</b>
                <span className="dim">{c.fields?.length ?? 0} 个字段</span>
              </div>
            ))}
          </div>
        </div>
        <div className="dialog-footer">
          <span className="dim">对象随模型一起保存</span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

/** 模型比较对话框 */
function ModelCompareDialog({
  current,
  docs,
  onClose,
}: {
  current: ModelDoc;
  docs: ModelDoc[];
  onClose: () => void;
}) {
  const ref = useDialogKeys(onClose);
  const others = docs.filter((d) => d.id !== current.id);
  const [targetId, setTargetId] = useState(others[0]?.id ?? '');
  const [diff, setDiff] = useState<ModelDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const run = async () => {
    const target = docs.find((d) => d.id === targetId);
    if (!target) return;
    setBusy(true);
    setErr('');
    try {
      setDiff(await modelCompare(current, target));
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const badge = (change: string) =>
    change === 'added' ? '新增' : change === 'removed' ? '删除' : change === 'changed' ? '修改' : '一致';

  return (
    <div className="dialog-overlay" onMouseDown={onClose}>
      <div className="dialog model-diff-modal" ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>比较模型</span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="dialog-body">
          <div className="model-diff-toolbar">
            <span className="dim">当前：{current.name}</span>
            <span className="dim">对比：</span>
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              {others.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <button className="btn primary" onClick={run} disabled={busy || !targetId}>
              {busy ? '比较中…' : '开始比较'}
            </button>
          </div>
          {err && <div className="dialog-msg">{err}</div>}
          {diff && (
            <>
              <div className="model-diff-summary">
                <span className="model-diff-chip added">表 +{diff.summary.tables_added}</span>
                <span className="model-diff-chip removed">表 -{diff.summary.tables_removed}</span>
                <span className="model-diff-chip changed">表 ~{diff.summary.tables_changed}</span>
                <span className="model-diff-chip same">表 ={diff.summary.tables_same}</span>
                <span className="model-diff-chip added">列 +{diff.summary.columns_added}</span>
                <span className="model-diff-chip removed">列 -{diff.summary.columns_removed}</span>
                <span className="model-diff-chip changed">列 ~{diff.summary.columns_changed}</span>
                <span className="model-diff-chip added">关系 +{diff.summary.relations_added}</span>
                <span className="model-diff-chip removed">关系 -{diff.summary.relations_removed}</span>
              </div>
              <div className="model-diff-list">
                {diff.tables.map((t) => (
                  <div key={t.name} className={`model-diff-item ${t.change}`}>
                    <div className="model-diff-hd">
                      <span className="model-diff-name">{t.name}</span>
                      <span className={`model-diff-badge ${t.change}`}>{badge(t.change)}</span>
                    </div>
                    {t.columns
                      .filter((c) => c.change !== 'same')
                      .map((c) => (
                        <div key={c.name} className={`model-diff-col ${c.change}`}>
                          <span className="model-diff-col-name">{c.name}</span>
                          <span className="model-diff-badge small">{badge(c.change)}</span>
                          <span className="dim">
                            {c.before?.type_name || '—'} → {c.after?.type_name || '—'}
                          </span>
                        </div>
                      ))}
                  </div>
                ))}
                {diff.relations.length > 0 && (
                  <div className="model-diff-item changed">
                    <div className="model-diff-hd">
                      <span className="model-diff-name">关系</span>
                    </div>
                    {diff.relations.map((r) => (
                      <div key={r.key} className={`model-diff-col ${r.change}`}>
                        <span className="model-diff-col-name">{r.key}</span>
                        <span className="model-diff-badge small">{badge(r.change)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
          {!diff && !err && (
            <div className="empty-hint">选择另一个模型，点击「开始比较」。</div>
          )}
        </div>
        <div className="dialog-footer">
          <span className="spacer" />
          <button onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}

/** 模型转换对话框 */
function ModelConvertDialog({
  current,
  kinds,
  onClose,
  onConverted,
}: {
  current: ModelDoc;
  kinds: [string, string][];
  onClose: () => void;
  onConverted: (d: ModelDoc) => void;
}) {
  const ref = useDialogKeys(onClose);
  const [target, setTarget] = useState<ModelKind>(current.kind);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const run = async () => {
    setBusy(true);
    setErr('');
    try {
      onConverted(await modelConvert(current, target));
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-overlay" onMouseDown={onClose}>
      <div className="dialog model-convert-modal" ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>转换模型</span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="dialog-body">
          <div className="dict-hint">
            转换只修改模型文档，不会改动数据库。概念模型会清空字段类型；物理模型会为缺失类型补默认类型。
          </div>
          <label className="model-convert-row">
            目标类型
            <select value={target} onChange={(e) => setTarget(e.target.value as ModelKind)}>
              {kinds.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {err && <div className="dialog-msg">{err}</div>}
        </div>
        <div className="dialog-footer">
          <span className="spacer" />
          <button onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="primary" onClick={run} disabled={busy || target === current.kind}>
            {busy ? '转换中…' : '转换'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 模型导出 SQL 对话框 */
function ModelSqlDialog({ current, onClose }: { current: ModelDoc; onClose: () => void }) {
  const ref = useDialogKeys(onClose);
  const [dialect, setDialect] = useState('mysql');
  const [sql, setSql] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    setBusy(true);
    setErr('');
    void modelToSql(current, dialect)
      .then((s) => {
        if (alive) setSql(s);
      })
      .catch((e) => {
        if (alive) setErr(String(e));
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [current, dialect]);

  return (
    <div className="dialog-overlay" onMouseDown={onClose}>
      <div className="dialog model-sql-modal" ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>导出 SQL</span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="dialog-body">
          <div className="model-diff-toolbar">
            <span className="dim">方言</span>
            <select value={dialect} onChange={(e) => setDialect(e.target.value)}>
              <option value="mysql">MySQL / MariaDB</option>
              <option value="postgres">PostgreSQL</option>
              <option value="sqlite">SQLite</option>
              <option value="sqlserver">SQL Server</option>
              <option value="oracle">Oracle</option>
            </select>
            <div className="spacer" />
            <button
              className="btn"
              onClick={() =>
                void copyText(sql).then((ok) =>
                  toast(ok ? 'SQL 已复制' : '复制失败', ok ? 'success' : 'error'),
                )
              }
              disabled={!sql}
            >
              <Icon name="copy" /> 复制
            </button>
          </div>
          {err && <div className="dialog-msg">{err}</div>}
          <pre className="model-sql-pre">{busy ? '生成中…' : sql}</pre>
        </div>
        <div className="dialog-footer">
          <span className="spacer" />
          <button onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}

/** 从数据库生成模型的表单 */
function BuildForm({
  kinds,
  onBuilt,
  onErr,
}: {
  kinds: [string, string][];
  onBuilt: (d: ModelDoc) => void;
  onErr: (e: string) => void;
}) {
  const session = useApp((s) => s.session);
  const [db, setDb] = useState('');
  const [kind, setKind] = useState<ModelKind>('physical_relational');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session?.database) setDb(session.database);
  }, [session?.database]);

  async function build() {
    if (!session || !db) return;
    setBusy(true);
    try {
      const d = await modelBuild(session.session_id, db, kind, '');
      onBuilt(d);
      toast(`已生成模型：${d.tables.length} 张表`, 'success');
    } catch (e) {
      onErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!session) return <div className="dim">未连接数据库</div>;

  return (
    <div className="model-build">
      <div className="model-build-hd">从数据库生成</div>
      <input placeholder="库名" value={db} onChange={(e) => setDb(e.target.value)} />
      <select value={kind} onChange={(e) => setKind(e.target.value as ModelKind)}>
        {kinds.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      <button className="btn" onClick={build} disabled={busy || !db}>
        {busy ? '生成中…' : '生成'}
      </button>
    </div>
  );
}
