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

  const [spec, setSpec] = useState<TableSpec>({
    name: table ?? '',
    columns: [emptyCol()],
    indexes: [],
    comment: null,
    engine: null,
    charset: null,
  });
  const [original, setOriginal] = useState<TableSpec | null>(null);
  const [preview, setPreview] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!table || !session) return;
    void (async () => {
      try {
        const [cols, idxs] = await Promise.all([
          api.metaColumns(session.session_id, db, table),
          api.metaIndexes(session.session_id, db, table),
        ]);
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
    <div className="modal-mask" onClick={() => !busy && onClose()}>
      <div className="modal wide" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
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
            <span style={{ width: 120 }}>默认值</span>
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
                style={{ width: 120 }}
                value={c.default ?? ''}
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
        {msg && <div className="modal-msg">{msg}</div>}

        <div className="modal-actions">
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
