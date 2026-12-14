import { useEffect, useMemo, useRef, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { Icon } from './Icon';
import type {
  CellValue,
  ColumnMap,
  ColumnMeta,
  SessionInfo,
  TableInfo,
  TransferMode,
} from '../lib/types';

/**
 * 打开（或复用）某个连接的会话。
 *
 * 只有「store 里没有这个会话」时才真正 open，并告诉调用方是不是新建的：
 * 对话框关闭时只能关掉自己新建的会话，否则会把用户主界面正在用的连接关掉。
 */
/**
 * 按方言给标识符加引用符。
 *
 * 之前直接拼 `${srcDb}.${srcTable}`，库名带连字符时（如 `damao-test`）
 * 会被 MySQL 解析成 `damao` 减 `test`，报 1064 语法错误。
 */
function quoteIdent(kind: string | undefined, name: string): string {
  switch (kind) {
    case 'sqlserver':
      return `[${name.replace(/]/g, ']]')}]`;
    case 'postgres':
    case 'gauss':
    case 'oracle':
    case 'dm':
    case 'snowflake':
      return `"${name.replace(/"/g, '""')}"`;
    default:
      // mysql / mariadb / sqlite
      return `\`${name.replace(/`/g, '``')}\``;
  }
}

async function ensureSession(
  connId: string,
  sessions: Record<string, SessionInfo>,
): Promise<{ sid: string; opened: boolean }> {
  if (sessions[connId]) return { sid: connId, opened: false };
  await api.sessionOpen(connId);
  return { sid: connId, opened: true };
}

