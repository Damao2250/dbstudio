import { useEffect, useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';

import { serverKill, serverProcesses, serverStatus, serverVariables } from '../lib/api';
import type { ProcessRow } from '../lib/types';
import { useApp } from '../store/app';
import { confirmDialog, toast } from '../lib/ui';
import { Icon } from './Icon';

type Tab = 'processes' | 'status' | 'variables';

export function ServerMonitorDialog() {
  const open = useApp((s) => s.monitorOpen);
  const setOpen = useApp((s) => s.setMonitorOpen);
  const session = useApp((s) => s.session);

  const [tab, setTab] = useState<Tab>('processes');
  const [procs, setProcs] = useState<ProcessRow[]>([]);
  const [status, setStatus] = useState<[string, string][]>([]);
  const [vars, setVars] = useState<[string, string][]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [auto, setAuto] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!session) return;
    setLoading(true);
    setError(null);
    try {
      if (tab === 'processes') {
        setProcs(await serverProcesses(session.session_id));
      } else if (tab === 'status') {
        setStatus(await serverStatus(session.session_id));
      } else {
        setVars(await serverVariables(session.session_id));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab]);

  // 自动刷新（仅进程页）
  useEffect(() => {
    if (!open || !auto || tab !== 'processes') return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, auto, tab]);

  const f = filter.trim().toLowerCase();
  const shownProcs = useMemo(
    () =>
      procs.filter(
        (p) =>
          !f ||
          p.id.includes(f) ||
          p.user.toLowerCase().includes(f) ||
          p.host.toLowerCase().includes(f) ||
          p.database.toLowerCase().includes(f) ||
          p.info.toLowerCase().includes(f),
      ),
    [procs, f],
  );

  const shownKv = useMemo(() => {
    const src = tab === 'status' ? status : vars;
    return src.filter(([k, v]) => !f || k.toLowerCase().includes(f) || v.toLowerCase().includes(f));
  }, [tab, status, vars, f]);

  const dialogRef = useDialogKeys(() => setOpen(false), false);
  if (!open || !session) return null;

  const kill = async (p: ProcessRow) => {
    const ok = await confirmDialog({
      title: '终止会话',
      message: `确定终止会话 ${p.id}（${p.user}@${p.host}）？\n正在执行的事务会回滚。`,
      danger: true,
      okText: '终止',
    });
    if (!ok) return;
    try {
      await serverKill(session.session_id, p.id);
      toast(`已终止会话 ${p.id}`);
      await load();
    } catch (e) {
      toast(String(e), 'error');
    }
  };


  return (
    <div className="dialog-overlay" onMouseDown={() => setOpen(false)}>
      <div className="dialog monitor-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            服务器监控
            <span className="viewer-type">{session.kind}</span>
          </span>
          <button className="icon-btn" onClick={() => setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-tabs">
          <button
            className={tab === 'processes' ? 'active' : ''}
            onClick={() => setTab('processes')}
          >
            进程 {procs.length > 0 && tab === 'processes' ? `(${procs.length})` : ''}
          </button>
          <button className={tab === 'status' ? 'active' : ''} onClick={() => setTab('status')}>
            状态
          </button>
          <button
            className={tab === 'variables' ? 'active' : ''}
            onClick={() => setTab('variables')}
          >
            变量
          </button>
        </div>

        <div className="monitor-toolbar">
          <button onClick={() => void load()} disabled={loading} title="刷新">
            <Icon name="refresh" size={12} /> 刷新
          </button>
          {tab === 'processes' && (
            <label className="monitor-auto">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              每 3 秒自动刷新
            </label>
          )}
          <div className="spacer" />
          <input
            className="monitor-filter"
            placeholder="过滤…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>

        {error && <div className="error-bar">{error}</div>}

        <div className="monitor-body">
          {tab === 'processes' ? (
            shownProcs.length === 0 ? (
              <div className="empty-hint">
                {loading ? '读取中…' : '没有进程（该数据源可能不支持）'}
              </div>
            ) : (
              <table className="monitor-table">
                <thead>
                  <tr>
                    <th style={{ width: 56 }}>ID</th>
                    <th style={{ width: 88 }}>用户</th>
                    <th style={{ width: 128 }}>来源</th>
                    <th style={{ width: 100 }}>数据库</th>
                    <th style={{ width: 78 }}>命令</th>
                    <th style={{ width: 74 }}>时间</th>
                    <th style={{ width: 108 }}>状态</th>
                    <th>SQL</th>
                    <th style={{ width: 66 }} />
                  </tr>
                </thead>
                <tbody>
                  {shownProcs.map((p) => (
                    <tr key={p.id}>
                      <td className="num">{p.id}</td>
                      <td>{p.user}</td>
                      <td className="dim">{p.host}</td>
                      <td>{p.database}</td>
                      <td>{p.command}</td>
                      <td className="num">{p.time}</td>
                      <td className="dim">{p.state}</td>
                      <td className="sql" title={p.info}>
                        {p.info}
                      </td>
                      <td>
                        <button
                          className="kill-btn"
                          title="终止该会话"
                          onClick={() => void kill(p)}
                        >
                          终止
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : shownKv.length === 0 ? (
            <div className="empty-hint">
              {loading ? '读取中…' : tab === 'status' ? '没有状态数据' : '没有变量数据'}
            </div>
          ) : (
            <table className="monitor-table kv">
              <thead>
                <tr>
                  <th style={{ width: 320 }}>名称</th>
                  <th>值</th>
                </tr>
              </thead>
              <tbody>
                {shownKv.map(([k, v]) => (
                  <tr key={k}>
                    <td className="mono">{k}</td>
                    <td className="mono dim" title={v}>
                      {v}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="dialog-footer">
          <span className="hint">
            {tab === 'processes'
              ? `${shownProcs.length} / ${procs.length} 个进程`
              : `${shownKv.length} 项`}
          </span>
          <span className="spacer" />
          <button onClick={() => setOpen(false)}>关闭</button>
        </div>
      </div>
    </div>
  );
}
