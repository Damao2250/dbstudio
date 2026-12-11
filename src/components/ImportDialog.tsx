import { useEffect, useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { open as openFile } from '@tauri-apps/plugin-dialog';
import { Channel } from '@tauri-apps/api/core';

import { importCancel, importPreview, importRun, importSheets } from '../lib/api';
import type { ImportEvent, ImportOptions, ImportPreview } from '../lib/types';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { Icon } from './Icon';

const EMPTY: ImportOptions = {
  format: 'csv',
  delimiter: ',',
  hasHeader: true,
  skipRows: 0,
  emptyAsNull: false,
  batchSize: 500,
  truncateFirst: false,
  sheet: null,
};

export function ImportDialog() {
  const open = useApp((s) => s.importOpen);
  const setOpen = useApp((s) => s.setImportOpen);
  const target = useApp((s) => s.importTarget);
  const session = useApp((s) => s.session);
  const refreshTables = useApp((s) => s.refreshTables);
  const loadData = useApp((s) => s.loadData);
  const tabs = useApp((s) => s.tabs);

  const [path, setPath] = useState('');
  const [opts, setOpts] = useState<ImportOptions>(EMPTY);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ rows: number; total: number } | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [sheets, setSheets] = useState<string[]>([]);

  // 打开时重置
  useEffect(() => {
    if (!open) return;
    setPath('');
    setOpts(EMPTY);
    setPreview(null);
    setMapping([]);
    setLogs([]);
    setProgress(null);
    setRunning(false);
    setSheets([]);
  }, [open]);

  // 文件或选项变化 → 重新预览
  useEffect(() => {
    if (!open || !path || !session || !target) return;
    let alive = true;
    setLoading(true);
    void importPreview(session.session_id, target.db, target.table, path, opts)
      .then((p) => {
        if (!alive) return;
        setPreview(p);
        // 默认映射：同名优先，否则按顺序
        setMapping(
          p.source_columns.map((src) => {
            const exact = p.target_columns.find(
              (t) => t.toLowerCase() === src.toLowerCase(),
            );
            return exact ?? null;
          }),
        );
      })
      .catch((e) => {
        if (!alive) return;
        setPreview(null);
        toast(String(e), 'error');
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open, path, opts, session, target]);

  const mappedCount = useMemo(() => mapping.filter(Boolean).length, [mapping]);

  const dialogRef = useDialogKeys(() => setOpen(false), false);
  if (!open || !target) return null;

  const pick = async () => {
    const p = await openFile({
      multiple: false,
      filters: [
        { name: '数据文件', extensions: ['csv', 'tsv', 'txt', 'json', 'xlsx', 'xls', 'ods'] },
        { name: '全部', extensions: ['*'] },
      ],
    });
    if (typeof p === 'string') {
      setPath(p);
      const lower = p.toLowerCase();
      const isExcel = /\.(xlsx|xls|xlsm|ods)$/.test(lower);
      setOpts((o) => ({
        ...o,
        format: isExcel ? 'excel' : lower.endsWith('.json') ? 'json' : 'csv',
        sheet: null,
      }));
      if (isExcel) {
        void importSheets(p)
          .then((list) => {
            setSheets(list);
            if (list.length) setOpts((o) => ({ ...o, sheet: list[0] }));
          })
          .catch(() => setSheets([]));
      } else {
        setSheets([]);
      }
    }
  };

  const run = async () => {
    if (!session || !preview) return;
    if (mappedCount === 0) return toast('请至少映射一列');
    setRunning(true);
    setLogs([]);
    setProgress({ rows: 0, total: preview.total_rows });
    try {
      const ch = new Channel<ImportEvent>();
      ch.onmessage = (e) => {
        if (e.event === 'log') setLogs((l) => [...l, e.message]);
        else if (e.event === 'progress') setProgress({ rows: e.rows, total: e.total });
        else if (e.event === 'done') {
          setLogs((l) => [...l, `完成：导入 ${e.rows} 行`]);
          toast(`导入完成：${e.rows} 行`);
        } else if (e.event === 'error') setLogs((l) => [...l, `✗ ${e.message}`]);
      };
      const n = await importRun(
        {
          sessionId: session.session_id,
          database: target.db,
          table: target.table,
          path,
          mapping,
          options: opts,
        },
        ch,
      );
      await refreshTables(target.db);
      // 如果目标表正开着，刷新它
      const t = tabs.find(
        (x) => x.kind === 'data' && x.db === target.db && x.table === target.table,
      );
      if (t) await loadData(t.id, { offset: 0 });
      setLogs((l) => [...l, `✓ 已导入 ${n} 行`]);
    } catch (e) {
      setLogs((l) => [...l, `✗ ${String(e)}`]);
    } finally {
      setRunning(false);
    }
  };


  return (
    <div className="dialog-overlay" onMouseDown={() => !running && setOpen(false)}>
      <div className="dialog import-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            导入数据
            <span className="viewer-type">
              {target.db}.{target.table}
            </span>
          </span>
          <button className="icon-btn" onClick={() => !running && setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-body import-body">
          <div className="form-row">
            <label>文件</label>
            <div className="path-row">
              <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="选择 CSV / JSON 文件…" />
              <button onClick={pick}>浏览…</button>
            </div>
          </div>

          <div className="form-row">
            <label>格式</label>
            <div className="check-row">
              <label>
                <input
                  type="radio"
                  checked={opts.format === 'csv'}
                  onChange={() => setOpts({ ...opts, format: 'csv' })}
                />
                CSV
              </label>
              <label>
                <input
                  type="radio"
                  checked={opts.format === 'json'}
                  onChange={() => setOpts({ ...opts, format: 'json' })}
                />
                JSON
              </label>
              <label>
                <input
                  type="radio"
                  checked={opts.format === 'excel'}
                  onChange={() => {
                    setOpts({ ...opts, format: 'excel' });
                    if (path && !sheets.length) {
                      void importSheets(path)
                        .then((list) => {
                          setSheets(list);
                          if (list.length) setOpts((o) => ({ ...o, sheet: list[0] }));
                        })
                        .catch(() => setSheets([]));
                    }
                  }}
                />
                Excel
              </label>
              {opts.format === 'csv' && (
                <>
                  <span className="inline-sep" />
                  <span className="inline-label">分隔符</span>
                  <select
                    value={opts.delimiter}
                    onChange={(e) => setOpts({ ...opts, delimiter: e.target.value })}
                    className="mini-select"
                  >
                    <option value=",">逗号 ,</option>
                    <option value=";">分号 ;</option>
                    <option value={'\t'}>制表符</option>
                    <option value="|">竖线 |</option>
                  </select>
                </>
              )}
            </div>
          </div>

          {opts.format === 'excel' && sheets.length > 0 && (
            <div className="form-row">
              <label>工作表</label>
              <select
                value={opts.sheet ?? sheets[0]}
                onChange={(e) => setOpts({ ...opts, sheet: e.target.value })}
              >
                {sheets.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="form-row">
            <label>选项</label>
            <div className="check-row">
              {opts.format !== 'json' && (
                <label>
                  <input
                    type="checkbox"
                    checked={opts.hasHeader}
                    onChange={(e) => setOpts({ ...opts, hasHeader: e.target.checked })}
                  />
                  首行为表头
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={opts.emptyAsNull}
                  onChange={(e) => setOpts({ ...opts, emptyAsNull: e.target.checked })}
                />
                空串视为 NULL
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={opts.truncateFirst}
                  onChange={(e) => setOpts({ ...opts, truncateFirst: e.target.checked })}
                />
                导入前清空表
              </label>
              <span className="inline-sep" />
              <span className="inline-label">跳过行</span>
              <input
                type="number"
                min={0}
                value={opts.skipRows}
                onChange={(e) => setOpts({ ...opts, skipRows: Number(e.target.value) || 0 })}
                className="mini-num"
              />
            </div>
          </div>

          {loading && <div className="muted">读取中…</div>}

          {preview && (
            <>
              <div className="import-summary">
                共 <b>{preview.total_rows}</b> 行 · 源 {preview.source_columns.length} 列 ·
                已映射 <b>{mappedCount}</b> 列
              </div>

              <div className="import-map">
                <div className="import-map-head">
                  <span>源列</span>
                  <span />
                  <span>目标列</span>
                </div>
                <div className="import-map-list">
                  {preview.source_columns.map((src, i) => (
                    <div key={i} className="import-map-row">
                      <span className="src-col" title={src}>
                        {src}
                      </span>
                      <span className="arrow">→</span>
                      <select
                        value={mapping[i] ?? ''}
                        onChange={(e) => {
                          const next = [...mapping];
                          next[i] = e.target.value || null;
                          setMapping(next);
                        }}
                      >
                        <option value="">（不导入）</option>
                        {preview.target_columns.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              <div className="import-preview">
                <table>
                  <thead>
                    <tr>
                      {preview.source_columns.map((c, i) => (
                        <th key={i} className={mapping[i] ? '' : 'dim'}>
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.slice(0, 20).map((r, ri) => (
                      <tr key={ri}>
                        {preview.source_columns.map((_, ci) => (
                          <td key={ci} className={mapping[ci] ? '' : 'dim'}>
                            {r[ci] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {(logs.length > 0 || progress) && (
            <div className="backup-log">
              {progress && (
                <div className="import-progress">
                  <div
                    className="import-progress-bar"
                    style={{
                      width: `${progress.total ? (progress.rows / progress.total) * 100 : 0}%`,
                    }}
                  />
                  <span>
                    {progress.rows} / {progress.total}
                  </span>
                </div>
              )}
              {logs.map((l, i) => (
                <div key={i} className={l.startsWith('✗') ? 'err' : l.startsWith('✓') ? 'ok' : ''}>
                  {l}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dialog-footer">
          <span className="hint">支持 CSV / JSON / Excel（xlsx · xls · ods）</span>
          <span className="spacer" />
          <button onClick={() => setOpen(false)} disabled={running}>
            关闭
          </button>
          {running && (
            <button
              onClick={async () => {
                if (!session) return;
                await importCancel(session.session_id);
                setLogs((l) => [...l, '正在取消…']);
              }}
            >
              取消
            </button>
          )}
          <button
            className="primary"
            onClick={run}
            disabled={running || !preview || mappedCount === 0}
          >
            {running ? '导入中…' : '开始导入'}
          </button>
        </div>
      </div>
    </div>
  );
}
