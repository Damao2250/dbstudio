import { useEffect, useState } from 'react';
import { useLastOptions } from '../lib/lastOptions';
import { useDialogKeys } from '../lib/useDialogKeys';
import { open as openFile, save as saveFile } from '@tauri-apps/plugin-dialog';

import { api } from '../lib/api';
import { backupCancel, backupStart, restoreStart } from '../lib/api';
import type { BackupEvent } from '../lib/types';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { Icon } from './Icon';
import { OracleDataPumpDialog } from './OracleDataPumpDialog';

type Mode = 'backup' | 'restore';

export function BackupDialog() {
  const open = useApp((s) => s.backupOpen);
  const setOpen = useApp((s) => s.setBackupOpen);
  const session = useApp((s) => s.session);
  const databases = useApp((s) => s.databases);
  const activeTabId = useApp((s) => s.activeTabId);
  const tabs = useApp((s) => s.tabs);

  const [mode, setMode] = useState<Mode>('backup');
  const [db, setDb] = useState('');
  const [path, setPath] = useState('');
  const [tables, setTables] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // 备份选项记住上次选择（表清单和路径每次都不同，不记）
  const [lastOpts, patchLastOpts] = useLastOptions('backup', {
    includeStructure: true,
    includeData: true,
    compress: false,
    continueOnError: false,
  });
  const includeStructure = lastOpts.includeStructure;
  const includeData = lastOpts.includeData;
  const compress = lastOpts.compress;
  const continueOnError = lastOpts.continueOnError;
  const setIncludeStructure = (v: boolean) => patchLastOpts({ includeStructure: v });
  const setIncludeData = (v: boolean) => patchLastOpts({ includeData: v });
  const setCompress = (v: boolean) => patchLastOpts({ compress: v });
  const setContinueOnError = (v: boolean) => patchLastOpts({ continueOnError: v });
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const [native, setNative] = useState(false);
  const [dpOpen, setDpOpen] = useState(false);

  const sessionId = session?.session_id ?? '';
  const isSqlServer = session?.kind === 'sqlserver';
  const isOracle = session?.kind === 'oracle';

  // 打开时用当前标签的库做默认值
  useEffect(() => {
    if (!open) return;
    setLogs([]);
    setDone(null);
    setRunning(false);
    setNative(false);
    setDpOpen(false);
    const tab = tabs.find((t) => t.id === activeTabId);
    setDb(tab?.db ?? session?.database ?? '');
    setPicked(new Set());
    setTables([]);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // 切库时拉表清单
  useEffect(() => {
    if (!open || !sessionId || !db) return;
    let alive = true;
    void api
      .metaTables(sessionId, db)
      .then((ts) => {
        if (!alive) return;
        const names = ts.filter((t) => t.kind === 'table').map((t) => t.name);
        setTables(names);
        setPicked(new Set(names));
      })
      .catch(() => alive && setTables([]));
    return () => {
      alive = false;
    };
  }, [open, sessionId, db]);

  const dialogRef = useDialogKeys(() => setOpen(false), running);
  if (!open) return null;

  const onEvent = (e: BackupEvent) => {
    if (e.event === 'log') setLogs((l) => [...l, e.message]);
    else if (e.event === 'progress')
      setLogs((l) => {
        const next = [...l];
        const line = `${e.table}: ${e.rows} 行`;
        if (next.length && next[next.length - 1].startsWith(`${e.table}: `)) {
          next[next.length - 1] = line;
        } else next.push(line);
        return next;
      });
    else if (e.event === 'done')
      setDone(
        mode === 'backup'
          ? `完成：${e.rows} 行，${fmtBytes(e.bytes)}`
          : `完成：执行 ${e.rows} 条语句`,
      );
    else if (e.event === 'error') setLogs((l) => [...l, `✗ ${e.message}`]);
  };

  const pickSave = async () => {
    const p = await saveFile({
      defaultPath: native
        ? `${db || 'backup'}-${stamp()}.bak`
        : `${db || 'backup'}-${stamp()}.sql${compress ? '.gz' : ''}`,
      filters: native
        ? [{ name: 'SQL Server backup', extensions: ['bak'] }]
        : [{ name: 'SQL', extensions: ['sql', 'gz'] }],
    });
    if (p) setPath(p);
  };

  const pickOpen = async () => {
    const p = await openFile({
      multiple: false,
      filters: native
        ? [{ name: 'SQL Server backup', extensions: ['bak'] }]
        : [{ name: 'SQL', extensions: ['sql', 'gz'] }],
    });
    if (typeof p === 'string') setPath(p);
  };

  const run = async () => {
    if (!sessionId) return toast('请选择连接');
    if (!path) return toast('请选择文件路径');
    if ((mode === 'backup' || native) && !db) return toast('请选择数据库');
    if (mode === 'backup' && !native && picked.size === 0) return toast('请至少选择一张表');

    setRunning(true);
    setLogs([]);
    setDone(null);
    try {
      if (native) {
        if (mode === 'backup') {
          await api.sqlserverBackup(sessionId, db, path);
          setDone('完成：SQL Server 原生备份');
        } else {
          await api.sqlserverRestore(sessionId, db, path);
          setDone('完成：SQL Server 原生还原');
        }
        return;
      }
      if (mode === 'backup') {
        await backupStart(
          sessionId,
          db,
          path,
          {
            includeStructure,
            includeData,
            batchSize: 500,
            compress,
            tables: picked.size === tables.length ? null : [...picked],
          },
          onEvent,
        );
      } else {
        await restoreStart(sessionId, path, { continueOnError, batchSize: 500 }, onEvent);
      }
    } catch (e) {
      setLogs((l) => [...l, `✗ ${String(e)}`]);
    } finally {
      setRunning(false);
    }
  };

  const allPicked = tables.length > 0 && picked.size === tables.length;


  return (
    <div className="dialog-overlay" onMouseDown={() => !running && setOpen(false)}>
      <div className="dialog backup-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>备份 / 还原</span>
          <button className="icon-btn" onClick={() => !running && setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-tabs">
          <button
            className={mode === 'backup' ? 'active' : ''}
            onClick={() => setMode('backup')}
          >
            备份
          </button>
          <button
            className={mode === 'restore' ? 'active' : ''}
            onClick={() => setMode('restore')}
          >
            还原
          </button>
        </div>

        <div className="dialog-body backup-body">
          <div className="form-row">
            <label>连接</label>
            <div className="muted">
              {session ? `${session.kind} · ${session.version}` : '（未连接）'}
            </div>
          </div>

          {isSqlServer && (
            <div className="form-row">
              <label>方式</label>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={native}
                  onChange={(e) => setNative(e.target.checked)}
                />
                使用 SQL Server 原生 BACKUP / RESTORE（.bak）
              </label>
            </div>
          )}

          {isOracle && (
            <div className="form-row">
              <label>数据泵</label>
              <button className="btn" onClick={() => setDpOpen(true)}>
                <Icon name="database" /> Oracle 数据泵（DBMS_DATAPUMP）…
              </button>
            </div>
          )}

          {(mode === 'backup' || native) && (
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
          )}

          <div className="form-row">
            <label>文件</label>
            <div className="path-row">
              <input
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder={mode === 'backup' ? '保存到…' : '选择要还原的 .sql'}
              />
              <button onClick={mode === 'backup' ? pickSave : pickOpen}>浏览…</button>
            </div>
          </div>

          {mode === 'backup' && !native ? (
            <>
              <div className="form-row">
                <label>内容</label>
                <div className="check-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={includeStructure}
                      onChange={(e) => setIncludeStructure(e.target.checked)}
                    />
                    表结构
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={includeData}
                      onChange={(e) => setIncludeData(e.target.checked)}
                    />
                    数据
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={compress}
                      onChange={(e) => setCompress(e.target.checked)}
                    />
                    gzip 压缩
                  </label>
                </div>
              </div>

              <div className="form-row tall">
                <label>
                  表
                  <button
                    className="link-btn"
                    onClick={() => setPicked(allPicked ? new Set() : new Set(tables))}
                  >
                    {allPicked ? '全不选' : '全选'}
                  </button>
                </label>
                <div className="table-picker">
                  {tables.length === 0 && <div className="muted">（无表）</div>}
                  {tables.map((t) => (
                    <label key={t} className="table-pick-item">
                      <input
                        type="checkbox"
                        checked={picked.has(t)}
                        onChange={(e) => {
                          const next = new Set(picked);
                          if (e.target.checked) next.add(t);
                          else next.delete(t);
                          setPicked(next);
                        }}
                      />
                      {t}
                    </label>
                  ))}
                </div>
              </div>
            </>
          ) : mode === 'restore' && !native ? (
            <div className="form-row">
              <label>选项</label>
              <div className="check-row">
                <label>
                  <input
                    type="checkbox"
                    checked={continueOnError}
                    onChange={(e) => setContinueOnError(e.target.checked)}
                  />
                  出错后继续执行
                </label>
              </div>
            </div>
          ) : null}

          {native && (
            <div className="opt-note">
              原生备份使用 SQL Server 服务端的 <code>BACKUP DATABASE</code>，
              路径必须是数据库服务器可访问的路径（不是客户端本机路径）。
            </div>
          )}

          {(logs.length > 0 || done) && (
            <div className="backup-log">
              {logs.map((l, i) => (
                <div key={i} className={l.startsWith('✗') ? 'err' : ''}>
                  {l}
                </div>
              ))}
              {done && <div className="ok">{done}</div>}
            </div>
          )}
        </div>

        <div className="dialog-footer">
          {running && (
            <button
              onClick={() => {
                void backupCancel();
                setLogs((l) => [...l, '正在取消…']);
              }}
            >
              取消
            </button>
          )}
          <span className="spacer" />
          <button onClick={() => setOpen(false)} disabled={running}>
            关闭
          </button>
          <button className="primary" onClick={run} disabled={running}>
            {running ? '执行中…' : mode === 'backup' ? '开始备份' : '开始还原'}
          </button>
        </div>
      </div>
      {dpOpen && <OracleDataPumpDialog onClose={() => setDpOpen(false)} />}
    </div>
  );
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
