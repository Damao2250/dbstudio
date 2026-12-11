import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';

import { api } from '../lib/api';
import { buildSql, suggestJoins } from '../lib/queryBuilder';
import type { QbJoin, QbOrder, QbSpec, QbTable, QbWhere } from '../lib/queryBuilder';
import { quoteIdent } from '../lib/filter';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { Icon } from './Icon';

const OPS = ['=', '<>', '>', '>=', '<', '<=', 'LIKE', 'NOT LIKE', 'IN', 'IS NULL', 'IS NOT NULL'];

export function QueryBuilderDialog() {
  const open = useApp((s) => s.qbOpen);
  const setOpen = useApp((s) => s.setQbOpen);
  const session = useApp((s) => s.session);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const openQueryTab = useApp((s) => s.openQueryTab);

  const [db, setDb] = useState('');
  const [dbs, setDbs] = useState<string[]>([]);
  const [tables, setTables] = useState<string[]>([]);
  const [colsOf, setColsOf] = useState<Record<string, string[]>>({});

  const [picked, setPicked] = useState<QbTable[]>([]);
  const [joins, setJoins] = useState<QbJoin[]>([]);
  const [where, setWhere] = useState<QbWhere[]>([]);
  const [order, setOrder] = useState<QbOrder[]>([]);
  const [limit, setLimit] = useState<number | null>(100);
  const [distinct, setDistinct] = useState(false);

  const kind = session?.kind ?? 'mysql';
  const q = useCallback((s: string) => quoteIdent(s, kind), [kind]);
  const qs = useCallback((s: string) => `'${s.replace(/'/g, "''")}'`, []);

  useEffect(() => {
    if (!open || !session) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    setDb(tab?.db ?? session.database ?? '');
    setPicked([]);
    setJoins([]);
    setWhere([]);
    setOrder([]);
    setLimit(100);
    setDistinct(false);
    void api
      .metaDatabases(session.session_id)
      .then(setDbs)
      .catch(() => setDbs([]));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || !session || !db) return;
    void api
      .metaTables(session.session_id, db)
      .then((ts) => setTables(ts.filter((t) => t.kind === 'table').map((t) => t.name)))
      .catch(() => setTables([]));
    setPicked([]);
    setJoins([]);
    setColsOf({});
  }, [open, session, db]);

  const addTable = async (name: string) => {
    if (!session || picked.some((t) => t.name === name)) return;
    const next = [...picked, { db, name, alias: '', columns: [] }];
    setPicked(next);
    // 必须用「加上新表之后」的列映射去推断连接条件。
    // 直接读 colsOf 是闭包里的旧值，新表的列还没进去，
    // 结果就是永远推断不出连接。
    let nextCols = colsOf;
    if (!colsOf[name]) {
      try {
        const cols = await api.metaColumns(session.session_id, db, name);
        nextCols = { ...colsOf, [name]: cols.map((c) => c.name) };
      } catch {
        nextCols = { ...colsOf, [name]: [] };
      }
      setColsOf(nextCols);
    }
    // 自动推断连接条件
    if (next.length > 1) {
      const guessed = suggestJoins(next, nextCols);
      if (guessed.length) {
        setJoins((prev) => {
          const merged = [...prev];
          for (const g of guessed) {
            if (
              !merged.some(
                (j) =>
                  (j.leftTable === g.leftTable && j.rightTable === g.rightTable) ||
                  (j.leftTable === g.rightTable && j.rightTable === g.leftTable),
              )
            ) {
              merged.push(g);
            }
          }
          return merged;
        });
      }
    }
  };

  const removeTable = (name: string) => {
    setPicked((p) => p.filter((t) => t.name !== name));
    setJoins((j) => j.filter((x) => x.leftTable !== name && x.rightTable !== name));
    setWhere((w) => w.filter((x) => x.table !== name));
    setOrder((o) => o.filter((x) => x.table !== name));
  };

  const spec: QbSpec = useMemo(
    () => ({ tables: picked, joins, where, order, limit, distinct }),
    [picked, joins, where, order, limit, distinct],
  );

  const sql = useMemo(() => buildSql(spec, q, qs), [spec, q, qs]);

  const dialogRef = useDialogKeys(() => setOpen(false), false);
  if (!open || !session) return null;

  const apply = () => {
    if (!sql) return toast('请先选择至少一张表');
    openQueryTab(sql, `查询生成器 · ${picked.map((t) => t.name).join(' + ')}`);
    setOpen(false);
  };


  return (
    <div className="dialog-overlay" onMouseDown={() => setOpen(false)}>
      <div className="dialog qb-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>查询生成器</span>
          <button className="icon-btn" onClick={() => setOpen(false)}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="qb-toolbar">
          <label className="chart-field">
            数据库
            <select value={db} onChange={(e) => setDb(e.target.value)}>
              <option value="">— 选择 —</option>
              {dbs.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="chart-field">
            <input
              type="checkbox"
              checked={distinct}
              onChange={(e) => setDistinct(e.target.checked)}
            />
            DISTINCT
          </label>
          <label className="chart-field">
            LIMIT
            <input
              type="number"
              min={0}
              value={limit ?? ''}
              onChange={(e) => setLimit(e.target.value ? Number(e.target.value) : null)}
              className="qb-num"
            />
          </label>
        </div>

        <div className="qb-body">
          {/* 左：可选表 */}
          <div className="qb-col qb-tables">
            <div className="qb-col-head">表</div>
            <div className="qb-scroll">
              {tables.length === 0 && <div className="muted">（无表）</div>}
              {tables.map((t) => (
                <label key={t} className="qb-table-item">
                  <input
                    type="checkbox"
                    checked={picked.some((p) => p.name === t)}
                    onChange={(e) => (e.target.checked ? void addTable(t) : removeTable(t))}
                  />
                  <span>{t}</span>
                </label>
              ))}
            </div>
          </div>

          {/* 中：已选表 + 列 */}
          <div className="qb-col qb-picked">
            <div className="qb-col-head">列（不选 = 全部）</div>
            <div className="qb-scroll">
              {picked.length === 0 && <div className="muted">从左侧勾选表</div>}
              {picked.map((t) => (
                <div key={t.name} className="qb-picked-table">
                  <div className="qb-picked-head">
                    <span className="qb-tname">{t.name}</span>
                    <input
                      className="qb-alias"
                      placeholder="别名"
                      value={t.alias ?? ''}
                      onChange={(e) =>
                        setPicked((p) =>
                          p.map((x) =>
                            x.name === t.name ? { ...x, alias: e.target.value } : x,
                          ),
                        )
                      }
                    />
                    <button className="icon-btn" onClick={() => removeTable(t.name)}>
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                  <div className="qb-cols">
                    {(colsOf[t.name] ?? []).map((c) => (
                      <label key={c} className="qb-col-item">
                        <input
                          type="checkbox"
                          checked={t.columns.includes(c)}
                          onChange={(e) =>
                            setPicked((p) =>
                              p.map((x) =>
                                x.name === t.name
                                  ? {
                                      ...x,
                                      columns: e.target.checked
                                        ? [...x.columns, c]
                                        : x.columns.filter((y) => y !== c),
                                    }
                                  : x,
                              ),
                            )
                          }
                        />
                        {c}
                      </label>
                    ))}
                    {(colsOf[t.name] ?? []).length === 0 && (
                      <span className="muted">读取中…</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 右：连接 / 条件 / 排序 */}
          <div className="qb-col qb-cond">
            <div className="qb-col-head">连接</div>
            <div className="qb-scroll qb-joins">
              {picked.length < 2 && <div className="muted">选两张以上表后可配置</div>}
              {joins.map((j, i) => (
                <div key={i} className="qb-join-row">
                  <select
                    value={j.type}
                    onChange={(e) =>
                      setJoins((js) =>
                        js.map((x, k) =>
                          k === i ? { ...x, type: e.target.value as QbJoin['type'] } : x,
                        ),
                      )
                    }
                  >
                    <option value="INNER">INNER</option>
                    <option value="LEFT">LEFT</option>
                    <option value="RIGHT">RIGHT</option>
                  </select>
                  <select
                    value={`${j.leftTable}.${j.leftCol}`}
                    onChange={(e) => {
                      const [t, c] = e.target.value.split('.');
                      setJoins((js) =>
                        js.map((x, k) => (k === i ? { ...x, leftTable: t, leftCol: c } : x)),
                      );
                    }}
                  >
                    {picked.flatMap((t) =>
                      (colsOf[t.name] ?? []).map((c) => (
                        <option key={`${t.name}.${c}`} value={`${t.name}.${c}`}>
                          {t.name}.{c}
                        </option>
                      )),
                    )}
                  </select>
                  <span className="qb-eq">=</span>
                  <select
                    value={`${j.rightTable}.${j.rightCol}`}
                    onChange={(e) => {
                      const [t, c] = e.target.value.split('.');
                      setJoins((js) =>
                        js.map((x, k) => (k === i ? { ...x, rightTable: t, rightCol: c } : x)),
                      );
                    }}
                  >
                    {picked.flatMap((t) =>
                      (colsOf[t.name] ?? []).map((c) => (
                        <option key={`${t.name}.${c}`} value={`${t.name}.${c}`}>
                          {t.name}.{c}
                        </option>
                      )),
                    )}
                  </select>
                  <button
                    className="icon-btn"
                    onClick={() => setJoins((js) => js.filter((_, k) => k !== i))}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </div>
              ))}
              {picked.length >= 2 && (
                <button
                  className="qb-add"
                  onClick={() =>
                    setJoins((js) => [
                      ...js,
                      {
                        leftTable: picked[0].name,
                        leftCol: (colsOf[picked[0].name] ?? ['id'])[0] ?? 'id',
                        rightTable: picked[1].name,
                        rightCol: (colsOf[picked[1].name] ?? ['id'])[0] ?? 'id',
                        type: 'LEFT',
                      },
                    ])
                  }
                >
                  + 添加连接
                </button>
              )}
            </div>

            <div className="qb-col-head">条件</div>
            <div className="qb-scroll qb-wheres">
              {where.map((w, i) => (
                <div key={i} className="qb-where-row">
                  <select
                    value={w.table}
                    onChange={(e) =>
                      setWhere((ws) =>
                        ws.map((x, k) => (k === i ? { ...x, table: e.target.value } : x)),
                      )
                    }
                  >
                    {picked.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={w.column}
                    onChange={(e) =>
                      setWhere((ws) =>
                        ws.map((x, k) => (k === i ? { ...x, column: e.target.value } : x)),
                      )
                    }
                  >
                    <option value="">—</option>
                    {(colsOf[w.table] ?? []).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    value={w.op}
                    onChange={(e) =>
                      setWhere((ws) =>
                        ws.map((x, k) => (k === i ? { ...x, op: e.target.value } : x)),
                      )
                    }
                  >
                    {OPS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                  <input
                    value={w.value}
                    placeholder="值"
                    disabled={w.op === 'IS NULL' || w.op === 'IS NOT NULL'}
                    onChange={(e) =>
                      setWhere((ws) =>
                        ws.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)),
                      )
                    }
                  />
                  <button
                    className="icon-btn"
                    onClick={() => setWhere((ws) => ws.filter((_, k) => k !== i))}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </div>
              ))}
              <button
                className="qb-add"
                disabled={picked.length === 0}
                onClick={() =>
                  setWhere((ws) => [
                    ...ws,
                    {
                      table: picked[0]?.name ?? '',
                      column: '',
                      op: '=',
                      value: '',
                    },
                  ])
                }
              >
                + 添加条件
              </button>
            </div>

            <div className="qb-col-head">排序</div>
            <div className="qb-scroll qb-orders">
              {order.map((o, i) => (
                <div key={i} className="qb-where-row">
                  <select
                    value={o.table}
                    onChange={(e) =>
                      setOrder((os) =>
                        os.map((x, k) => (k === i ? { ...x, table: e.target.value } : x)),
                      )
                    }
                  >
                    {picked.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={o.column}
                    onChange={(e) =>
                      setOrder((os) =>
                        os.map((x, k) => (k === i ? { ...x, column: e.target.value } : x)),
                      )
                    }
                  >
                    <option value="">—</option>
                    {(colsOf[o.table] ?? []).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    value={o.dir}
                    onChange={(e) =>
                      setOrder((os) =>
                        os.map((x, k) =>
                          k === i ? { ...x, dir: e.target.value as QbOrder['dir'] } : x,
                        ),
                      )
                    }
                  >
                    <option value="ASC">ASC</option>
                    <option value="DESC">DESC</option>
                  </select>
                  <button
                    className="icon-btn"
                    onClick={() => setOrder((os) => os.filter((_, k) => k !== i))}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </div>
              ))}
              <button
                className="qb-add"
                disabled={picked.length === 0}
                onClick={() =>
                  setOrder((os) => [
                    ...os,
                    { table: picked[0]?.name ?? '', column: '', dir: 'ASC' },
                  ])
                }
              >
                + 添加排序
              </button>
            </div>
          </div>
        </div>

        <div className="qb-preview">
          <pre>{sql || '-- 选择表和列后这里会实时生成 SQL'}</pre>
        </div>

        <div className="dialog-footer">
          <span className="hint">生成的 SQL 会开在新标签里，可继续编辑</span>
          <span className="spacer" />
          <button onClick={() => setOpen(false)}>取消</button>
          <button className="primary" onClick={apply} disabled={!sql}>
            打开为查询
          </button>
        </div>
      </div>
    </div>
  );
}
