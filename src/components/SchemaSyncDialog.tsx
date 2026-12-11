import { useEffect, useRef, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { confirmDialog, toast } from '../lib/ui';
import { Icon } from './Icon';
import type { CompareResult, SessionInfo, TableDiff } from '../lib/types';

/**
 * 打开（或复用）某个连接的会话。
 *
 * 只有「store 里没有这个会话」时才真正 open，并告诉调用方是不是新建的：
 * 对话框关闭时只能关掉自己新建的会话，否则会把用户主界面正在用的连接关掉。
 */
async function ensureSession(
  connId: string,
  sessions: Record<string, SessionInfo>,
): Promise<{ sid: string; opened: boolean }> {
  if (sessions[connId]) return { sid: connId, opened: false };
  await api.sessionOpen(connId);
  return { sid: connId, opened: true };
}

const ACTION_LABEL: Record<string, string> = {
  create: '新建',
  alter: '修改',
  drop: '删除',
  same: '一致',
};

export function SchemaSyncDialog({ onClose }: { onClose: () => void }) {
  const connections = useApp((s) => s.connections);
  const session = useApp((s) => s.session);
  const sessions = useApp((s) => s.sessions);

  const [srcConn, setSrcConn] = useState(session?.session_id ?? connections[0]?.id ?? '');
  const [srcDbs, setSrcDbs] = useState<string[]>([]);
  const [srcDb, setSrcDb] = useState('');

  const [tgtConn, setTgtConn] = useState(session?.session_id ?? connections[0]?.id ?? '');
  const [tgtDbs, setTgtDbs] = useState<string[]>([]);
  const [tgtDb, setTgtDb] = useState('');

  const [dropExtra, setDropExtra] = useState(false);
  const [withFk, setWithFk] = useState(true);

  const [result, setResult] = useState<CompareResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const openedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!srcConn) return;
    void (async () => {
      try {
        const { sid, opened } = await ensureSession(srcConn, sessions);
        if (opened) openedRef.current.add(sid);
        setSrcDbs(await api.metaDatabases(sid));
      } catch (e) {
        toast(String(e), 'error');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcConn]);

  useEffect(() => {
    if (!tgtConn) return;
    void (async () => {
      try {
        const { sid, opened } = await ensureSession(tgtConn, sessions);
        if (opened) openedRef.current.add(sid);
        setTgtDbs(await api.metaDatabases(sid));
      } catch (e) {
        toast(String(e), 'error');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tgtConn]);

  const runCompare = async () => {
    if (!srcDb || !tgtDb) {
      toast('请选择源库与目标库', 'error');
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const r = await api.schemaCompare({
        sourceSession: srcConn,
        sourceDb: srcDb,
        targetSession: tgtConn,
        targetDb: tgtDb,
        options: { drop_extra_tables: dropExtra, with_foreign_keys: withFk },
      });
      setResult(r);
      toast(
        `比较完成：新建 ${r.summary.create} / 修改 ${r.summary.alter} / 删除 ${r.summary.drop}`,
        'success',
      );
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!result || !result.statements.length) return;
    const ok = await confirmDialog({
      title: '执行迁移脚本',
      message:
        `即将在目标库 ${tgtDb} 执行 ${result.statements.length} 条语句。\n\n` +
        `涉及：新建 ${result.summary.create} 张表、修改 ${result.summary.alter} 张表` +
        (result.summary.drop ? `、删除 ${result.summary.drop} 张表` : '') +
        `。\n\n⚠ 建议先备份目标库。此操作不可撤销。`,
      danger: true,
      okText: '执行',
    });
    if (!ok) return;

    setBusy(true);
    try {
      const n = await api.schemaApply(tgtConn, result.statements);
      toast(`已执行 ${n} 条语句`, 'success');
      setResult(null);
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    for (const sid of openedRef.current) {
      if (sid !== session?.session_id) void api.sessionClose(sid).catch(() => {});
    }
    onClose();
  };

  const toggle = (name: string) => {
    const next = new Set(expanded);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setExpanded(next);
  };

  const changed = result?.tables.filter((t) => t.action !== 'same') ?? [];

  const dialogRef = useDialogKeys(onClose, busy);

  return (
    <div className="dialog-overlay" onClick={busy ? undefined : close}>
      <div className="dialog sync-modal" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
        <h3>
          <Icon name="er" size={13} /> 结构同步
        </h3>

        <div className="transfer-cols">
          <div className="transfer-side">
            <div className="transfer-title">源（结构基准）</div>
            <label>
              连接
              <select value={srcConn} onChange={(e) => setSrcConn(e.target.value)}>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              数据库
              <select value={srcDb} onChange={(e) => setSrcDb(e.target.value)}>
                <option value="">选择…</option>
                {srcDbs.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="transfer-side">
            <div className="transfer-title">目标（将被修改）</div>
            <label>
              连接
              <select value={tgtConn} onChange={(e) => setTgtConn(e.target.value)}>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              数据库
              <select value={tgtDb} onChange={(e) => setTgtDb(e.target.value)}>
                <option value="">选择…</option>
                {tgtDbs.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={withFk}
                onChange={(e) => setWithFk(e.target.checked)}
              />
              同步外键
            </label>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={dropExtra}
                onChange={(e) => setDropExtra(e.target.checked)}
              />
              删除目标库多余的表
            </label>
          </div>
        </div>

        {result?.warnings.map((w, i) => (
          <div key={i} className="sync-warning">
            ⚠ {w}
          </div>
        ))}

        {result && (
          <>
            <div className="sync-summary">
              <span className="chip create">新建 {result.summary.create}</span>
              <span className="chip alter">修改 {result.summary.alter}</span>
              <span className="chip drop">删除 {result.summary.drop}</span>
              <span className="chip same">一致 {result.summary.same}</span>
              <span className="muted">列变更 {result.summary.column_changes}</span>
            </div>

            <div className="sync-tables">
              {changed.length === 0 && (
                <div className="hint">两个库结构完全一致，无需迁移。</div>
              )}
              {changed.map((t) => (
                <TableRow
                  key={t.name}
                  t={t}
                  open={expanded.has(t.name)}
                  onToggle={() => toggle(t.name)}
                />
              ))}
            </div>

            {result.statements.length > 0 && (
              <div className="sync-script">
                <div className="transfer-title">
                  迁移脚本（{result.statements.length} 条，执行前请确认）
                </div>
                <pre>{result.statements.join('\n\n')}</pre>
              </div>
            )}
          </>
        )}

        <div className="dialog-footer">
          <button onClick={runCompare} disabled={busy || !srcDb || !tgtDb} className="primary">
            <Icon name="refresh" /> 比较
          </button>
          <button
            onClick={apply}
            disabled={busy || !result || !result.statements.length}
            className="danger"
          >
            <Icon name="play" /> 执行脚本
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={close} disabled={busy}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function TableRow({
  t,
  open,
  onToggle,
}: {
  t: TableDiff;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={`sync-table ${t.action}`}>
      <div className="sync-table-head" onClick={onToggle}>
        <span className="caret">{open ? '▾' : '▸'}</span>
        <span className={`chip ${t.action}`}>{ACTION_LABEL[t.action]}</span>
        <span className="sync-table-name">{t.name}</span>
        <span className="muted">
          {t.column_diffs.length ? `${t.column_diffs.length} 列` : ''}
          {t.index_added.length ? ` · +${t.index_added.length} 索引` : ''}
          {t.index_dropped.length ? ` · -${t.index_dropped.length} 索引` : ''}
          {t.fk_added.length ? ` · +${t.fk_added.length} 外键` : ''}
        </span>
      </div>
      {open && (
        <div className="sync-table-body">
          {t.column_diffs.map((c, i) => (
            <div key={i} className="sync-col">
              <span className={`chip ${c.action === 'add' ? 'create' : c.action === 'drop' ? 'drop' : 'alter'}`}>
                {c.action === 'add' ? '+' : c.action === 'drop' ? '−' : '~'}
              </span>
              <span className="sync-col-name">{c.name}</span>
              <span className="muted">{c.detail}</span>
            </div>
          ))}
          {t.index_added.map((n) => (
            <div key={`ia-${n}`} className="sync-col">
              <span className="chip create">+</span>
              <span className="sync-col-name">索引 {n}</span>
            </div>
          ))}
          {t.index_dropped.map((n) => (
            <div key={`id-${n}`} className="sync-col">
              <span className="chip drop">−</span>
              <span className="sync-col-name">索引 {n}</span>
            </div>
          ))}
          {t.fk_added.map((n) => (
            <div key={`fa-${n}`} className="sync-col">
              <span className="chip create">+</span>
              <span className="sync-col-name">外键 {n}</span>
            </div>
          ))}
          {t.fk_dropped.map((n) => (
            <div key={`fd-${n}`} className="sync-col">
              <span className="chip drop">−</span>
              <span className="sync-col-name">外键 {n}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
