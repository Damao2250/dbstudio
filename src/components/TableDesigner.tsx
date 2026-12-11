import { useEffect, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import type { ColumnSpec, IndexSpec, TableSpec } from '../lib/types';

const emptyCol = (): ColumnSpec => ({
  name: '',
  type_name: 'VARCHAR(255)',
  nullable: true,
  default: null,
  auto_increment: false,
  primary: false,
  comment: null,
  original_name: null,
  dropped: false,
});

export function TableDesigner({
  db,
  table,
  onClose,
}: {
  db: string;
  table?: string;
  onClose: () => void;
}) {
  const session = useApp((s) => s.session);
  const loadDatabases = useApp((s) => s.loadDatabases);
  const refreshTables = useApp((s) => s.refreshTables);
  /**
   * 外键可编辑性：
   * - 新建表：支持外键的库都能在 CREATE TABLE 里定义（含 SQLite）
   * - 修改表：需要 ALTER TABLE ADD CONSTRAINT（SQLite 不支持，且它不保存约束名）
   */
  const fkSupported =
    !!session &&
    ['mysql', 'mariadb', 'postgres', 'gauss', 'sqlserver', 'oracle', 'dm'].includes(
      session.kind,
    );
  const fkEditable = fkSupported && (!table || session?.kind !== 'sqlite');

  const [spec, setSpec] = useState<TableSpec>({
    name: table ?? '',
    columns: [emptyCol()],
    indexes: [],
    foreign_keys: [],
    comment: null,
    engine: null,
    charset: null,
  });
  const [original, setOriginal] = useState<TableSpec | null>(null);
  const [preview, setPreview] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 可引用的表清单（用于外键下拉） */
  const [allTables, setAllTables] = useState<string[]>([]);

  useEffect(() => {
    if (!table || !session) return;
    void (async () => {
      try {
        const [cols, idxs] = await Promise.all([
          api.metaColumns(session.session_id, db, table),
          api.metaIndexes(session.session_id, db, table),
        ]);
        // 外键单独加载：失败不影响主流程（旧 mock / 不支持外键的库）
        let fks: { name: string; table: string; column: string; ref_table: string; ref_column: string }[] = [];
        try {
          const r = await api.metaForeignKeys(session.session_id, db);
          fks = Array.isArray(r) ? r : [];
        } catch {
          fks = [];
        }
        const s: TableSpec = {
          name: table,
          columns: cols.map((c) => ({
            name: c.name,
            type_name: c.type_name,
            nullable: c.nullable,
            default: c.default,
            auto_increment: c.extra.toLowerCase().includes('auto_increment'),
            primary: c.key === 'PRI',
            comment: c.comment,
            original_name: c.name,
            dropped: false,
          })),
          indexes: idxs.map((i) => ({
            name: i.name,
            columns: i.columns,
            unique: i.unique,
            primary: i.primary,
            dropped: false,
          })),
          foreign_keys: fks
            .filter((f) => f.table === table)
            .map((f) => ({
              name: f.name,
              column: f.column,
              ref_table: f.ref_table,
              ref_column: f.ref_column,
              on_delete: null,
              on_update: null,
              dropped: false,
            })),
          comment: null,
          engine: null,
          charset: null,
        };
        setSpec(s);
        setOriginal(JSON.parse(JSON.stringify(s)) as TableSpec);
      } catch (e) {
        setMsg(String(e));
      }
    })();
  }, [db, table, session]);

  // 加载可引用表清单（外键下拉用）
  useEffect(() => {
    if (!session) return;
    void Promise.resolve()
      .then(() => api.metaTables(session.session_id, db))
      // 外键只能引用表：meta_tables 里还混着视图 / 函数 / 存储过程 /
      // 触发器 / 事件 / 表空间，不过滤的话下拉里会冒出一堆不能选的项
      .then((ts) =>
        setAllTables(ts.filter((t) => t.kind === 'table').map((t) => t.name)),
      )
      .catch(() => setAllTables([]));
  }, [db, session]);

  const updCol = (i: number, patch: Partial<ColumnSpec>) => {
    const columns = spec.columns.map((c, idx) => (idx === i ? { ...c, ...patch } : c));
    setSpec({ ...spec, columns });
  };

  const doPreview = async () => {
    if (!session) return;
    setBusy(true);
    setMsg(null);
    try {
      const stmts = table
        ? await api.tablePreviewAlter(session.session_id, db, table, spec, original ?? spec)
        : await api.tablePreviewCreate(session.session_id, db, spec);
      setPreview(stmts);
      if (!stmts.length) setMsg('没有需要执行的变更');
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const doApply = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const stmts = table
        ? await api.tablePreviewAlter(session.session_id, db, table, spec, original ?? spec)
        : await api.tablePreviewCreate(session.session_id, db, spec);
      if (!stmts.length) {
        setMsg('没有需要执行的变更');
        return;
      }
      await api.sqlExec(session.session_id, stmts.join(';\n'));
      setMsg(`✅ 已执行 ${stmts.length} 条语句`);
      // 刷新对象树
      await loadDatabases();
      await refreshTables(db);
      setTimeout(onClose, 600);
    } catch (e) {
      setMsg(`❌ ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const dialogRef = useDialogKeys(onClose, busy);

  return (
    <div className="dialog-overlay" onClick={() => !busy && onClose()}>
      <div className="dialog wide" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
        <h3>{table ? `设计表 · ${db}.${table}` : `新建表 · ${db}`}</h3>

        <label>
          表名
          <input
            value={spec.name}
            disabled={!!table}
            onChange={(e) => setSpec({ ...spec, name: e.target.value })}
          />
        </label>

        <div className="designer-cols">
          <div className="designer-head">
            <span style={{ width: 150 }}>字段名</span>
            <span style={{ width: 150 }}>类型</span>
            <span style={{ width: 46 }}>非空</span>
            <span style={{ width: 46 }}>主键</span>
            <span style={{ width: 46 }}>自增</span>
            <span style={{ width: 150 }}>默认值</span>
            <span style={{ flex: 1 }}>注释</span>
            <span style={{ width: 28 }} />
          </div>
          {spec.columns.map((c, i) => (
            <div className="designer-row" key={i}>
              <input
                style={{ width: 150 }}
                value={c.name}
                onChange={(e) => updCol(i, { name: e.target.value })}
              />
              <input
                style={{ width: 150 }}
                value={c.type_name}
                onChange={(e) => updCol(i, { type_name: e.target.value })}
              />
              <input
                style={{ width: 46 }}
                type="checkbox"
                checked={!c.nullable}
                onChange={(e) => updCol(i, { nullable: !e.target.checked })}
              />
              <input
                style={{ width: 46 }}
                type="checkbox"
                checked={c.primary}
                onChange={(e) => updCol(i, { primary: e.target.checked })}
              />
              <input
                style={{ width: 46 }}
                type="checkbox"
                checked={c.auto_increment}
                onChange={(e) => updCol(i, { auto_increment: e.target.checked })}
              />
              <input
                style={{ width: 150 }}
                value={c.default ?? ''}
                title={c.default ?? ''}
                placeholder="默认值"
                onChange={(e) => updCol(i, { default: e.target.value || null })}
              />
              <input
                style={{ flex: 1 }}
                value={c.comment ?? ''}
                onChange={(e) => updCol(i, { comment: e.target.value || null })}
              />
              <button
                className="icon-btn"
                title="删除字段"
                onClick={() => {
                  if (table) {
                    updCol(i, { dropped: true });
                  } else {
                    setSpec({ ...spec, columns: spec.columns.filter((_, x) => x !== i) });
                  }
                }}
              >
                ✕
              </button>
            </div>
          ))}
          <button onClick={() => setSpec({ ...spec, columns: [...spec.columns, emptyCol()] })}>
            ＋ 添加字段
          </button>
        </div>

        {/* 外键 */}
        <div className="designer-idx">
          <div className="designer-head">
            <span style={{ width: 140 }}>外键名</span>
            <span style={{ width: 120 }}>本表列</span>
            <span style={{ width: 140 }}>引用表</span>
            <span style={{ width: 120 }}>引用列</span>
            <span style={{ width: 100 }}>ON DELETE</span>
            <span style={{ width: 100 }}>ON UPDATE</span>
            <span style={{ width: 28 }} />
          </div>
          {spec.foreign_keys
            .filter((f) => !f.dropped)
            .map((fk) => {
              const i = spec.foreign_keys.indexOf(fk);
              const upd = (patch: Partial<typeof fk>) => {
                const foreign_keys = spec.foreign_keys.map((x, xi) =>
                  xi === i ? { ...x, ...patch } : x,
                );
                setSpec({ ...spec, foreign_keys });
              };
              const actions = ['', 'CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION'];
              return (
                <div className="designer-row" key={i}>
                  <input
                    style={{ width: 140 }}
                    value={fk.name}
                    placeholder="fk_name"
                    onChange={(e) => upd({ name: e.target.value })}
                  />
                  <input
                    style={{ width: 120 }}
                    value={fk.column}
                    placeholder="列名"
                    onChange={(e) => upd({ column: e.target.value })}
                  />
                  <select
                    style={{ width: 140 }}
                    value={fk.ref_table}
                    onChange={(e) => upd({ ref_table: e.target.value })}
                  >
                    <option value="">选择表…</option>
                    {allTables.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <input
                    style={{ width: 120 }}
                    value={fk.ref_column}
                    placeholder="id"
                    onChange={(e) => upd({ ref_column: e.target.value })}
                  />
                  <select
                    style={{ width: 100 }}
                    value={fk.on_delete ?? ''}
                    onChange={(e) => upd({ on_delete: e.target.value || null })}
                  >
                    {actions.map((a) => (
                      <option key={a} value={a}>
                        {a || '默认'}
                      </option>
                    ))}
                  </select>
                  <select
                    style={{ width: 100 }}
                    value={fk.on_update ?? ''}
                    onChange={(e) => upd({ on_update: e.target.value || null })}
                  >
                    {actions.map((a) => (
                      <option key={a} value={a}>
                        {a || '默认'}
                      </option>
                    ))}
                  </select>
                  <button
                    className="icon-btn"
                    title="删除外键"
                    onClick={() =>
                      setSpec({
                        ...spec,
                        foreign_keys: spec.foreign_keys.map((x, xi) =>
                          xi === i ? { ...x, dropped: true } : x,
                        ),
                      })
                    }
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          <button
            disabled={!fkEditable}
            title={
              fkEditable
                ? '添加外键'
                : !fkSupported
                  ? '当前数据源不支持外键'
                  : 'SQLite 不支持 ALTER TABLE 加外键，只能在新建表时定义'
            }
            onClick={() =>
              setSpec({
                ...spec,
                foreign_keys: [
                  ...spec.foreign_keys,
                  {
                    name: `fk_${spec.name || 'table'}_${spec.foreign_keys.length + 1}`,
                    column: '',
                    ref_table: '',
                    ref_column: 'id',
                    on_delete: null,
                    on_update: null,
                    dropped: false,
                  },
                ],
              })
            }
          >
            ＋ 添加外键
          </button>
          {!fkEditable && (
            <span className="hint" style={{ fontSize: 11, marginLeft: 8 }}>
              {!fkSupported
                ? '当前数据源不支持外键'
                : 'SQLite 只能在新建表时定义外键'}
            </span>
          )}
        </div>

        {spec.indexes.length > 0 && (
          <div className="designer-idx">
            <div className="designer-head">
              <span style={{ width: 160 }}>索引名</span>
              <span style={{ flex: 1 }}>字段（逗号分隔）</span>
              <span style={{ width: 46 }}>唯一</span>
              <span style={{ width: 28 }} />
            </div>
            {spec.indexes.map((ix, i) => (
              <div className="designer-row" key={i}>
                <input
                  style={{ width: 160 }}
                  value={ix.name}
                  onChange={(e) => {
                    const indexes = spec.indexes.map((x, xi) =>
                      xi === i ? { ...x, name: e.target.value } : x,
                    );
                    setSpec({ ...spec, indexes });
                  }}
                />
                <input
                  style={{ flex: 1 }}
                  value={ix.columns.join(', ')}
                  onChange={(e) => {
                    const indexes: IndexSpec[] = spec.indexes.map((x, xi) =>
                      xi === i
                        ? { ...x, columns: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) }
                        : x,
                    );
                    setSpec({ ...spec, indexes });
                  }}
                />
                <input
                  style={{ width: 46 }}
                  type="checkbox"
                  checked={ix.unique}
                  onChange={(e) => {
                    const indexes = spec.indexes.map((x, xi) =>
                      xi === i ? { ...x, unique: e.target.checked } : x,
                    );
                    setSpec({ ...spec, indexes });
                  }}
                />
                <button
                  className="icon-btn"
                  onClick={() =>
                    setSpec({
                      ...spec,
                      indexes: spec.indexes.map((x, xi) =>
                        xi === i ? { ...x, dropped: true } : x,
                      ),
                    })
                  }
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        {preview.length > 0 && <pre className="sql-preview">{preview.join(';\n\n')}</pre>}
        {msg && <div className="dialog-msg">{msg}</div>}

        <div className="dialog-footer">
          <button onClick={doPreview} disabled={busy}>
            预览 SQL
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={onClose} disabled={busy}>
            关闭
          </button>
          <button className="primary" onClick={doApply} disabled={busy || !spec.name}>
            执行变更
          </button>
        </div>
      </div>
    </div>
  );
}
