import { useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { open as openFile } from '@tauri-apps/plugin-dialog';
import { runSqlFile } from '../lib/api';
import type { RunFileResult } from '../lib/types';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { Icon } from './Icon';

/**
 * 运行命令文件（对齐 Navicat 的「运行 SQL 文件」）。
 *
 * 逐条执行并显示每条的结果，失败可继续。
 */
export function RunFileDialog({ onClose }: { onClose: () => void }) {
  const session = useApp((s) => s.session);
  const loadDatabases = useApp((s) => s.loadDatabases);

  const [path, setPath] = useState('');
  const [continueOnError, setContinueOnError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RunFileResult | null>(null);
  const [onlyFailed, setOnlyFailed] = useState(false);

  const dialogRef = useDialogKeys(onClose, busy);

  const pick = async () => {
    const p = await openFile({
      multiple: false,
      filters: [
        { name: 'SQL', extensions: ['sql', 'txt'] },
        { name: '全部', extensions: ['*'] },
      ],
    });
    if (typeof p === 'string') setPath(p);
  };

  const run = async () => {
    if (!session) return toast('请先连接数据库');
    if (!path) return toast('请选择 SQL 文件');
    setBusy(true);
    setResult(null);
    try {
      const r = await runSqlFile(session.session_id, path, continueOnError, null);
      setResult(r);
      if (r.failed === 0) toast(`执行完成：${r.succeeded}/${r.total} 条`);
      else toast(`${r.succeeded} 成功 / ${r.failed} 失败`, 'error');
      // 结构可能变了，刷新对象树
      await loadDatabases();
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const shown = result
    ? onlyFailed
      ? result.steps.filter((s) => !s.ok)
      : result.steps
    : [];

  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && onClose()}>
      <div className="dialog runfile-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            运行 SQL 文件
            <span className="viewer-type">{session?.kind ?? '未连接'}</span>
          </span>
          <button className="icon-btn" onClick={() => !busy && onClose()}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-body runfile-body">
          <div className="form-row">
            <label>文件</label>
            <div className="path-row">
              <input
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="选择 .sql 文件…"
              />
              <button onClick={pick}>浏览…</button>
            </div>
          </div>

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
              {result && (
                <label>
                  <input
                    type="checkbox"
                    checked={onlyFailed}
                    onChange={(e) => setOnlyFailed(e.target.checked)}
                  />
                  只看失败
                </label>
              )}
            </div>
          </div>

          {result && (
            <>
              <div className="runfile-summary">
                <span className="stat ok">✓ {result.succeeded} 成功</span>
                {result.failed > 0 && <span className="stat err">✗ {result.failed} 失败</span>}
                <span className="muted">共 {result.total} 条</span>
              </div>

              <div className="runfile-list">
                {shown.length === 0 && <div className="empty-hint">没有要显示的语句</div>}
                {shown.map((s) => (
                  <div key={s.index} className={`runfile-step ${s.ok ? 'ok' : 'err'}`}>
                    <span className="runfile-idx">{s.index + 1}</span>
                    <span className="runfile-status">{s.ok ? '✓' : '✗'}</span>
                    <span className="runfile-sql" title={s.sql}>
                      {s.sql.replace(/\s+/g, ' ').slice(0, 160)}
                    </span>
                    <span className="runfile-affected">
                      {s.ok ? `${s.affected} 行` : ''}
                    </span>
                    {s.error && (
                      <div className="runfile-err" title={s.error}>
                        {s.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {!result && !busy && (
            <div className="hint">
              文件按方言的语句分隔规则切分（能正确处理字符串里的分号和注释）。执行前建议先备份。
            </div>
          )}
        </div>

        <div className="dialog-footer">
          <span className="spacer" />
          <button onClick={onClose} disabled={busy}>
            关闭
          </button>
          <button className="primary" onClick={run} disabled={busy || !path}>
            {busy ? '执行中…' : '开始执行'}
          </button>
        </div>
      </div>
    </div>
  );
}
