import { useEffect, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { save as saveFile } from '@tauri-apps/plugin-dialog';

import { taskDelete, taskList, taskRunNow, taskSave } from '../lib/api';
import type { Task } from '../lib/types';
import { useApp } from '../store/app';
import { confirmDialog, toast } from '../lib/ui';
import { Icon } from './Icon';

const PRESETS: { label: string; cron: string }[] = [
  { label: '每小时', cron: '0 * * * *' },
  { label: '每天 02:00', cron: '0 2 * * *' },
  { label: '每天 03:30', cron: '30 3 * * *' },
  { label: '每周一 01:00', cron: '0 1 * * 1' },
  { label: '每月 1 号 04:00', cron: '0 4 1 * *' },
  { label: '每 15 分钟', cron: '*/15 * * * *' },
];

function blank(connectionId: string): Task {
  return {
    id: '',
    name: '新建任务',
    kind: 'backup',
    connection_id: connectionId,
    database: '',
    cron: '0 3 * * *',
    enabled: true,
    output_path: '',
    include_structure: true,
    include_data: true,
    compress: false,
    tables: [],
    sql: '',
    last_run: null,
    last_status: null,
    last_message: null,
  };
}

export function ScheduleDialog() {
  const open = useApp((s) => s.scheduleOpen);
  const setOpen = useApp((s) => s.setScheduleOpen);
  const connections = useApp((s) => s.connections);
  const session = useApp((s) => s.session);
  const databases = useApp((s) => s.databases);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [editing, setEditing] = useState<Task | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => {
    void taskList()
      .then(setTasks)
      .catch(() => setTasks([]));
  };

  useEffect(() => {
    if (open) reload();
  }, [open]);

  const dialogRef = useDialogKeys(() => setOpen(false), busy);
  if (!open) return null;

  const startNew = () => {
    const cid = connections[0]?.id ?? '';
    setEditing(blank(cid));
  };

  const save = async () => {
    if (!editing) return;
    if (!editing.name.trim()) return toast('请填写任务名称');
    if (!editing.connection_id) return toast('请选择连接');
    if (editing.kind === 'backup' && !editing.output_path.trim())
      return toast('请填写输出路径');
    if (editing.kind === 'query' && !editing.sql.trim()) return toast('请填写 SQL');
    setBusy(true);
    try {
      await taskSave(editing);
      setEditing(null);
      reload();
      toast('已保存');
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (t: Task) => {
    if (!(await confirmDialog({ title: '删除任务', message: `确定删除「${t.name}」？`, danger: true, okText: '删除' }))) return;
    try {
      await taskDelete(t.id);
      reload();
    } catch (e) {
      // 不 catch 会变成未处理的 Promise 拒绝，用户界面上什么都不会发生
      toast(String(e), 'error');
    }
  };

  const runNow = async (t: Task) => {
    setBusy(true);
    try {
      const o = await taskRunNow(t.id);
      toast(o.ok ? `✓ ${o.message}` : `✗ ${o.message}`);
      reload();
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (t: Task) => {
    try {
      await taskSave({ ...t, enabled: !t.enabled });
      reload();
    } catch (e) {
      toast(String(e), 'error');
    }
  };


  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && setOpen(false)}>
      <div className="dialog schedule-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>计划任务</span>
          <button className="icon-btn" onClick={() => !busy && setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        {editing ? (
          <>
            <div className="dialog-body schedule-body">
              <div className="form-row">
                <label>名称</label>
                <input
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </div>

              <div className="form-row">
                <label>类型</label>
                <div className="check-row">
                  <label>
                    <input
                      type="radio"
                      checked={editing.kind === 'backup'}
                      onChange={() => setEditing({ ...editing, kind: 'backup' })}
                    />
                    备份
                  </label>
                  <label>
                    <input
                      type="radio"
                      checked={editing.kind === 'query'}
                      onChange={() => setEditing({ ...editing, kind: 'query' })}
                    />
                    执行 SQL
                  </label>
                </div>
              </div>

              <div className="form-row">
                <label>连接</label>
                <select
                  value={editing.connection_id}
                  onChange={(e) =>
                    setEditing({ ...editing, connection_id: e.target.value })
                  }
                >
                  <option value="">— 选择 —</option>
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.kind})
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-row">
                <label>数据库</label>
                <input
                  value={editing.database}
                  onChange={(e) => setEditing({ ...editing, database: e.target.value })}
                  placeholder={session?.database ?? '库名'}
                  list="sched-dbs"
                />
                <datalist id="sched-dbs">
                  {databases.map((d) => (
                    <option key={d} value={d} />
                  ))}
                </datalist>
              </div>

              <div className="form-row">
                <label>cron</label>
                <div className="path-row">
                  <input
                    value={editing.cron}
                    onChange={(e) => setEditing({ ...editing, cron: e.target.value })}
                    placeholder="分 时 日 月 周"
                  />
                  <select
                    value=""
                    onChange={(e) =>
                      e.target.value && setEditing({ ...editing, cron: e.target.value })
                    }
                  >
                    <option value="">常用…</option>
                    {PRESETS.map((p) => (
                      <option key={p.cron} value={p.cron}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {editing.kind === 'backup' ? (
                <>
                  <div className="form-row">
                    <label>输出</label>
                    <div className="path-row">
                      <input
                        value={editing.output_path}
                        onChange={(e) =>
                          setEditing({ ...editing, output_path: e.target.value })
                        }
                        placeholder="D:/backup/{name}-{date}.sql"
                      />
                      <button
                        onClick={async () => {
                          const p = await saveFile({
                            defaultPath: `${editing.name}-{date}.sql`,
                            filters: [{ name: 'SQL', extensions: ['sql', 'gz'] }],
                          });
                          if (p) setEditing({ ...editing, output_path: p });
                        }}
                      >
                        浏览…
                      </button>
                    </div>
                  </div>
                  <div className="form-row">
                    <label>内容</label>
                    <div className="check-row">
                      <label>
                        <input
                          type="checkbox"
                          checked={editing.include_structure}
                          onChange={(e) =>
                            setEditing({ ...editing, include_structure: e.target.checked })
                          }
                        />
                        表结构
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={editing.include_data}
                          onChange={(e) =>
                            setEditing({ ...editing, include_data: e.target.checked })
                          }
                        />
                        数据
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={editing.compress}
                          onChange={(e) =>
                            setEditing({ ...editing, compress: e.target.checked })
                          }
                        />
                        gzip
                      </label>
                    </div>
                  </div>
                  <div className="hint">
                    路径支持占位符：<code>{'{name}'}</code> <code>{'{date}'}</code>{' '}
                    <code>{'{time}'}</code>
                  </div>
                </>
              ) : (
                <div className="form-row tall">
                  <label>SQL</label>
                  <textarea
                    className="sched-sql"
                    value={editing.sql}
                    onChange={(e) => setEditing({ ...editing, sql: e.target.value })}
                    placeholder="DELETE FROM logs WHERE created_at < NOW() - INTERVAL 30 DAY"
                  />
                </div>
              )}

              <div className="form-row">
                <label>启用</label>
                <div className="check-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={editing.enabled}
                      onChange={(e) => setEditing({ ...editing, enabled: e.target.checked })}
                    />
                    参与调度
                  </label>
                </div>
              </div>
            </div>

            <div className="dialog-footer">
              <button onClick={() => setEditing(null)} disabled={busy}>
                返回
              </button>
              <span className="spacer" />
              <button className="primary" onClick={save} disabled={busy}>
                保存
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="dialog-body schedule-list">
              {tasks.length === 0 && (
                <div className="empty-hint">
                  还没有计划任务。点「新建」创建定时备份或定时 SQL。
                </div>
              )}
              {tasks.map((t) => (
                <div key={t.id} className={`task-row ${t.enabled ? '' : 'off'}`}>
                  <input
                    type="checkbox"
                    checked={t.enabled}
                    onChange={() => void toggle(t)}
                    title="启用 / 停用"
                  />
                  <div className="task-main">
                    <div className="task-name">
                      {t.name}
                      <span className="task-kind">
                        {t.kind === 'backup' ? '备份' : 'SQL'}
                      </span>
                    </div>
                    <div className="task-meta">
                      <code>{t.cron}</code>
                      {t.database && <span>· {t.database}</span>}
                      {t.last_run && <span>· 上次 {t.last_run}</span>}
                      {t.last_status && (
                        <span className={t.last_status === 'ok' ? 'ok' : 'err'}>
                          · {t.last_status === 'ok' ? '成功' : '失败'}
                        </span>
                      )}
                    </div>
                    {t.last_message && (
                      <div className="task-msg" title={t.last_message}>
                        {t.last_message}
                      </div>
                    )}
                  </div>
                  <div className="task-actions">
                    <button onClick={() => void runNow(t)} disabled={busy}>
                      立即执行
                    </button>
                    <button onClick={() => setEditing({ ...t })}>编辑</button>
                    <button onClick={() => void remove(t)}>删除</button>
                  </div>
                </div>
              ))}
            </div>
            <div className="dialog-footer">
              <span className="hint">调度器在后台运行，每 20 秒检查一次</span>
              <span className="spacer" />
              <button onClick={() => setOpen(false)}>关闭</button>
              <button className="primary" onClick={startNew}>
                新建
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
