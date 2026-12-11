import { useEffect, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import type { HistoryRow } from '../lib/types';

export function HistoryPanel({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [q, setQ] = useState('');
  const openQueryTab = useApp((s) => s.openQueryTab);

  useEffect(() => {
    void api.historyList(300).then(setRows).catch(() => {});
  }, []);

  const filtered = rows.filter(
    (r) => !q || r.sql.toLowerCase().includes(q.toLowerCase()),
  );

  const dialogRef = useDialogKeys(onClose, false);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog wide" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
        <h3>查询历史（{filtered.length}）</h3>
        <input placeholder="搜索 SQL…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="history-list">
          {filtered.map((r) => (
            <div
              key={r.id}
              className={`history-item ${r.success ? '' : 'failed'}`}
              onClick={() => {
                openQueryTab(r.sql, '历史查询');
                onClose();
              }}
            >
              <div className="history-sql">{r.sql.replace(/\s+/g, ' ').slice(0, 160)}</div>
              <div className="history-meta">
                {new Date(r.started_at * 1000).toLocaleString()} · {r.duration_ms} ms ·{' '}
                {r.row_count} 行 {r.success ? '' : `· ❌ ${r.error ?? ''}`}
              </div>
            </div>
          ))}
          {!filtered.length && <div className="hint">暂无历史</div>}
        </div>
        <div className="dialog-footer">
          <div style={{ flex: 1 }} />
          <button onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
