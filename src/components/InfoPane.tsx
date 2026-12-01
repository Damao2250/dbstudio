import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { ColumnInfo, ForeignKeyInfo, IndexInfo } from '../lib/types';
import { useApp } from '../store/app';
import { Icon } from './Icon';

type Tab = 'columns' | 'indexes' | 'fks' | 'ddl';

/**
 * 信息窗格（对齐 Navicat 右侧的属性面板）。
 *
 * 选中对象树里的表时，这里显示列 / 索引 / 外键 / DDL，
 * 不用为了看一眼结构就开一个新标签。
 */
export function InfoPane({ width }: { width: number }) {
  const session = useApp((s) => s.session);
  const infoTarget = useApp((s) => s.infoTarget);
  const setInfoTarget = useApp((s) => s.setInfoTarget);
  const openDataTab = useApp((s) => s.openDataTab);
  const openDdlTab = useApp((s) => s.openDdlTab);

  const [tab, setTab] = useState<Tab>('columns');
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [indexes, setIndexes] = useState<IndexInfo[]>([]);
  const [fks, setFks] = useState<ForeignKeyInfo[]>([]);
  const [ddl, setDdl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const db = infoTarget?.db ?? '';
  const table = infoTarget?.table ?? '';

  useEffect(() => {
    if (!session || !db || !table) {
      setColumns([]);
      setIndexes([]);
      setFks([]);
      setDdl('');
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const [cols, idxs, allFks] = await Promise.all([
          api.metaColumns(session.session_id, db, table),
          api.metaIndexes(session.session_id, db, table).catch(() => []),
          api.metaForeignKeys(session.session_id, db).catch(() => []),
        ]);
        if (!alive) return;
        setColumns(cols);
        setIndexes(idxs);
        setFks(allFks.filter((f) => f.table === table));
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [session, db, table]);

  // DDL 按需加载（可能很长，不跟其它信息一起拉）
  useEffect(() => {
    if (tab !== 'ddl' || !session || !db || !table) return;
    if (ddl) return;
    let alive = true;
    void api
      .metaDdl(session.session_id, db, table)
      .then((d) => alive && setDdl(d))
      .catch((e) => alive && setDdl(`-- 加载失败: ${String(e)}`));
    return () => {
      alive = false;
    };
  }, [tab, session, db, table, ddl]);

  if (!infoTarget) {
    return (
      <aside className="infopane" style={{ width, flex: `0 0 ${width}px` }}>
        <div className="infopane-head">
          <span>信息</span>
        </div>
        <div className="empty-hint">在对象树里选中一张表，这里显示它的结构</div>
      </aside>
    );
  }

  return (
    <aside className="infopane" style={{ width, flex: `0 0 ${width}px` }}>
      <div className="infopane-head">
        <span className="infopane-title" title={`${db}.${table}`}>
          <Icon name="table" size={12} />
          {table}
        </span>
        <span className="spacer" />
        <button
          className="icon-btn"
          title="打开数据"
          onClick={() => void openDataTab(db, table)}
        >
          <Icon name="grid" size={11} />
        </button>
        <button
          className="icon-btn"
          title="查看 DDL"
          onClick={() => void openDdlTab(db, table)}
        >
          <Icon name="code" size={11} />
        </button>
        <button
          className="icon-btn"
          title="关闭信息窗格"
          onClick={() => setInfoTarget(null)}
        >
          <Icon name="close" size={11} />
        </button>
      </div>

      <div className="infopane-tabs">
        {(
          [
            ['columns', `列 ${columns.length}`],
            ['indexes', `索引 ${indexes.length}`],
            ['fks', `外键 ${fks.length}`],
            ['ddl', 'DDL'],
          ] as [Tab, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            className={tab === k ? 'active' : ''}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading && <div className="loading-bar" />}
      {error && <div className="error-bar">{error}</div>}

      <div className="infopane-body">
        {tab === 'columns' && (
          <table className="info-table">
            <thead>
              <tr>
                <th>列名</th>
                <th>类型</th>
                <th>空</th>
                <th>默认</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((c) => (
                <tr key={c.name}>
                  <td className="mono">
                    {c.key === 'PRI' && <Icon name="key" size={9} />}
                    {c.name}
                  </td>
                  <td className="dim">{c.type_name}</td>
                  <td className="dim">{c.nullable ? '✓' : ''}</td>
                  <td className="dim" title={c.default ?? ''}>
                    {c.default ?? ''}
                  </td>
                </tr>
              ))}
              {columns.length === 0 && !loading && (
                <tr>
                  <td colSpan={4} className="dim">
                    （无列）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {tab === 'indexes' && (
          <table className="info-table">
            <thead>
              <tr>
                <th>索引</th>
                <th>列</th>
                <th>唯一</th>
              </tr>
            </thead>
            <tbody>
              {indexes.map((i) => (
                <tr key={i.name}>
                  <td className="mono">
                    {i.primary && <Icon name="key" size={9} />}
                    {i.name}
                  </td>
                  <td className="dim">{i.columns.join(', ')}</td>
                  <td className="dim">{i.unique ? '✓' : ''}</td>
                </tr>
              ))}
              {indexes.length === 0 && (
                <tr>
                  <td colSpan={3} className="dim">
                    （无索引）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {tab === 'fks' && (
          <table className="info-table">
            <thead>
              <tr>
                <th>外键</th>
                <th>引用</th>
              </tr>
            </thead>
            <tbody>
              {fks.map((f, i) => (
                <tr key={`${f.name}-${i}`}>
                  <td className="mono" title={`${f.name}(${f.column})`}>
                    {f.name}
                  </td>
                  <td className="dim">
                    {f.ref_table}({f.ref_column})
                  </td>
                </tr>
              ))}
              {fks.length === 0 && (
                <tr>
                  <td colSpan={2} className="dim">
                    （无外键）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {tab === 'ddl' && <pre className="info-ddl">{ddl || '加载中…'}</pre>}
      </div>
    </aside>
  );
}
