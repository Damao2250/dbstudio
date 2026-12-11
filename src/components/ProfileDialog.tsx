import { useEffect, useState } from 'react';
import { dbProfile } from '../lib/api';
import type { ColumnProfile, ProfileResult } from '../lib/types';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';

interface Props {
  sessionId: string;
  db: string;
  table: string;
  onClose: () => void;
}

function qualityClass(q: number): string {
  if (q >= 90) return 'q-good';
  if (q >= 70) return 'q-mid';
  return 'q-bad';
}

function pct(a: number, b: number): string {
  if (b <= 0) return '—';
  return `${((a / b) * 100).toFixed(1)}%`;
}

function ColumnCard({ c }: { c: ColumnProfile }) {
  const [open, setOpen] = useState(false);
  const maxCount = Math.max(1, ...c.buckets.map((b) => b.count));

  return (
    <div className="prof-col">
      <div className="prof-col-hd" onClick={() => setOpen((v) => !v)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        <span className="prof-col-name">{c.column}</span>
        <span className="prof-col-type">{c.type_name}</span>
        <span className={`prof-q ${qualityClass(c.quality)}`}>{c.quality}</span>
      </div>

      <div className="prof-stats">
        <span title="总行数">
          总 <b>{c.total}</b>
        </span>
        <span title="非空数">
          非空 <b>{c.non_null}</b>
        </span>
        <span title="NULL 数" className={c.nulls > 0 ? 'warn' : ''}>
          NULL <b>{c.nulls}</b> <em>{pct(c.nulls, c.total)}</em>
        </span>
        {c.empty_strings > 0 && (
          <span title="空串数" className="warn">
            空串 <b>{c.empty_strings}</b>
          </span>
        )}
        <span title="不同值数">
          不同 <b>{c.distinct}</b>
        </span>
        <span title="只出现一次的值数">
          唯一 <b>{c.unique}</b>
        </span>
      </div>

      {(c.min != null || c.max != null || c.avg != null) && (
        <div className="prof-stats">
          {c.min != null && (
            <span title="最小值">
              最小 <b className="mono">{c.min}</b>
            </span>
          )}
          {c.max != null && (
            <span title="最大值">
              最大 <b className="mono">{c.max}</b>
            </span>
          )}
          {c.avg != null && (
            <span title="平均值">
              平均 <b className="mono">{c.avg.toFixed(2)}</b>
            </span>
          )}
        </div>
      )}

      {c.issues.length > 0 && (
        <div className="prof-issues">
          {c.issues.map((i) => (
            <span key={i} className="prof-issue">
              {i}
            </span>
          ))}
        </div>
      )}

      {open && c.buckets.length > 0 && (
        <div className="prof-buckets">
          {c.buckets.map((b) => (
            <div className="prof-bucket" key={b.value}>
              <span className="prof-bucket-val" title={b.value}>
                {b.value === '' ? <em className="dim">(空)</em> : b.value}
              </span>
              <span className="prof-bucket-bar">
                <span style={{ width: `${(b.count / maxCount) * 100}%` }} />
              </span>
              <span className="prof-bucket-n">{b.count}</span>
            </div>
          ))}
          {c.buckets_truncated && <div className="dim prof-trunc">分布已截断</div>}
        </div>
      )}
      {open && c.buckets.length === 0 && (
        <div className="dim prof-trunc">不同值过多，未做分布统计</div>
      )}
    </div>
  );
}

export function ProfileDialog({ sessionId, db, table, onClose }: Props) {
  const ref = useDialogKeys(onClose);

  const [res, setRes] = useState<ProfileResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await dbProfile(sessionId, db, table);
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
  }, [sessionId, db, table]);

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide" ref={ref} role="dialog" aria-label="数据分析">
        <div className="dialog-header">
          <span>
            <Icon name="chart" /> 数据分析 · {db}.{table}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="x" />
          </button>
        </div>

        <div className="dialog-body prof-bd">
          {busy && <div className="dim">正在分析…（大表可能较慢）</div>}
          {err && <div className="dialog-msg">{err}</div>}

          {res && (
            <>
              <div className="prof-summary">
                <div className={`prof-score ${qualityClass(res.quality)}`}>
                  <b>{res.quality}</b>
                  <em>质量分</em>
                </div>
                <div className="prof-meta">
                  <div>
                    总行数 <b>{res.rows}</b>
                  </div>
                  <div>
                    列数 <b>{res.columns.length}</b>
                  </div>
                  <div>
                    问题列{' '}
                    <b>{res.columns.filter((c) => c.issues.length > 0).length}</b>
                  </div>
                </div>
              </div>

              {res.warnings.length > 0 && (
                <div className="prof-warn">
                  {res.warnings.map((w) => (
                    <div key={w}>⚠ {w}</div>
                  ))}
                </div>
              )}

              <div className="prof-list">
                {res.columns.map((c) => (
                  <ColumnCard key={c.column} c={c} />
                ))}
              </div>
            </>
          )}
        </div>

        <div className="dialog-footer">
          <span className="dim">点击列名展开值分布</span>
          <div className="grow" />
          <button className="btn primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
