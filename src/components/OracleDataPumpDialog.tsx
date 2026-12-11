import { useState } from 'react';
import { api } from '../lib/api';
import { toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { useApp } from '../store/app';
import { Icon } from './Icon';

/** Oracle 数据泵（DBMS_DATAPUMP）导出 / 导入。 */
export function OracleDataPumpDialog({ onClose }: { onClose: () => void }) {
  const session = useApp((s) => s.session);
  const ref = useDialogKeys(onClose);
  const [mode, setMode] = useState<'export' | 'import'>('export');
  const [directory, setDirectory] = useState('DATA_PUMP_DIR');
  const [dumpfile, setDumpfile] = useState('dbstudio.dmp');
  const [logfile, setLogfile] = useState('dbstudio.log');
  const [schemas, setSchemas] = useState('');
  const [tables, setTables] = useState('');
  const [jobName, setJobName] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string[]>([]);
  const [error, setError] = useState('');

  const run = async () => {
    if (!session) return;
    setBusy(true);
    setError('');
    setStatus([]);
    try {
      const job = await api.oracleDatapump(session.session_id, {
        mode,
        directory: directory.trim(),
        dumpfile: dumpfile.trim(),
        logfile: logfile.trim(),
        schemas: schemas
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        tables: tables
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        jobName: jobName.trim(),
      });
      toast(`数据泵作业已启动：${job}`, 'success');
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        try {
          const rows = await api.oracleDatapumpStatus(session.session_id, job);
          if (rows.length) {
            setStatus(rows.map(([name, s]) => `${name}: ${s}`));
            if (rows.some(([, s]) => /COMPLETED|STOPPED|ERROR/i.test(s))) break;
          }
        } catch {
          // 作业刚启动时视图可能还查不到，继续轮询
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog oracle-dp" ref={ref} role="dialog" aria-label="Oracle 数据泵">
        <div className="dialog-header">
          <span>Oracle 数据泵</span>
          <button className="icon-btn" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">
          {error && <div className="dialog-msg">{error}</div>}
          <div className="form-grid">
            <label>
              模式
              <select value={mode} onChange={(e) => setMode(e.target.value as 'export' | 'import')}>
                <option value="export">导出 EXPORT</option>
                <option value="import">导入 IMPORT</option>
              </select>
            </label>
            <label>
              作业名（可选）
              <input
                value={jobName}
                onChange={(e) => setJobName(e.target.value)}
                placeholder="自动生成 DBSTUDIO_..."
              />
            </label>
          </div>
          <div className="form-grid">
            <label>
              DIRECTORY 对象
              <input
                value={directory}
                onChange={(e) => setDirectory(e.target.value)}
                placeholder="DATA_PUMP_DIR"
              />
            </label>
            <label>
              dump 文件
              <input value={dumpfile} onChange={(e) => setDumpfile(e.target.value)} />
            </label>
          </div>
          <label>
            log 文件（可选）
            <input value={logfile} onChange={(e) => setLogfile(e.target.value)} />
          </label>
          <div className="form-grid">
            <label>
              Schema（逗号分隔）
              <input
                value={schemas}
                onChange={(e) => setSchemas(e.target.value)}
                placeholder="SCOTT,HR"
              />
            </label>
            <label>
              表（逗号分隔，优先于 Schema）
              <input
                value={tables}
                onChange={(e) => setTables(e.target.value)}
                placeholder="SCOTT.EMP,SCOTT.DEPT"
              />
            </label>
          </div>
          <div className="opt-note">
            使用 Oracle 服务端 <code>DBMS_DATAPUMP</code>。dump / log 文件位于数据库服务器上的
            DIRECTORY 对象目录，不是客户端本机路径。
          </div>
          {status.length > 0 && (
            <div className="backup-log">
              {status.map((s, i) => (
                <div key={i}>{s}</div>
              ))}
            </div>
          )}
        </div>
        <div className="dialog-footer">
          <span className="dim">{session?.kind ?? ''}</span>
          <div className="grow" />
          <button className="btn" onClick={onClose} disabled={busy}>
            关闭
          </button>
          <button
            className="btn primary"
            onClick={() => void run()}
            disabled={busy || !directory.trim() || !dumpfile.trim()}
          >
            {busy ? '执行中…' : mode === 'export' ? '开始导出' : '开始导入'}
          </button>
        </div>
      </div>
    </div>
  );
}
