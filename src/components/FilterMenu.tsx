import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { clampMenu } from '../lib/menu';
import { OP_GROUPS } from '../lib/colFilter';
import type { ColFilter, FilterOp } from '../lib/colFilter';
import type { ColumnMeta } from '../lib/types';
import { Icon } from './Icon';

/**
 * 列头筛选下拉（对齐 Navicat 17）。
 *
 * 结构：
 *   排序      升序 / 降序 / 清除排序
 *   筛选器 ▸  等于 / 包含 / 大于 / 介于 / 为空 …
 *   值列表    搜索框 + 全选 + 勾选框（去重值，来自后端）
 *   清除本列筛选
 */
export function FilterMenu({
  column,
  x,
  y,
  current,
  sortDir,
  sessionId,
  db,
  table,
  onApply,
  onSort,
  onClearSort,
  onClose,
}: {
  column: ColumnMeta;
  x: number;
  y: number;
  current: ColFilter | null;
  sortDir: 'ASC' | 'DESC' | null;
  sessionId: string;
  db: string;
  table: string;
  onApply: (f: ColFilter | null) => void;
  onSort: (dir: 'ASC' | 'DESC') => void;
  onClearSort: () => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'list' | 'ops' | 'custom'>('list');
  const [op, setOp] = useState<FilterOp>(current?.op === 'IN' ? '=' : (current?.op ?? '='));
  const [v1, setV1] = useState(current?.op !== 'IN' ? (current?.value ?? '') : '');
  const [v2, setV2] = useState(current?.value2 ?? '');

  // 值列表
  const [values, setValues] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(current?.op === 'IN' ? (current.values ?? []) : []),
  );
  const [pickNull, setPickNull] = useState(!!current?.includeNull);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void api
      .columnDistinctValues(sessionId, db, table, column.name, 500)
      .then((r) => {
        if (!alive) return;
        setValues(r.values.map((v) => v ?? ''));
        setTruncated(r.truncated);
      })
      .catch(() => alive && setValues([]))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [sessionId, db, table, column.name]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return values;
    return values.filter((v) => v.toLowerCase().includes(q));
  }, [values, search]);

  const allShownPicked = shown.length > 0 && shown.every((v) => picked.has(v));

  const toggle = (v: string) => {
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(v)) n.delete(v);
      else n.add(v);
      return n;
    });
  };

  const applyList = () => {
    const q = search.trim();
    if (!picked.size && !pickNull) {
      // 只输了搜索词没勾选 → 按搜索词做「包含」筛选
      // （用户输入「张」回车，期望看到张伟，而不是把筛选清空）
      if (q) {
        onApply({ column: column.name, op: 'LIKE', value: q });
        return;
      }
      onApply(null);
      return;
    }
    // 全选且没勾「空」→ 等于没筛选，直接清掉，避免生成超长 IN
    if (!pickNull && picked.size === values.length && !search.trim()) {
      onApply(null);
      return;
    }
    onApply({
      column: column.name,
      op: 'IN',
      value: '',
      values: [...picked],
      includeNull: pickNull,
    });
  };

  const applyCustom = () => {
    if (op === 'IS NULL' || op === 'IS NOT NULL') {
      onApply({ column: column.name, op, value: '' });
      return;
    }
    if (op === 'BETWEEN') {
      if (!v1.trim() || !v2.trim()) return;
      onApply({ column: column.name, op, value: v1.trim(), value2: v2.trim() });
      return;
    }
    if (!v1.trim()) return;
    onApply({ column: column.name, op, value: v1.trim() });
  };

  const pos = clampMenu(x, y, 260, 420);

  return (
    <>
      <div className="menu-mask" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div className="ctx-menu filter-menu" style={pos}>
        {/* ---- 排序 ---- */}
        <div className="fm-section">排序</div>
        <div className={sortDir === 'ASC' ? 'fm-on' : ''} onClick={() => onSort('ASC')}>
          升序<span className="ctx-key">A→Z</span>
        </div>
        <div className={sortDir === 'DESC' ? 'fm-on' : ''} onClick={() => onSort('DESC')}>
          降序<span className="ctx-key">Z→A</span>
        </div>
        {sortDir && (
          <div onClick={onClearSort}>
            清除排序
          </div>
        )}

        <div className="sep" />

        {mode === 'list' && (
          <>
            <div className="fm-section">
              筛选值
              {truncated && <span className="fm-note">（仅前 500 个）</span>}
            </div>

            <div className="fm-search">
              <Icon name="search" size={11} />
              <input
                ref={searchRef}
                autoFocus
                value={search}
                placeholder="搜索值…"
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyList();
                  if (e.key === 'Escape') onClose();
                }}
              />
            </div>

            <div className="fm-actions">
              <button
                type="button"
                onClick={() =>
                  setPicked(allShownPicked ? new Set() : new Set(shown))
                }
              >
                {allShownPicked ? '取消全选' : '全选'}
              </button>
              <button type="button" onClick={() => { setPicked(new Set()); setPickNull(false); }}>
                清除
              </button>
            </div>

            <div className="fm-list">
              {loading && <div className="fm-empty">读取中…</div>}
              {!loading && shown.length === 0 && (
                <div className="fm-empty">{search ? '没有匹配的值' : '（无数据）'}</div>
              )}
              {!loading &&
                shown.map((v) => (
                  <label key={v} className="fm-item">
                    <input type="checkbox" checked={picked.has(v)} onChange={() => toggle(v)} />
                    <span className={v === '' ? 'fm-null' : ''}>{v === '' ? '(空字符串)' : v}</span>
                  </label>
                ))}
              {!loading && (
                <label className="fm-item">
                  <input
                    type="checkbox"
                    checked={pickNull}
                    onChange={(e) => setPickNull(e.target.checked)}
                  />
                  <span className="fm-null">(NULL)</span>
                </label>
              )}
            </div>

            <div className="sep" />
            <div onClick={() => setMode('custom')}>
              自定义筛选…
            </div>
            <div onClick={() => setMode('ops')}>筛选器 ▸</div>
          </>
        )}

        {mode === 'ops' && (
          <>
            <div className="fm-section">筛选器</div>
            {OP_GROUPS.map((g) => (
              <div key={g.label}>
                <div className="fm-sub">{g.label}</div>
                {g.ops.map((o) => (
                  <div
                    key={o.op}
                    className="fm-op"
                    onClick={() => {
                      setOp(o.op);
                      setMode('custom');
                      if (o.op === 'IS NULL' || o.op === 'IS NOT NULL') {
                        onApply({ column: column.name, op: o.op, value: '' });
                      }
                    }}
                  >
                    {o.label}
                  </div>
                ))}
              </div>
            ))}
            <div className="sep" />
            <div onClick={() => setMode('list')}>← 返回值列表</div>
          </>
        )}

        {mode === 'custom' && (
          <>
            <div className="fm-section">自定义筛选 · {column.name}</div>
            <div className="fm-form">
              <select value={op} onChange={(e) => setOp(e.target.value as FilterOp)}>
                {OP_GROUPS.flatMap((g) =>
                  g.ops.map((o) => (
                    <option key={o.op} value={o.op}>
                      {o.label}
                    </option>
                  )),
                )}
              </select>

              {op !== 'IS NULL' && op !== 'IS NOT NULL' && (
                <input
                  autoFocus
                  value={v1}
                  placeholder={op === 'BETWEEN' ? '下界' : '值'}
                  onChange={(e) => setV1(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyCustom();
                    if (e.key === 'Escape') onClose();
                  }}
                />
              )}
              {op === 'BETWEEN' && (
                <input
                  value={v2}
                  placeholder="上界"
                  onChange={(e) => setV2(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyCustom();
                    if (e.key === 'Escape') onClose();
                  }}
                />
              )}
            </div>
            <div className="fm-actions">
              <button type="button" onClick={() => setMode('list')}>
                返回
              </button>
              <button type="button" className="primary" onClick={applyCustom}>
                应用
              </button>
            </div>
          </>
        )}

        <div className="sep" />
        <div
          className={current ? 'danger' : 'disabled'}
          onClick={() => {
            if (!current) return;
            onApply(null);
          }}
        >
          清除本列筛选
        </div>
      </div>
    </>
  );
}
