import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { copyText } from '../lib/clipboard';
import { toast } from '../lib/ui';
import type { CommandEntry } from '../lib/types';
import { Icon } from './Icon';

/** 命令监控：实时显示用户执行过的 SQL（内存缓冲，最多 500 条） */
export function CommandMonitorDialog() {
  const open = useApp((s) => s.commandMonitorOpen);
  const setOpen = useApp((s) => s.setCommandMonitorOpen);
  const connections = useApp((s) => s.connections);
  const openQueryTab = useApp((s) => s.openQueryTab);

  const [entries, setEntries] = useState<CommandEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [auto, setAuto] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.commandMonitorList(300);
      setEntries(Array.isArray(list) ? list : []);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
    if (!auto) return;
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, [open, auto, load]);

  const connName = useCallback(
    (id: string) => connections.find((c) => c.id === id)?.name ?? id,
    [connections],
  );

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.sql.toLowerCase().includes(q) ||
        connName(e.connection_id).toLowerCase().includes(q) ||
        (e.error ?? '').toLowerCase().includes(q),
    );
  }, [entries, filter, connName]);

  const dialogRef = useDialogKeys(() => setOpen(false), false);
  if (!open) return null;

  const fmtTime = (ms: number) => {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };

  const rerun = (e: CommandEntry) => {
    openQueryTab(e.sql, '命令监控');
    setOpen(false);
  };

  const clear = async () => {
    try {
      await api.commandMonitorClear();
      setEntries([]);
      toast('命令监控已清空');
    } catch (e) {
      toast(String(e), 'error');
    }
  };

  return (
    <div className="dialog-overlay" onMouseDown={() => setOpen(false)}>
      <div
        className="dialog monitor-modal cmdmon-modal"
        ref={dialogRef}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <span>
            命令监控
            <span className="viewer-type">{shown.length} 条</span>
          </span>
          <button className="icon-btn" onClick={() => setOpen(false)} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="monitor-toolbar">
          <button onClick={() => void load()} disabled={loading} title="刷新">
            <Icon name="refresh" size={12} /> 刷新
          </button>
          <label className="monitor-auto">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            每秒自动刷新
          </label>
          <div className="spacer" />
          <input
            className="monitor-filter"
            placeholder="过滤 SQL / 连接 / 错误…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button onClick={() => void clear()} disabled={!entries.length} title="清空监控缓冲">
            <Icon name="trash" size={12} /> 清空
          </button>
        </div>

        {error && <div className="error-bar">{error}</div>}

        <div className="monitor-body">
          {shown.length === 0 ? (
            <div className="empty-hint">
              {loading
                ? '读取中…'
                : entries.length === 0
                  ? '还没有执行记录。打开一个查询并执行 SQL 后，这里会实时出现。'
                  : '没有匹配的记录'}
            </div>
          ) : (
            <table className="monitor-table cmdmon-table">
              <thead>
                <tr>
                  <th style={{ width: 72 }}>时间</th>
                  <th style={{ width: 130 }}>连接</th>
                  <th>SQL</th>
                  <th style={{ width: 70 }}>耗时</th>
                  <th style={{ width: 58 }}>行数</th>
                  <th style={{ width: 58 }}>影响</th>
                  <th style={{ width: 64 }}>状态</th>
                  <th style={{ width: 92 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={e.id} className={e.success ? '' : 'failed'}>
                    <td className="num" title={new Date(e.started_at).toLocaleString()}>
                      {fmtTime(e.started_at)}
                    </td>
                    <td className="dim" title={e.connection_id}>
                      {connName(e.connection_id)}
                    </td>
                    <td className="sql" title={e.sql}>
                      {e.sql.replace(/\s+/g, ' ').slice(0, 240)}
                    </td>
                    <td className="num">{e.duration_ms} ms</td>
                    <td className="num">{e.rows}</td>
                    <td className="num">{e.affected}</td>
                    <td>
                      {e.success ? (
                        <span className="cmdmon-ok">
                          <Icon name="check" size={11} /> 成功
                        </span>
                      ) : (
                        <span className="cmdmon-err" title={e.error ?? ''}>
                          <Icon name="warning" size={11} /> 失败
                        </span>
                      )}
                    </td>
                    <td className="cmdmon-actions">
                      <button
                        title="复制 SQL"
                        onClick={() =>
                          void copyText(e.sql).then((ok) =>
                            toast(ok ? 'SQL 已复制' : '复制失败', ok ? 'success' : 'error'),
                          )
                        }
                      >
                        <Icon name="copy" size={11} />
                      </button>
                      <button title="在新查询标签中重跑" onClick={() => rerun(e)}>
                        <Icon name="play" size={11} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="dialog-footer">
          <span className="hint">
            只记录用户主动执行的 SQL；内部元数据查询不会出现在这里。
          </span>
          <div style={{ flex: 1 }} />
          <button onClick={() => setOpen(false)}>关闭</button>
        </div>
      </div>
    </div>
  );
}
