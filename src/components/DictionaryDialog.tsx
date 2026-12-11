import { useEffect, useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { save as saveFile } from '@tauri-apps/plugin-dialog';

import { api, dictionaryExport, dictionaryPreview } from '../lib/api';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import type { DictOptions } from '../lib/types';
import { Icon } from './Icon';

type Step = 1 | 2 | 3 | 4 | 5;
type Template = 'standard' | 'compact' | 'detailed';

interface DictObject {
  name: string;
  kind: string;
  checked: boolean;
}

const TEMPLATES: { id: Template; name: string; desc: string }[] = [
  { id: 'standard', name: '标准', desc: '完整结构，适合交付文档与 Wiki' },
  { id: 'compact', name: '精简', desc: '更紧凑的排版，适合快速浏览' },
  { id: 'detailed', name: '详细', desc: '更宽松的间距，适合打印与评审' },
];

const STEPS = ['选择数据库', '选择对象', '选择模板', '布局设置', '预览导出'];

export function DictionaryDialog() {
  const open = useApp((s) => s.dictOpen);
  const setOpen = useApp((s) => s.setDictOpen);
  const session = useApp((s) => s.session);
  const databases = useApp((s) => s.databases);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);

  const [step, setStep] = useState<Step>(1);
  const [db, setDb] = useState('');
  const [format, setFormat] = useState<'html' | 'markdown'>('html');
  const [objects, setObjects] = useState<DictObject[]>([]);
  const [objectsDb, setObjectsDb] = useState('');
  const [objectsLoading, setObjectsLoading] = useState(false);
  const [template, setTemplate] = useState<Template>('standard');
  const [opts, setOpts] = useState({
    include_views: true,
    include_indexes: true,
    include_foreign_keys: true,
    include_row_counts: true,
    include_toc: true,
  });
  const [preview, setPreview] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    setStep(1);
    setDb(tab?.db ?? session?.database ?? databases[0] ?? '');
    setFormat('html');
    setObjects([]);
    setObjectsDb('');
    setTemplate('standard');
    setOpts({
      include_views: true,
      include_indexes: true,
      include_foreign_keys: true,
      include_row_counts: true,
      include_toc: true,
    });
    setPreview('');
    setError(null);
    setBusy(false);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // 进入第 2 步时加载对象列表
  useEffect(() => {
    if (!open || step !== 2 || !session || !db || objectsDb === db) return;
    let cancelled = false;
    setObjectsLoading(true);
    setError(null);
    void api
      .metaTables(session.session_id, db)
      .then((list) => {
        if (cancelled) return;
        const arr = (Array.isArray(list) ? list : [])
          .filter((t) => t.kind === 'table' || t.kind === 'view')
          .map((t) => ({ name: t.name, kind: t.kind, checked: true }));
        setObjects(arr);
        setObjectsDb(db);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setObjectsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, session, db, objectsDb]);

  const selected = useMemo(
    () => objects.filter((o) => o.checked).map((o) => o.name),
    [objects],
  );

  const options: DictOptions = useMemo(
    () => ({
      tables: selected.length ? selected : null,
      include_views: opts.include_views,
      include_indexes: opts.include_indexes,
      include_foreign_keys: opts.include_foreign_keys,
      include_row_counts: opts.include_row_counts,
      include_toc: opts.include_toc,
      template,
      title: '数据字典',
    }),
    [selected, opts, template],
  );

  // 进入第 5 步时生成预览
  useEffect(() => {
    if (!open || step !== 5 || !session || !db) return;
    let cancelled = false;
    setPreviewLoading(true);
    setError(null);
    void dictionaryPreview(session.session_id, db, format, options)
      .then((text) => {
        if (!cancelled) setPreview(text);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, session, db, format, options]);

  const dialogRef = useDialogKeys(() => setOpen(false), busy);
  if (!open || !session) return null;

  const run = async () => {
    if (!db) return toast('请选择数据库');
    const ext = format === 'html' ? 'html' : 'md';
    const path = await saveFile({
      defaultPath: `${db}-数据字典.${ext}`,
      filters: [
        format === 'html'
          ? { name: 'HTML', extensions: ['html'] }
          : { name: 'Markdown', extensions: ['md'] },
      ],
    });
    if (!path) return;
    setBusy(true);
    try {
      const bytes = await dictionaryExport(session.session_id, db, format, path, options);
      toast(`已导出 ${(bytes / 1024).toFixed(1)} KB → ${path}`);
      setOpen(false);
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const next = () => {
    if (step === 1 && !db) return;
    if (step === 2 && selected.length === 0) return;
    setStep((s) => Math.min(5, s + 1) as Step);
  };
  const prev = () => setStep((s) => Math.max(1, s - 1) as Step);

  const selectAll = (checked: boolean) =>
    setObjects((prev) => prev.map((o) => ({ ...o, checked })));

  const move = (index: number, dir: -1 | 1) => {
    setObjects((prev) => {
      const to = index + dir;
      if (to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  };

  const canNext = step === 1 ? !!db : step === 2 ? selected.length > 0 : true;

  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && setOpen(false)}>
      <div className="dialog dict-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            数据字典
            <span className="viewer-type">第 {step} / 5 步</span>
          </span>
          <button className="icon-btn" onClick={() => !busy && setOpen(false)} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dict-steps">
          {STEPS.map((label, i) => {
            const n = (i + 1) as Step;
            return (
              <button
                key={label}
                className={`dict-step ${step === n ? 'active' : ''} ${step > n ? 'done' : ''}`}
                onClick={() => {
                  if (n < step) setStep(n);
                }}
                disabled={n > step}
              >
                <span className="dict-step-num">{n}</span>
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="dialog-body dict-wizard-body">
          {step === 1 && (
            <>
              <div className="form-row">
                <label>数据库</label>
                <select value={db} onChange={(e) => setDb(e.target.value)}>
                  <option value="">— 选择 —</option>
                  {databases.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-row">
                <label>格式</label>
                <div className="check-row">
                  <label>
                    <input
                      type="radio"
                      checked={format === 'html'}
                      onChange={() => setFormat('html')}
                    />
                    HTML（自带样式，可打印）
                  </label>
                  <label>
                    <input
                      type="radio"
                      checked={format === 'markdown'}
                      onChange={() => setFormat('markdown')}
                    />
                    Markdown
                  </label>
                </div>
              </div>

              <div className="dict-hint">
                导出内容：每张表的注释、列（类型 / 可空 / 默认值 / 键 / 说明）、索引、外键。
                也可以点「下一步」按向导选择对象、模板和布局。
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="dict-step-hint">
                选择要写入字典的对象。默认全选；可以用上下箭头调整顺序。
              </div>
              <div className="dict-object-toolbar">
                <button onClick={() => selectAll(true)}>全选</button>
                <button onClick={() => selectAll(false)}>全不选</button>
                <span className="dict-object-count">
                  已选 {selected.length} / {objects.length}
                </span>
              </div>
              <div className="dict-object-list">
                {objectsLoading ? (
                  <div className="empty-hint">读取对象中…</div>
                ) : objects.length === 0 ? (
                  <div className="empty-hint">该库没有表或视图</div>
                ) : (
                  objects.map((o, i) => (
                    <div className="dict-object-row" key={o.name}>
                      <input
                        type="checkbox"
                        checked={o.checked}
                        onChange={(e) =>
                          setObjects((prev) =>
                            prev.map((x, xi) =>
                              xi === i ? { ...x, checked: e.target.checked } : x,
                            ),
                          )
                        }
                      />
                      <Icon name={o.kind === 'view' ? 'eye' : 'table'} size={13} />
                      <span className="dict-object-name">{o.name}</span>
                      <span className="dict-object-kind">
                        {o.kind === 'view' ? '视图' : '表'}
                      </span>
                      <button
                        className="icon-btn"
                        title="上移"
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <Icon name="chevron-left" size={11} />
                      </button>
                      <button
                        className="icon-btn"
                        title="下移"
                        disabled={i === objects.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <Icon name="chevron-right" size={11} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className="dict-step-hint">选择文档模板。模板只影响排版，不影响采集内容。</div>
              <div className="dict-template-grid">
                {TEMPLATES.map((t) => (
                  <button
                    key={t.id}
                    className={`dict-template-card ${template === t.id ? 'active' : ''}`}
                    onClick={() => setTemplate(t.id)}
                  >
                    <span className="dict-template-name">{t.name}</span>
                    <span className="dict-template-desc">{t.desc}</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <div className="dict-step-hint">选择要包含的内容。取消勾选可以减少文档体积。</div>
              <div className="dict-opt-grid">
                <label className="dict-opt">
                  <input
                    type="checkbox"
                    checked={opts.include_toc}
                    onChange={(e) => setOpts({ ...opts, include_toc: e.target.checked })}
                  />
                  生成目录
                </label>
                <label className="dict-opt">
                  <input
                    type="checkbox"
                    checked={opts.include_views}
                    onChange={(e) => setOpts({ ...opts, include_views: e.target.checked })}
                  />
                  包含视图
                </label>
                <label className="dict-opt">
                  <input
                    type="checkbox"
                    checked={opts.include_indexes}
                    onChange={(e) => setOpts({ ...opts, include_indexes: e.target.checked })}
                  />
                  包含索引
                </label>
                <label className="dict-opt">
                  <input
                    type="checkbox"
                    checked={opts.include_foreign_keys}
                    onChange={(e) => setOpts({ ...opts, include_foreign_keys: e.target.checked })}
                  />
                  包含外键
                </label>
                <label className="dict-opt">
                  <input
                    type="checkbox"
                    checked={opts.include_row_counts}
                    onChange={(e) => setOpts({ ...opts, include_row_counts: e.target.checked })}
                  />
                  包含行数
                </label>
              </div>
            </>
          )}

          {step === 5 && (
            <>
              <div className="dict-preview-toolbar">
                <div className="check-row">
                  <label>
                    <input
                      type="radio"
                      checked={format === 'html'}
                      onChange={() => setFormat('html')}
                    />
                    HTML
                  </label>
                  <label>
                    <input
                      type="radio"
                      checked={format === 'markdown'}
                      onChange={() => setFormat('markdown')}
                    />
                    Markdown
                  </label>
                </div>
                <div className="spacer" />
                <button
                  onClick={() => {
                    if (!session || !db) return;
                    setPreviewLoading(true);
                    void dictionaryPreview(session.session_id, db, format, options)
                      .then(setPreview)
                      .catch((e) => setError(String(e)))
                      .finally(() => setPreviewLoading(false));
                  }}
                  disabled={previewLoading}
                >
                  <Icon name="refresh" size={12} /> 刷新预览
                </button>
              </div>
              {previewLoading ? (
                <div className="empty-hint">生成预览中…</div>
              ) : format === 'html' ? (
                <iframe
                  className="dict-preview-frame"
                  title="数据字典预览"
                  srcDoc={preview}
                />
              ) : (
                <pre className="dict-preview-text">{preview}</pre>
              )}
            </>
          )}

          {error && <div className="error-bar">{error}</div>}
        </div>

        <div className="dialog-footer">
          {step > 1 && (
            <button onClick={prev} disabled={busy}>
              上一步
            </button>
          )}
          <span className="spacer" />
          <button onClick={() => setOpen(false)} disabled={busy}>
            取消
          </button>
          {step === 1 && (
            <button className="primary" onClick={run} disabled={busy || !db}>
              {busy ? '导出中…' : '选择位置并导出'}
            </button>
          )}
          {step < 5 && (
            <button className="primary" onClick={next} disabled={!canNext}>
              下一步
            </button>
          )}
          {step === 5 && (
            <button className="primary" onClick={run} disabled={busy || !db || !selected.length}>
              {busy ? '导出中…' : '导出'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
