import { useEffect, useMemo, useState } from 'react';
import { dbAnalyze } from '../lib/api';
import type { AnalysisResult, Severity } from '../lib/types';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';

interface Props {
  sessionId: string;
  db: string;
  onClose: () => void;
}

const SEV_LABEL: Record<Severity, string> = {
  error: '错误',
  warning: '警告',
  info: '提示',
};

const SEV_ORDER: Severity[] = ['error', 'warning', 'info'];

function scoreClass(s: number): string {
  if (s >= 85) return 'q-good';
  if (s >= 60) return 'q-mid';
  return 'q-bad';
}

export function SchemaAnalysisDialog({ sessionId, db, onClose }: Props) {
  const ref = useDialogKeys(onClose);

  const [res, setRes] = useState<AnalysisResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<Severity | 'all'>('all');
  const [q, setQ] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await dbAnalyze(sessionId, db);
        if (alive) setRes(r);
      } catch (e) {
        if (alive) setErr(String(e));
      } finally {
        if (alive) setBusy(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [sessionId, db]);

  const shown = useMemo(() => {
    if (!res) return [];
    const kw = q.trim().toLowerCase();
    return res.issues.filter((i) => {
      if (filter !== 'all' && i.severity !== filter) return false;
      if (!kw) return true;
      return (
        i.table.toLowerCase().includes(kw) ||
        i.target.toLowerCase().includes(kw) ||
        i.message.toLowerCase().includes(kw) ||
        i.rule.toLowerCase().includes(kw)
      );
    });
  }, [res, filter, q]);

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide" ref={ref} role="dialog" aria-label="模式分析">
        <div className="dialog-header">
          <span>
            <Icon name="shield" /> 模式分析 · {db}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="x" />
          </button>
        </div>

        <div className="dialog-body sa-bd">
          {busy && <div className="dim">正在分析库结构…</div>}
          {err && <div className="dialog-msg">{err}</div>}

          {res && (
            <>
              <div className="sa-summary">
                <div className={`prof-score ${scoreClass(res.score)}`}>
                  <b>{res.score}</b>
                  <em>健康分</em>
                </div>
                <div className="sa-counts">
                  <button
                    className={`sa-count sev-error ${filter === 'error' ? 'on' : ''}`}
                    onClick={() => setFilter(filter === 'error' ? 'all' : 'error')}
                  >
                    错误 <b>{res.errors}</b>
                  </button>
                  <button
                    className={`sa-count sev-warning ${filter === 'warning' ? 'on' : ''}`}
                    onClick={() => setFilter(filter === 'warning' ? 'all' : 'warning')}
                  >
                    警告 <b>{res.warnings}</b>
                  </button>
                  <button
                    className={`sa-count sev-info ${filter === 'info' ? 'on' : ''}`}
                    onClick={() => setFilter(filter === 'info' ? 'all' : 'info')}
                  >
                    提示 <b>{res.infos}</b>
                  </button>
                </div>
                <div className="grow" />
                <input
                  className="sa-search"
                  placeholder="搜索表名 / 规则…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>

              <div className="sa-body">
                <div className="sa-issues">
                  {shown.length === 0 && (
                    <div className="dim sa-empty">
                      {res.issues.length === 0 ? '✓ 没有发现问题' : '没有匹配的问题'}
                    </div>
                  )}
                  {shown.map((i, idx) => (
                    <div className={`sa-issue sev-${i.severity}`} key={`${i.rule}-${i.table}-${i.target}-${idx}`}>
                      <div className="sa-issue-hd">
                        <span className={`sa-badge sev-${i.severity}`}>{SEV_LABEL[i.severity]}</span>
                        <span className="sa-table">{i.table}</span>
                        {i.target && <span className="sa-target">{i.target}</span>}
                        <div className="grow" />
                        <span className="sa-rule mono">{i.rule}</span>
                      </div>
                      <div className="sa-msg">{i.message}</div>
                      <div className="sa-sug">→ {i.suggestion}</div>
                    </div>
                  ))}
                </div>

                <div className="sa-tables">
                  <div className="sa-tables-hd">表概览（{res.tables.length}）</div>
                  <div className="sa-tables-scroll">
                    {res.tables.map((t) => (
                      <div className="sa-table-row" key={t.table}>
                        <span className="sa-table-name" title={t.table}>
                          {t.table}
                        </span>
                        <span className="dim">
                          {t.columns} 列 · {t.indexes} 索引
                        </span>
                        {!t.has_pk && <span className="sa-nopk">无主键</span>}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="dialog-footer">
          <span className="dim">
            {SEV_ORDER.map((s) => SEV_LABEL[s]).join(' / ')} 三档，只读分析不改结构
          </span>
          <div className="grow" />
          <button className="btn primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
