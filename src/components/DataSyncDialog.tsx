import { useEffect, useMemo, useRef, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Channel } from '@tauri-apps/api/core';

import { api, dataSyncApply, dataSyncKeyCandidates, dataSyncPlan } from '../lib/api';
import type { DataSyncPlanResult } from '../lib/types';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { Icon } from './Icon';

export function DataSyncDialog() {
  const open = useApp((s) => s.dataSyncOpen);
  const setOpen = useApp((s) => s.setDataSyncOpen);
  const session = useApp((s) => s.session);
  const connections = useApp((s) => s.connections);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);

  const [srcDb, setSrcDb] = useState('');
  const [srcTable, setSrcTable] = useState('');
  const [tgtConn, setTgtConn] = useState('');
  const [tgtDb, setTgtDb] = useState('');
  const [tgtTable, setTgtTable] = useState('');

  const [srcDbs, setSrcDbs] = useState<string[]>([]);
  const [srcTables, setSrcTables] = useState<string[]>([]);
  const [tgtDbs, setTgtDbs] = useState<string[]>([]);
  const [tgtTables, setTgtTables] = useState<string[]>([]);

  const [keys, setKeys] = useState<string[]>([]);
  const [keyCols, setKeyCols] = useState<string[]>([]);

  const [doInsert, setDoInsert] = useState(true);
  const [doUpdate, setDoUpdate] = useState(true);
  const [doDelete, setDoDelete] = useState(false);

  const [plan, setPlan] = useState<DataSyncPlanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const sameConn = !tgtConn || tgtConn === session?.session_id;
  const revision = useRef(0);
  // 配置改变后，已完成和仍在比对中的计划都不能再使用。
  useEffect(() => {
    revision.current++;
    setPlan(null);
  }, [open, session?.session_id, srcDb, srcTable, tgtConn, tgtDb, tgtTable, keyCols,
    doInsert, doUpdate, doDelete]);

  // 打开时用当前标签做默认值
  useEffect(() => {
    if (!open || !session) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    setSrcDb(tab?.db ?? session.database ?? '');
    setSrcTable(tab?.table ?? '');
    setTgtConn(session.session_id);
    setTgtDb(tab?.db ?? session.database ?? '');
    setTgtTable('');
    setPlan(null);
    setLogs([]);
    setKeyCols([]);
    setDoInsert(true);
    setDoUpdate(true);
    setDoDelete(false);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // 源库列表
  useEffect(() => {
    if (!open || !session) return;
    void api
      .metaDatabases(session.session_id)
      .then(setSrcDbs)
      .catch(() => setSrcDbs([]));
  }, [open, session]);

  // 目标连接变化 → 目标库列表
  useEffect(() => {
    if (!open || !session) return;
    if (sameConn) {
      setTgtDbs(srcDbs);
      return;
    }
    void api
      .metaDatabases(tgtConn)
      .then(setTgtDbs)
      .catch(() => setTgtDbs([]));
  }, [open, session, tgtConn, sameConn, srcDbs]);

  // 表列表
  useEffect(() => {
    if (!open || !session || !srcDb) return;
    void api
      .metaTables(session.session_id, srcDb)
      .then((ts) => setSrcTables(ts.filter((t) => t.kind === 'table').map((t) => t.name)))
      .catch(() => setSrcTables([]));
  }, [open, session, srcDb]);

  useEffect(() => {
    if (!open || !session || !tgtDb) return;
    const sid = sameConn ? session.session_id : tgtConn;
    void api
      .metaTables(sid, tgtDb)
      .then((ts) => setTgtTables(ts.filter((t) => t.kind === 'table').map((t) => t.name)))
      .catch(() => setTgtTables([]));
  }, [open, session, tgtDb, tgtConn, sameConn]);

  // 主键推荐
  useEffect(() => {
    if (!open || !session || !srcDb || !srcTable) return;
    void dataSyncKeyCandidates(session.session_id, srcDb, srcTable)
      .then((k) => {
        setKeys(k);
        setKeyCols(k);
      })
      .catch(() => {
        setKeys([]);
        setKeyCols([]);
      });
  }, [open, session, srcDb, srcTable]);



  const ready = useMemo(
    () => !!(srcDb && srcTable && tgtDb && tgtTable && keyCols.length),
    [srcDb, srcTable, tgtDb, tgtTable, keyCols],
  );

  const dialogRef = useDialogKeys(() => setOpen(false), busy);
  if (!open || !session) return null;

  const doPlan = async () => {
    const started = revision.current;
    if (!ready) return toast('请先选好源表、目标表和主键');
    setBusy(true);
    setPlan(null);
    setLogs([]);
    try {
      const r = await dataSyncPlan({
        srcSessionId: session.session_id,
        srcDatabase: srcDb,
        srcTable,
        tgtSessionId: sameConn ? session.session_id : tgtConn,
        tgtDatabase: tgtDb,
        tgtTable,
        options: {
          keyColumns: keyCols,
          doInsert,
          doUpdate,
          doDelete,
          batchSize: 200,
        },
      });
      if (started !== revision.current) return;
      setPlan(r);
      toast(
        `比对完成：新增 ${r.plan.inserts} / 更新 ${r.plan.updates} / 删除 ${r.plan.deletes}`,
      );
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doApply = async () => {
    if (!plan || busy || !ready) return;
    setPlan(null);
    setBusy(true);
    setLogs([]);
    try {
      const ch = new Channel<{ inserted: number; updated: number; deleted: number }>();
      ch.onmessage = () => {};
      const r = await dataSyncApply(
        {
          planId: plan.plan_id,
          tgtSessionId: sameConn ? session.session_id : tgtConn,
          tgtDatabase: tgtDb,
          tgtTable,
          options: {
            keyColumns: keyCols,
            doInsert,
            doUpdate,
            doDelete,
            batchSize: 200,
          },
        },
        ch,
      );
      setLogs([
        `✓ 插入 ${r.inserted} 行`,
        `✓ 更新 ${r.updated} 行`,
        `✓ 删除 ${r.deleted} 行`,
      ]);
      toast('同步完成');
    } catch (e) {
      setLogs((l) => [...l, `✗ ${String(e)}`]);
    } finally {
      setBusy(false);
    }
  };


  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && setOpen(false)}>
      <div className="dialog dsync-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>数据同步</span>
          <button className="icon-btn" onClick={() => !busy && setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-body dsync-body">
          <div className="dsync-grid">
            <div className="dsync-side">
              <div className="dsync-title">源（以此为准）</div>
              <div className="form-row">
                <label>数据库</label>
                <select value={srcDb} onChange={(e) => setSrcDb(e.target.value)}>
                  <option value="">— 选择 —</option>
                  {srcDbs.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label>表</label>
                <select value={srcTable} onChange={(e) => setSrcTable(e.target.value)}>
                  <option value="">— 选择 —</option>
                  {srcTables.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="dsync-arrow">→</div>

            <div className="dsync-side">
              <div className="dsync-title">目标（被更新）</div>
              <div className="form-row">
                <label>连接</label>
                <select value={tgtConn} onChange={(e) => setTgtConn(e.target.value)}>
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label>数据库</label>
                <select value={tgtDb} onChange={(e) => setTgtDb(e.target.value)}>
                  <option value="">— 选择 —</option>
                  {tgtDbs.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label>表</label>
                <select value={tgtTable} onChange={(e) => setTgtTable(e.target.value)}>
                  <option value="">— 选择 —</option>
                  {tgtTables.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="form-row">
            <label>主键</label>
            <div className="check-row">
              {keys.length === 0 && <span className="muted">（未检测到主键，请手动指定）</span>}
              {keys.map((k) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={keyCols.includes(k)}
                    onChange={(e) =>
                      setKeyCols((prev) =>
                        e.target.checked ? [...prev, k] : prev.filter((x) => x !== k),
                      )
                    }
                  />
                  {k}
                </label>
              ))}
            </div>
          </div>

          <div className="form-row">
            <label>动作</label>
            <div className="check-row">
              <label>
                <input
                  type="checkbox"
                  checked={doInsert}
                  onChange={(e) => setDoInsert(e.target.checked)}
                />
                插入新行
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={doUpdate}
                  onChange={(e) => setDoUpdate(e.target.checked)}
                />
                更新差异行
              </label>
              <label className={doDelete ? 'danger-label' : ''}>
                <input
                  type="checkbox"
                  checked={doDelete}
                  onChange={(e) => setDoDelete(e.target.checked)}
                />
                删除目标端独有行
              </label>
            </div>
          </div>

          {plan && (
            <>
              <div className="dsync-summary">
                <span className="stat ins">+{plan.plan.inserts} 新增</span>
                <span className="stat upd">~{plan.plan.updates} 更新</span>
                <span className="stat del">−{plan.plan.deletes} 删除</span>
                <span className="stat">={plan.plan.unchanged} 未变</span>
                <span className="muted">
                  源 {plan.plan.source_rows} 行 / 目标 {plan.plan.target_rows} 行
                </span>
              </div>

              {plan.plan.warnings.map((w, i) => (
                <div key={i} className="dsync-warn">
                  ⚠ {w}
                </div>
              ))}

              <div className="dsync-samples">
                {plan.plan.update_samples.length > 0 && (
                  <>
                    <div className="sub-h">更新样例</div>
                    {plan.plan.update_samples.slice(0, 8).map((s, i) => (
                      <div key={i} className="sample-line">
                        <span className="sample-key">{s.key}</span>
                        <span className="sample-detail">{s.detail}</span>
                      </div>
                    ))}
                  </>
                )}
                {plan.plan.insert_samples.length > 0 && (
                  <>
                    <div className="sub-h">新增样例</div>
                    {plan.plan.insert_samples.slice(0, 5).map((s, i) => (
                      <div key={i} className="sample-line">
                        <span className="sample-key">{s.key}</span>
                      </div>
                    ))}
                  </>
                )}
                {plan.plan.delete_samples.length > 0 && (
                  <>
                    <div className="sub-h">删除样例（目标端独有）</div>
                    {plan.plan.delete_samples.slice(0, 5).map((s, i) => (
                      <div key={i} className="sample-line">
                        <span className="sample-key">{s.key}</span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </>
          )}

          {logs.length > 0 && (
            <div className="backup-log">
              {logs.map((l, i) => (
                <div key={i} className={l.startsWith('✗') ? 'err' : 'ok'}>
                  {l}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dialog-footer">
          <span className="hint">按主键比对，只同步两边都有的列</span>
          <span className="spacer" />
          <button onClick={() => setOpen(false)} disabled={busy}>
            关闭
          </button>
          <button onClick={doPlan} disabled={busy || !ready}>
            {busy ? '处理中…' : '比对'}
          </button>
          <button className="primary" onClick={doApply} disabled={busy || !plan}>
            执行同步
          </button>
        </div>
      </div>
    </div>
  );
}