export function TransferDialog({
  initialSource,
  onClose,
}: {
  initialSource?: { db: string; table: string };
  onClose: () => void;
}) {
  const connections = useApp((s) => s.connections);
  const session = useApp((s) => s.session);
  const sessions = useApp((s) => s.sessions);

  const [srcConn, setSrcConn] = useState(session?.session_id ?? connections[0]?.id ?? '');
  const [srcDbs, setSrcDbs] = useState<string[]>([]);
  const [srcDb, setSrcDb] = useState(initialSource?.db ?? '');
  const [srcTables, setSrcTables] = useState<TableInfo[]>([]);
  const [srcTable, setSrcTable] = useState(initialSource?.table ?? '');
  const [customSql, setCustomSql] = useState('');

  const [tgtConn, setTgtConn] = useState(session?.session_id ?? connections[0]?.id ?? '');
  const [tgtDbs, setTgtDbs] = useState<string[]>([]);
  const [tgtDb, setTgtDb] = useState('');
  const [tgtTables, setTgtTables] = useState<TableInfo[]>([]);
  const [tgtTable, setTgtTable] = useState('');

  const [sourceColumns, setSourceColumns] = useState<ColumnMeta[]>([]);
  const [targetColumns, setTargetColumns] = useState<string[]>([]);
  const [mapping, setMapping] = useState<ColumnMap[]>([]);
  const [sample, setSample] = useState<CellValue[][]>([]);

  const [mode, setMode] = useState<TransferMode>('append');
  const [batchSize, setBatchSize] = useState(500);

  const [running, setRunning] = useState(false);
  const activeTransfer = useRef<string | null>(null);
  const [rows, setRows] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const openedRef = useRef<Set<string>>(new Set());

  const sourceSql = useMemo(() => {
    if (customSql.trim()) return customSql.trim();
    if (!srcDb || !srcTable) return '';
    const kind = sessions[srcConn]?.kind;
    return `SELECT * FROM ${quoteIdent(kind, srcDb)}.${quoteIdent(kind, srcTable)}`;
  }, [customSql, srcDb, srcTable, srcConn, sessions]);

  const log = (m: string) => setLogs((l) => [...l.slice(-200), m]);

  // 源连接 -> 库列表
  useEffect(() => {
    if (!srcConn) return;
    void (async () => {
      try {
        const { sid, opened } = await ensureSession(srcConn, sessions);
        if (opened) openedRef.current.add(sid);
        setSrcDbs(await api.metaDatabases(sid));
      } catch (e) {
        log(`加载源库失败：${String(e)}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcConn]);

  // 源库 -> 表列表
  useEffect(() => {
    if (!srcConn || !srcDb) return;
    void api
      .metaTables(srcConn, srcDb)
      .then(setSrcTables)
      .catch((e) => log(`加载源表失败：${String(e)}`));
  }, [srcConn, srcDb]);

  // 目标连接 -> 库列表
  useEffect(() => {
    if (!tgtConn) return;
    void (async () => {
      try {
        const { sid, opened } = await ensureSession(tgtConn, sessions);
        if (opened) openedRef.current.add(sid);
        setTgtDbs(await api.metaDatabases(sid));
      } catch (e) {
        log(`加载目标库失败：${String(e)}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tgtConn]);

  // 目标库 -> 表列表
  useEffect(() => {
    if (!tgtConn || !tgtDb) return;
    void api
      .metaTables(tgtConn, tgtDb)
      .then(setTgtTables)
      .catch((e) => log(`加载目标表失败：${String(e)}`));
  }, [tgtConn, tgtDb]);

  // 目标表 -> 列
  useEffect(() => {
    if (!tgtConn || !tgtDb || !tgtTable) return;
    void api
      .metaColumns(tgtConn, tgtDb, tgtTable)
      .then((cols) => {
        const names = cols.map((c) => c.name);
        setTargetColumns(names);
        setMapping((prev) =>
          sourceColumns.map((sc) => {
            const old = prev.find((p) => p.source === sc.name);
            const auto = names.find((n) => n.toLowerCase() === sc.name.toLowerCase()) ?? '';
            return { source: sc.name, target: old?.target ?? auto };
          }),
        );
      })
      .catch((e) => log(`加载目标列失败：${String(e)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tgtConn, tgtDb, tgtTable]);

  const loadSource = async () => {
    if (!sourceSql) {
      toast('请先选择源表或填写自定义 SQL', 'error');
      return;
    }
    try {
      const p = await api.transferPreview(srcConn, sourceSql, 20);
      setSourceColumns(p.source_columns);
      setSample(p.sample);
      setMapping(
        p.source_columns.map((sc) => ({
          source: sc.name,
          target:
            targetColumns.find((n) => n.toLowerCase() === sc.name.toLowerCase()) ?? '',
        })),
      );
      log(`源查询预览：${p.source_columns.length} 列，样例 ${p.sample.length} 行`);
    } catch (e) {
      log(`预览失败：${String(e)}`);
      toast(String(e), 'error');
    }
  };

  const start = async () => {
    if (activeTransfer.current) return;
    if (!sourceSql || !tgtDb || !tgtTable) {
      toast('请完整选择源与目标', 'error');
      return;
    }
    const cols = mapping.filter((m) => m.target);
    if (!cols.length) {
      toast('请至少映射一列', 'error');
      return;
    }
    const transferId = crypto.randomUUID();
    activeTransfer.current = transferId;
    setRunning(true);
    setRows(0);
    setElapsed(0);
    setLogs([]);
    log(`开始传输：${sourceSql} → ${tgtDb}.${tgtTable}（${cols.length} 列，模式 ${mode}）`);

    try {
      const n = await api.transferStart({
        transferId,
        spec: {
          source_session: srcConn,
          source_sql: sourceSql,
          target_session: tgtConn,
          target_db: tgtDb,
          target_table: tgtTable,
          columns: cols,
          mode,
          batch_size: batchSize,
          page_size: 1000,
        },
        onEvent: (e) => {
          if (e.event === 'progress') {
            setRows(e.rows);
            setElapsed(e.elapsed_ms);
          } else if (e.event === 'log') {
            log(e.message);
          } else if (e.event === 'done') {
            setRows(e.rows);
            setElapsed(e.elapsed_ms);
            log(`✅ 完成：${e.rows} 行，耗时 ${e.elapsed_ms} ms`);
          } else if (e.event === 'error') {
            log(`❌ ${e.message}`);
          } else if (e.event === 'started') {
            log(`源列：${e.source_columns.join(', ')}`);
          }
        },
      });
      toast(`传输完成：${n} 行`, 'success');
    } catch (e) {
      if (String(e) === '传输已取消') {
        toast('传输已取消');
        return;
      }
      log(`❌ ${String(e)}`);
      toast(String(e), 'error');
    } finally {
      activeTransfer.current = null;
      setRunning(false);
    }
  };

  const close = () => {
    // 关闭临时打开的会话（当前活动会话保留）
    for (const sid of openedRef.current) {
      if (sid !== session?.session_id) void api.sessionClose(sid).catch(() => {});
    }
    onClose();
  };

  const dialogRef = useDialogKeys(onClose, false);

  return (
    <div className="dialog-overlay" onClick={running ? undefined : close}>
      <div className="dialog transfer-modal" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
        <h3>
          <Icon name="upload" size={13} /> 数据传输
        </h3>

        <div className="transfer-cols">
          {/* 源 */}
          <div className="transfer-side">
            <div className="transfer-title">源</div>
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
              <select
                value={srcDb}
                onChange={(e) => {
                  setSrcDb(e.target.value);
                  setSrcTable('');
                }}
              >
                <option value="">选择…</option>
                {srcDbs.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              表
              <select value={srcTable} onChange={(e) => setSrcTable(e.target.value)}>
                <option value="">选择…</option>
                {srcTables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              或自定义 SQL
              <textarea
                rows={3}
                value={customSql}
                onChange={(e) => setCustomSql(e.target.value)}
                placeholder="SELECT id, name FROM t WHERE ..."
              />
            </label>
            <button onClick={loadSource}>
              <Icon name="refresh" /> 加载源列
            </button>
          </div>

          {/* 目标 */}
          <div className="transfer-side">
            <div className="transfer-title">目标</div>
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
              <select
                value={tgtDb}
                onChange={(e) => {
                  setTgtDb(e.target.value);
                  setTgtTable('');
                }}
              >
                <option value="">选择…</option>
                {tgtDbs.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              表
              <select value={tgtTable} onChange={(e) => setTgtTable(e.target.value)}>
                <option value="">选择…</option>
                {tgtTables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              写入模式
              <select value={mode} onChange={(e) => setMode(e.target.value as TransferMode)}>
                <option value="append">追加</option>
                <option value="truncate">清空后追加</option>
                <option value="ignore">忽略主键冲突</option>
              </select>
            </label>
            <label>
              每批行数
              <input
                type="number"
                value={batchSize}
                onChange={(e) => setBatchSize(Number(e.target.value))}
              />
            </label>
          </div>
        </div>

        {/* 列映射 */}
        {sourceColumns.length > 0 && (
          <div className="transfer-map">
            <div className="transfer-title">
              列映射（{mapping.filter((m) => m.target).length}/{mapping.length}）
            </div>
            <div className="map-grid">
              {mapping.map((m, i) => (
                <div key={m.source} className="map-row">
                  <span className="map-src" title={m.source}>
                    {m.source}
                  </span>
                  <span className="map-arrow">→</span>
                  <select
                    value={m.target}
                    onChange={(e) => {
                      const next = [...mapping];
                      next[i] = { ...m, target: e.target.value };
                      setMapping(next);
                    }}
                  >
                    <option value="">（跳过）</option>
                    {targetColumns.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 样例数据 */}
        {sample.length > 0 && (
          <div className="transfer-sample">
            <div className="transfer-title">源数据样例（前 {sample.length} 行）</div>
            <div className="sample-scroll">
              <table>
                <thead>
                  <tr>
                    {sourceColumns.map((c) => (
                      <th key={c.name}>{c.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sample.map((row, ri) => (
                    <tr key={ri}>
                      {sourceColumns.map((c, ci) => {
                        const v = row[ci];
                        const text =
                          !v || v.t === 'Null'
                            ? 'NULL'
                            : v.t === 'Bytes'
                              ? `<BLOB ${v.v.len}B>`
                              : String(v.v);
                        return (
                          <td key={c.name} className={!v || v.t === 'Null' ? 'null' : ''}>
                            {text}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 进度 */}
        {(running || rows > 0 || logs.length > 0) && (
          <div className="transfer-progress">
            <div className="progress-bar">
              <div
                className={`progress-fill ${running ? 'running' : ''}`}
                style={{ width: running ? '100%' : '100%' }}
              />
            </div>
            <div className="progress-text">
              已传输 <b>{rows}</b> 行 · {elapsed} ms
            </div>
            <div className="transfer-log">
              {logs.map((l, i) => (
                <div key={i}>{l}</div>
              ))}
            </div>
          </div>
        )}

        <div className="dialog-footer">
          <button onClick={start} disabled={running || !sourceSql || !tgtTable} className="primary">
            <Icon name="play" /> 开始传输
          </button>
          {running && (
            <button onClick={() => {
              const id = activeTransfer.current;
              if (id) void api.transferCancel(id).catch((e) => toast(String(e), 'error'));
            }}>
              <Icon name="stop" /> 取消
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button onClick={close} disabled={running}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
