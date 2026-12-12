import { useEffect, useMemo, useRef, useState } from 'react';
import {
  debugPgStart,
  debugPgStep,
  debugPgStop,
  debugRoutines,
  debugRun,
  debugScript,
  driverCapabilities,
} from '../lib/api';
import type { DebugResult, DriverCapabilities, PgDebugResult, Routine } from '../lib/types';
import { toast } from '../lib/ui';
import { copyText } from '../lib/clipboard';
import { useDialogKeys } from '../lib/useDialogKeys';
import { useApp } from '../store/app';
import { Icon } from './Icon';

interface Props {
  db: string;
  onClose: () => void;
}

export function DebuggerDialog({ db, onClose }: Props) {
  const ref = useDialogKeys(onClose);
  const session = useApp((s) => s.session);

  const [routines, setRoutines] = useState<Routine[]>([]);
  const [sel, setSel] = useState<Routine | null>(null);
  const [args, setArgs] = useState<string[]>([]);
  const [rollback, setRollback] = useState(true);
  const [stepBody, setStepBody] = useState(false);
  const [res, setRes] = useState<DebugResult | null>(null);
  const [pgRes, setPgRes] = useState<PgDebugResult | null>(null);
  const [caps, setCaps] = useState<DriverCapabilities | null>(null);
  const pgRef = useRef<PgDebugResult | null>(null);
  const aliveRef = useRef(true);
  const [busy, setBusy] = useState(false);
  const [pgBusy, setPgBusy] = useState(false);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    pgRef.current = pgRes;
  }, [pgRes]);

  // 对话框关闭时别把目标函数留在断点上
  useEffect(() => {
    // 必须在 mount 时重置为 true。
    // StrictMode 会 mount → unmount → mount，只写 cleanup 的话
    // aliveRef.current 会永远停在 false，doPgStart 里的
    // `if (!aliveRef.current) return` 每次都直接返回，
    // 服务端调试点了没任何反应。
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      stopPgIfActive();
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    (async () => {
      try {
        const rs = await debugRoutines(session.session_id, db);
        if (alive) setRoutines(rs);
      } catch (e) {
        if (alive) setErr(String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [session, db]);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    driverCapabilities(session.kind)
      .then((c) => {
        if (alive) setCaps(c);
      })
      .catch(() => {
        // 能力查询失败不影响调试器本身，退回按 kind 判断
      });
    return () => {
      alive = false;
    };
  }, [session]);

  const shown = useMemo(() => {
    // 过滤掉 pldbgapi 自己的内部函数（pldbg_attach_to_port / pldbg_set_breakpoint …）。
    // 它们会出现在例程列表里，但用户不可能去调试它们，
    // 不滤掉的话 22 个例程里有 21 个是干扰项。
    const visible = routines.filter((r) => !/(^|\.)pldbg_/i.test(r.name));
    const kw = filter.trim().toLowerCase();
    if (!kw) return visible;
    return visible.filter(
      (r) => r.name.toLowerCase().includes(kw) || (r.comment ?? '').toLowerCase().includes(kw),
    );
  }, [routines, filter]);

  function stopPgIfActive() {
    const r = pgRef.current;
    if (r?.debug_id && !r.finished) void debugPgStop(r.debug_id);
  }

  function pick(r: Routine) {
    stopPgIfActive();
    setSel(r);
    setArgs((r.params ?? []).map(() => ''));
    setRes(null);
    setPgRes(null);
    setErr('');
  }

  async function doRun() {
    if (!session || !sel) return;
    setBusy(true);
    setErr('');
    try {
      const r = await debugRun(session.session_id, db, sel, {
        args,
        execute: true,
        rollback,
        stepBody,
      });
      setRes(r);
      if (r.error) setErr(r.error);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doPgStart() {
    if (!session || !sel) return;
    stopPgIfActive();
    setPgBusy(true);
    setErr('');
    setPgRes(null);
    try {
      const r = await debugPgStart(session.session_id, db, sel, args);
      if (!aliveRef.current) {
        if (r.debug_id && !r.finished) void debugPgStop(r.debug_id);
        return;
      }
      setPgRes(r);
      if (r.error) setErr(r.error);
    } catch (e) {
      setErr(String(e));
    } finally {
      setPgBusy(false);
    }
  }

  async function doPgStep(action: 'into' | 'over' | 'continue') {
    if (!pgRes?.debug_id || pgRes.finished) return;
    setPgBusy(true);
    setErr('');
    try {
      const r = await debugPgStep(pgRes.debug_id, action);
      if (!aliveRef.current) {
        if (r.debug_id && !r.finished) void debugPgStop(r.debug_id);
        return;
      }
      setPgRes(r);
      if (r.error) setErr(r.error);
    } catch (e) {
      setErr(String(e));
    } finally {
      setPgBusy(false);
    }
  }

  async function doPgStop() {
    if (!pgRes?.debug_id) return;
    setPgBusy(true);
    try {
      await debugPgStop(pgRes.debug_id);
      if (!aliveRef.current) return;
      setPgRes({ ...pgRes, finished: true, aborted: true });
    } catch (e) {
      setErr(String(e));
    } finally {
      setPgBusy(false);
    }
  }

  async function doScript() {
    if (!sel || !session) return;
    try {
      const s = await debugScript(session.session_id, db, sel, args);
      // 必须走项目统一的 copyText：Tauri webview 里 navigator.clipboard
      // 经常不可用（没有用户手势/权限），会静默失败，用户以为复制成功了。
      const ok = await copyText(s);
      toast(ok ? '调试脚本已复制到剪贴板' : '复制失败', ok ? 'success' : 'error');
    } catch (e) {
      setErr(String(e));
    }
  }

  const serverDebug = caps
    ? caps.debug === 'serverbreakpoint'
    : session?.kind === 'postgres' || session?.kind === 'gauss';

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog full" ref={ref} role="dialog" aria-label="调试器">
        <div className="dialog-header">
          <span>
            <Icon name="play" /> 调试器 · {db}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" />
          </button>
        </div>

        <div className="dialog-body dbg-bd">
          <div className="dbg-side">
            <div className="dbg-side-hd">例程（{shown.length}）</div>
            <input
              className="dbg-filter"
              placeholder="搜索…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="dbg-side-list">
              {loading && <div className="dim dbg-empty">加载中…</div>}
              {!loading && routines.length === 0 && (
                <div className="dim dbg-empty">
                  没有可调试的例程。SQLite 不支持存储过程。
                </div>
              )}
              {shown.map((r) => (
                <div
                  key={`${r.schema ?? ''}-${r.kind}-${r.name}`}
                  className={`dbg-item ${
                    sel?.name === r.name &&
                    sel?.kind === r.kind &&
                    (sel?.schema ?? '') === (r.schema ?? '')
                      ? 'active'
                      : ''
                  }`}
                  onClick={() => pick(r)}
                  title={r.comment || r.name}
                >
                  <Icon name={r.kind === 'function' ? 'function' : 'procedure'} size={12} />
                  <span className="dbg-item-name">
                    {r.schema ? `${r.schema}.` : ''}
                    {r.name}
                  </span>
                  <span className="dbg-item-kind">
                    {r.kind === 'function' ? 'FN' : 'PROC'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="dbg-main">
            {!sel && <div className="dim dbg-empty-main">选择左侧例程开始调试</div>}

            {sel && (
              <>
                <div className="dbg-head">
                  <div className="dbg-title">
                    {sel.schema ? `${sel.schema}.` : ''}
                    {sel.name}
                    <em>
                      {sel.kind === 'function' ? '函数' : '存储过程'}
                      {sel.returns ? ` → ${sel.returns}` : ''}
                    </em>
                    {caps?.debug === 'simulated' && (
                      <span className="dbg-sim" title="参数化调用 + 单连接事务回滚，不是服务端断点">
                        模拟调试
                      </span>
                    )}
                    {caps?.debug === 'none' && (
                      <span className="dbg-notx" title="该数据源没有可用的调试协议">
                        不支持调试
                      </span>
                    )}
                  </div>
                  <label className="dbg-rollback" title="调试全程在事务里，结束一律回滚，不污染数据">
                    <input
                      type="checkbox"
                      checked={rollback}
                      onChange={(e) => setRollback(e.target.checked)}
                    />
                    结束后回滚（推荐）
                  </label>
                  <label
                    className="dbg-rollback"
                    title="不发 CALL，只把过程体拆成单条语句逐条执行。参数不会被绑定，仅供观察语句。"
                  >
                    <input
                      type="checkbox"
                      checked={stepBody}
                      onChange={(e) => setStepBody(e.target.checked)}
                    />
                    模拟执行过程体
                  </label>
                </div>

                {(sel.params ?? []).length > 0 && (
                  <div className="dbg-params">
                    <div className="dbg-params-hd">参数</div>
                    {(sel.params ?? []).map((p, i) => (
                      <label key={p.name || i} className="dbg-param">
                        <span className="dbg-param-name">
                          {p.name}
                          <em>{p.type_name}</em>
                        </span>
                        <input
                          value={args[i] ?? ''}
                          placeholder={p.type_name}
                          onChange={(e) =>
                            setArgs((prev) => {
                              const next = [...prev];
                              next[i] = e.target.value;
                              return next;
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                )}

                <div className="dbg-actions">
                  <button
                    className="btn primary"
                    onClick={doRun}
                    disabled={busy || !session || caps?.debug === 'none'}
                  >
                    <Icon name="play" /> {busy ? '执行中…' : '执行'}
                  </button>
                  {serverDebug && (
                    <button
                      className="btn"
                      onClick={doPgStart}
                      disabled={pgBusy || !session}
                      title="使用 PostgreSQL pldbgapi 运行到第一个断点（需要安装 pldebugger）"
                    >
                      <Icon name="server" /> {pgBusy ? '调试中…' : '服务端调试'}
                    </button>
                  )}
                  <button className="btn" onClick={doScript} disabled={!sel}>
                    <Icon name="copy" /> 复制调试脚本
                  </button>
                </div>

                {err && <div className="dialog-msg">{err}</div>}

                {sel.body && (
                  <div className="dbg-body">
                    <div className="dbg-body-hd">定义体</div>
                    <pre className="dbg-pre">{sel.body}</pre>
                  </div>
                )}

                {pgRes && (
                  <div className="dbg-steps">
                    <div className="dbg-steps-hd">
                      PostgreSQL 服务端调试
                      {pgRes.available ? (
                        <span className="dbg-rb">已连接 pldbgapi</span>
                      ) : (
                        <span className="dbg-notx">不可用</span>
                      )}
                      {pgRes.aborted && <span className="dbg-rb">已中止目标</span>}
                    </div>
                    {pgRes.error && <div className="dbg-step-err">{pgRes.error}</div>}
                    {pgRes.available && (
                      <div className="dim dbg-pg-note">
                        目标函数在独立连接的事务中执行，停止 / 结束会回滚；函数内部显式 COMMIT 的写入无法撤销。
                      </div>
                    )}
                    {pgRes.available && !pgRes.finished && (
                      <div className="dbg-actions">
                        <button
                          className="btn"
                          onClick={() => doPgStep('into')}
                          disabled={pgBusy}
                        >
                          <Icon name="step-into" /> 单步进入
                        </button>
                        <button
                          className="btn"
                          onClick={() => doPgStep('over')}
                          disabled={pgBusy}
                        >
                          <Icon name="step-over" /> 单步跳过
                        </button>
                        <button
                          className="btn"
                          onClick={() => doPgStep('continue')}
                          disabled={pgBusy}
                        >
                          <Icon name="play" /> 继续
                        </button>
                        <button className="btn" onClick={doPgStop} disabled={pgBusy}>
                          <Icon name="stop" /> 停止
                        </button>
                      </div>
                    )}
                    {pgRes.finished && (
                      <div className="dbg-rb">
                        调试已结束{pgRes.aborted ? '（已中止目标）' : ''}
                        {pgRes.result != null && (
                          <span className="dbg-return">
                            {' '}
                            · 返回值 <code>{pgRes.result}</code>
                          </span>
                        )}
                      </div>
                    )}
                    {pgRes.frames.length > 0 && (
                      <div className="dbg-body">
                        <div className="dbg-body-hd">调用栈</div>
                        <table className="dbg-pg-table">
                          <thead>
                            <tr>
                              <th>层级</th>
                              <th>函数</th>
                              <th>行号</th>
                              <th>参数</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pgRes.frames.map((f) => (
                              <tr key={`${f.level}-${f.func}-${f.line}`}>
                                <td>{f.level}</td>
                                <td className="mono">{f.target || f.func}</td>
                                <td>{f.line}</td>
                                <td className="mono">{f.args}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {pgRes.variables.length > 0 && (
                      <div className="dbg-body">
                        <div className="dbg-body-hd">变量</div>
                        <table className="dbg-pg-table">
                          <thead>
                            <tr>
                              <th>名称</th>
                              <th>类型</th>
                              <th>值</th>
                              <th>常量</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pgRes.variables.map((v) => (
                              <tr key={`${v.class}-${v.name}`}>
                                <td className="mono">{v.name}</td>
                                <td className="mono">{v.type_name}</td>
                                <td className="mono">{v.value}</td>
                                <td>{v.is_const ? '是' : ''}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {pgRes.source && (
                      <div className="dbg-body">
                        <div className="dbg-body-hd">源码</div>
                        <pre className="dbg-pre">{pgRes.source}</pre>
                      </div>
                    )}
                  </div>
                )}

                {res && (
                  <div className="dbg-steps">
                    <div className="dbg-steps-hd">
                      执行记录（{res.steps.length} 步）
                      {res.simulated && (
                        <span className="dbg-sim" title="没有发 CALL，参数未绑定">
                          模拟执行
                        </span>
                      )}
                      {res.rolled_back && <span className="dbg-rb">已回滚</span>}
                      {res.in_transaction === false && (
                        <span className="dbg-notx" title="事务没开成，语句已直接生效">
                          未受事务保护
                        </span>
                      )}
                    </div>
                    <div className="dbg-step-call mono">{res.call_sql}</div>
                    {res.steps.map((s, i) => (
                      <div className={`dbg-step ${s.ok ? 'ok' : 'bad'}`} key={i}>
                        <div className="dbg-step-hd">
                          <span className="dbg-step-idx">#{s.index}</span>
                          <Icon name={s.ok ? 'check' : 'warning'} size={11} />
                          <span className="dbg-step-sql mono" title={s.sql}>
                            {s.sql}
                          </span>
                          <div className="grow" />
                          <span className="dim">{s.elapsed_ms}ms</span>
                          {s.ok && s.affected != null && s.affected > 0 && (
                            <span className="dim">{s.affected} 行</span>
                          )}
                        </div>
                        {s.error && <div className="dbg-step-err">{s.error}</div>}
                        {(s.rows?.length ?? 0) > 0 && (
                          <div className="dbg-step-rows">
                            <table>
                              <thead>
                                <tr>
                                  {(s.columns ?? []).map((c) => (
                                    <th key={c}>{c}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {(s.rows ?? []).slice(0, 20).map((row, ri) => (
                                  <tr key={ri}>
                                    {row.map((cell, ci) => (
                                      <td key={ci}>
                                        {cell.t === 'Null'
                                          ? 'NULL'
                                          : String((cell as { v?: unknown }).v ?? '')}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="dialog-footer">
          <span className="dim">
            逐条执行过程体语句，观察中间结果；默认全程回滚，不改真实数据
          </span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
