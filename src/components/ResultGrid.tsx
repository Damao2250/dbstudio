import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { cellText } from '../lib/types';
import type { CellValue, ColumnMeta } from '../lib/types';
import { Icon } from './Icon';
import { confirmDialog, toast } from '../lib/ui';
import { copyText } from '../lib/clipboard';
import { useApp } from '../store/app';
import { useDialogKeys } from '../lib/useDialogKeys';
import { clampMenu } from '../lib/menu';
import { parseOrderBy } from '../lib/sort';
import { describeFilter } from '../lib/colFilter';
import type { ColFilter } from '../lib/colFilter';
import { FilterMenu } from './FilterMenu';

const INDEX_WIDTH = 44;
const MIN_COL = 70;
const MAX_COL = 380;

/** 粗略估算文本像素宽度（CJK 按 2 个字符宽计） */
function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
  return w;
}

interface FilterRow {
  values: Record<string, string>;
  onChange: (column: string, value: string) => void;
  onApply: () => void;
}

/** 列头筛选菜单需要的上下文 */
interface FilterMenuCtx {
  sessionId: string;
  db: string;
  table: string;
  /** 当前生效的结构化筛选 */
  filters: ColFilter[];
  /** 应用某列的筛选；f=null 表示清除该列 */
  onApply: (column: string, f: ColFilter | null) => void;
  /** 按列名移除筛选（chips 上的 × 用） */
  onRemove: (column: string) => void;
  /** 清除全部筛选 */
  onClearAll: () => void;
  /** 高级筛选：当前条件数 + 打开对话框 */
  advCount: number;
  onOpenAdvanced: () => void;
  onClearAdvanced: () => void;
  onSort: (column: string, dir: 'ASC' | 'DESC') => void;
  onClearSort: (column: string) => void;
}

interface Props {
  columns: ColumnMeta[];
  rows: CellValue[][];
  /** 数据版本号：行数据原地追加后靠它触发重渲染 */
  version: number;
  editable?: boolean;
  onCommit?: (rowIdx: number, colIdx: number, text: string) => void;
  onPasteCells?: (cells: { row: number; col: number; text: string }[]) => void;
  onDeleteRow?: (rowIdx: number) => void;
  onDeleteRows?: (rowIdxs: number[]) => void;
  /** additive=true 表示 Ctrl/Shift 点击，追加到多列排序 */
  onSort?: (column: string, additive: boolean) => void;
  orderBy?: string;
  filterRow?: FilterRow;
  /** 列头漏斗下拉（不传则只显示旧的筛选行） */
  filterMenu?: FilterMenuCtx;
  quote?: (name: string) => string;
  /** 列宽 / 隐藏列的持久化键（如 `db.table`），不传则不持久化 */
  storageKey?: string;
  /** 真实表名，用于「复制为 INSERT」；不传则该菜单项禁用 */
  tableName?: string;
}

export function ResultGrid({
  columns,
  rows,
  version,
  editable,
  onCommit,
  onPasteCells,
  onDeleteRow,
  onDeleteRows,
  onSort,
  orderBy,
  filterRow,
  filterMenu,
  quote,
  storageKey,
  tableName,
}: Props) {
  const parentRef = useRef<HTMLDivElement | null>(null);
  const [edit, setEdit] = useState<{ r: number; c: number; v: string } | null>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const anchorRef = useRef<number | null>(null);
  /** 当前单元格（Navicat 的「光标」） */
  const [cursor, setCursor] = useState<{ r: number; c: number } | null>(null);
  /** 单元格矩形选区（原始列下标） */
  const [cellSel, setCellSel] = useState<{
    r1: number;
    c1: number;
    r2: number;
    c2: number;
  } | null>(null);
  const cellAnchor = useRef<{ r: number; c: number } | null>(null);
  /** 行高来自「工具 → 选项」，虚拟滚动和实际行高必须用同一个值 */
  const ROW_HEIGHT = useApp((s) => s.settings.gridRowHeight);
  const confirmDelete = useApp((s) => s.settings.confirmDelete);
  /** 网格字号缩放（Ctrl+滚轮），持久化 */
  const [zoom, setZoom] = useState(() => {
    const v = Number(localStorage.getItem('dbstudio.grid.zoom'));
    return Number.isFinite(v) && v >= 0.8 && v <= 1.6 ? v : 1;
  });
  const [menu, setMenu] = useState<{ x: number; y: number; row: number } | null>(null);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  /** 自定义列顺序（列名数组）；空 = 原始顺序 */
  const [order, setOrder] = useState<string[]>([]);
  const dragCol = useRef<string | null>(null);
  const [dropCol, setDropCol] = useState<string | null>(null);
  /** 鼠标拖选单元格 */
  const dragging = useRef(false);
  const [colMenu, setColMenu] = useState<{ x: number; y: number } | null>(null);
  const [fMenu, setFMenu] = useState<{ x: number; y: number; col: ColumnMeta } | null>(null);
  const [viewer, setViewer] = useState<{ col: ColumnMeta; value: CellValue } | null>(null);
  const viewerRef = useDialogKeys(() => setViewer(null));
  const [wrap, setWrap] = useState(true);
  const dragRef = useRef<{ name: string; startX: number; startW: number } | null>(null);

  // ---- 列宽 / 隐藏列持久化 ----
  const lsKey = storageKey ? `dbstudio.grid.${storageKey}` : null;
  const loadedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!lsKey) return;
    if (loadedKey.current === lsKey) return;
    loadedKey.current = lsKey;
    try {
      const raw = localStorage.getItem(lsKey);
      if (raw) {
        const p = JSON.parse(raw) as {
          w?: unknown;
          h?: unknown;
          o?: unknown;
        };
        // localStorage 可能被手改坏：只接受合法形状，避免把字符串当列宽/列名用。
        const w: Record<string, number> = {};
        if (p.w && typeof p.w === 'object' && !Array.isArray(p.w)) {
          for (const [k, v] of Object.entries(p.w as Record<string, unknown>)) {
            if (typeof v === 'number' && Number.isFinite(v) && v > 0) w[k] = v;
          }
        }
        const h = Array.isArray(p.h)
          ? p.h.filter((x): x is string => typeof x === 'string')
          : [];
        const o = Array.isArray(p.o)
          ? p.o.filter((x): x is string => typeof x === 'string')
          : [];
        setOverrides(w);
        setHidden(new Set(h));
        setOrder(o);
      } else {
        setOverrides({});
        setHidden(new Set());
        setOrder([]);
      }
    } catch {
      setOverrides({});
      setHidden(new Set());
      setOrder([]);
    }
  }, [lsKey]);

  useEffect(() => {
    if (!lsKey || loadedKey.current !== lsKey) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(
          lsKey,
          JSON.stringify({ w: overrides, h: [...hidden], o: order }),
        );
      } catch {
        /* 配额满等情况忽略 */
      }
    }, 250);
    return () => clearTimeout(t);
  }, [lsKey, overrides, hidden, order]);

  // 可见列（保留原始下标，行数据仍按原索引取）
  const cols = useMemo(() => {
    const list = columns.map((c, i) => ({ c, i })).filter((x) => !hidden.has(x.c.name));
    if (!order.length) return list;
    const pos = new Map(order.map((n, k) => [n, k]));
    return [...list].sort((a, b) => {
      const pa = pos.has(a.c.name) ? pos.get(a.c.name)! : 9999;
      const pb = pos.has(b.c.name) ? pos.get(b.c.name)! : 9999;
      return pa - pb;
    });
  }, [columns, hidden, order]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 24,
  });

  // 列宽按内容自适应（采样前 60 行）
  const widths = useMemo(() => {
    const sample = rows.slice(0, 60);
    return columns.map((c, ci) => {
      let max = textWidth(c.name) + 2;
      for (const r of sample) {
        const w = textWidth(cellText(r[ci]));
        if (w > max) max = w;
      }
      return Math.min(MAX_COL, Math.max(MIN_COL, Math.round(max * 6.9 + 20)));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, version]);

  const colWidth = useCallback(
    (name: string, i: number) => overrides[name] ?? widths[i] ?? MIN_COL,
    [overrides, widths],
  );

  const totalWidth = useMemo(
    () => INDEX_WIDTH + cols.reduce((a, x) => a + colWidth(x.c.name, x.i), 0),
    [cols, colWidth],
  );

  // 结束单元格拖选
  useEffect(() => {
    const up = () => {
      dragging.current = false;
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  // 列宽拖拽
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const w = Math.max(MIN_COL, Math.min(900, d.startW + (e.clientX - d.startX)));
      setOverrides((o) => ({ ...o, [d.name]: w }));
    };
    const onUp = () => {
      dragRef.current = null;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const selectedRows = useMemo(() => [...sel].sort((a, b) => a - b), [sel]);

  // 解析 orderBy 成「列名 -> 方向」，避免 includes() 的子串误匹配
  const sortMap = useMemo(() => parseOrderBy(orderBy), [orderBy]);

  // 把选中数同步到状态栏
  const setGridSelCount = useApp((s) => s.setGridSelCount);
  useEffect(() => {
    setGridSelCount(sel.size);
  }, [sel.size, setGridSelCount]);
  useEffect(() => () => setGridSelCount(0), [setGridSelCount]);

  /** 选区归一化（左上 / 右下） */
  const normSel = useMemo(() => {
    if (!cellSel) return null;
    return {
      r1: Math.min(cellSel.r1, cellSel.r2),
      r2: Math.max(cellSel.r1, cellSel.r2),
      c1: Math.min(cellSel.c1, cellSel.c2),
      c2: Math.max(cellSel.c1, cellSel.c2),
    };
  }, [cellSel]);

  const inSel = (r: number, c: number) =>
    !!normSel && r >= normSel.r1 && r <= normSel.r2 && c >= normSel.c1 && c <= normSel.c2;

  /** 复制单元格选区（TSV，含表头可选） */
  const copyCells = useCallback(() => {
    if (!normSel) return false;
    const lines: string[] = [];
    for (let r = normSel.r1; r <= normSel.r2; r++) {
      const cells: string[] = [];
      for (let c = normSel.c1; c <= normSel.c2; c++) {
        cells.push(cellText(rows[r]?.[c]));
      }
      lines.push(cells.join('\t'));
    }
    void copyText(lines.join('\n'));
    return true;
  }, [normSel, rows]);

  /** 移动光标；extend=true 时扩展选区 */
  const moveCursor = (dr: number, dc: number, extend: boolean) => {
    const cur = cursor ?? { r: 0, c: 0 };
    const maxR = rows.length - 1;
    // 用可见列数，否则方向键会移到被隐藏的列上，光标看不见
    const maxC = cols.length - 1;
    if (maxR < 0 || maxC < 0) return;
    const next = {
      r: Math.max(0, Math.min(maxR, cur.r + dr)),
      c: Math.max(0, Math.min(maxC, cur.c + dc)),
    };
    setCursor(next);
    if (extend) {
      const a = cellAnchor.current ?? cur;
      cellAnchor.current = a;
      setCellSel({ r1: a.r, c1: a.c, r2: next.r, c2: next.c });
    } else {
      cellAnchor.current = next;
      setCellSel({ r1: next.r, c1: next.c, r2: next.r, c2: next.c });
    }
    // 行选择跟随光标，保持两套选择一致
    setSel(new Set([next.r]));
    anchorRef.current = next.r;
    virtualizer.scrollToIndex(next.r, { align: 'auto' });
  };

  const copyTsv = useCallback(() => {
    const idx = selectedRows.length ? selectedRows : [];
    if (!idx.length) return;
    const lines = [cols.map((x) => x.c.name).join('\t')];
    for (const i of idx) {
      lines.push(cols.map((x) => cellText(rows[i]?.[x.i])).join('\t'));
    }
    void copyText(lines.join('\n'));
  }, [selectedRows, cols, rows]);

  const copyInsert = useCallback(() => {
    const idx = selectedRows.length ? selectedRows : [];
    // 没有真实表名时生成 INSERT 毫无意义（会写出 INSERT INTO `table_name`）
    if (!idx.length || !tableName) return;
    const q = quote ?? ((s: string) => `\`${s}\``);
    const names = cols.map((x) => q(x.c.name)).join(', ');
    const lines = idx.map((i) => {
      const vals = cols.map((x) => {
        const v = rows[i]?.[x.i];
        if (!v || v.t === 'Null') return 'NULL';
        if (v.t === 'Int' || v.t === 'UInt' || v.t === 'Float') return String(v.v);
        if (v.t === 'Bytes') return `X'${v.v.preview}'`;
        return `'${String(v.v).replace(/'/g, "''")}'`;
      });
      return `INSERT INTO ${q(tableName)} (${names}) VALUES (${vals.join(', ')});`;
    });
    void copyText(lines.join('\n'));
  }, [selectedRows, cols, rows, quote, tableName]);

  /** 值没变就不发 UPDATE，避免误触只读表报错 */
  const commitEdit = (r: number, c: number, text: string, original: CellValue | undefined) => {
    const before = original?.t === 'Null' ? '' : cellText(original);
    if (text === before) return;
    onCommit?.(r, c, text);
  };

  const onRowClick = (i: number, e: React.MouseEvent) => {
    if (e.shiftKey && anchorRef.current !== null) {
      const a = anchorRef.current;
      const [lo, hi] = a < i ? [a, i] : [i, a];
      const next = new Set<number>();
      for (let k = lo; k <= hi; k++) next.add(k);
      setSel(next);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(sel);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      setSel(next);
      anchorRef.current = i;
      return;
    }
    setSel(new Set([i]));
    anchorRef.current = i;
  };

  if (!columns.length) {
    return (
      <div className="grid-empty">
        <Icon name="grid" size={30} />
        <div className="grid-empty-title">没有结果</div>
        <div className="grid-empty-hint">
          按 <kbd>Ctrl</kbd> + <kbd>Enter</kbd> 执行 SQL
        </div>
      </div>
    );
  }

  const items = virtualizer.getVirtualItems();

  /**
   * 粘贴：从 Excel / 其他表格复制的是 TSV，按行/列从当前光标位置填充。
   * 在这里解析可见列顺序，交给数据标签统一预览和提交。
   */
  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!editable || !onPasteCells || !cursor || edit) return;
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    // 末尾空行（Excel 复制常见）去掉
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) return;
    if (cursor.r + lines.length > rows.length || lines.some((line) => cursor.c + line.split('\t').length > cols.length)) {
      toast('粘贴范围超出当前页或可见列，未写入任何数据', 'error');
      return;
    }
    const changes: { row: number; col: number; text: string }[] = [];
    lines.forEach((line, dr) => {
      const cells = line.split('\t');
      cells.forEach((val, dc) => {
        const r = cursor.r + dr;
        const c = cursor.c + dc;
        if (r >= rows.length || c >= cols.length) return;
        const origCol = cols[c]?.i;
        if (origCol === undefined) return;
        changes.push({ row: r, col: origCol, text: val });
      });
    });
    if (changes.length) onPasteCells(changes);
  };

  return (
    <div
      className="grid-scroll"
      ref={parentRef}
      tabIndex={0}
      onPaste={handlePaste}
      onWheel={(e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        setZoom((z) => {
          const next = Math.min(1.6, Math.max(0.8, Math.round((z + (e.deltaY > 0 ? -0.1 : 0.1)) * 10) / 10));
          localStorage.setItem('dbstudio.grid.zoom', String(next));
          return next;
        });
      }}
      onKeyDown={(e) => {
        const mod = e.ctrlKey || e.metaKey;
        if (mod && (e.key === '0')) {
          e.preventDefault();
          setZoom(1);
          localStorage.setItem('dbstudio.grid.zoom', '1');
          return;
        }
        if (mod && e.key.toLowerCase() === 'c') {
          e.preventDefault();
          // 有单元格选区就复制选区，否则复制整行
          if (!copyCells()) copyTsv();
          return;
        }
        if (mod && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          setSel(new Set(rows.map((_, i) => i)));
          if (rows.length && cols.length) {
            setCellSel({ r1: 0, c1: 0, r2: rows.length - 1, c2: cols.length - 1 });
            setCursor({ r: 0, c: 0 });
          }
          return;
        }
        // 方向键导航
        const step: Record<string, [number, number]> = {
          ArrowUp: [-1, 0],
          ArrowDown: [1, 0],
          ArrowLeft: [0, -1],
          ArrowRight: [0, 1],
          Tab: [0, e.shiftKey ? -1 : 1],
        };
        if (step[e.key]) {
          if (e.key === 'Tab' && !cursor) return;
          e.preventDefault();
          const [dr, dc] = step[e.key];
          moveCursor(dr, dc, e.shiftKey && e.key !== 'Tab');
          return;
        }
        if (e.key === 'Home' && cursor) {
          e.preventDefault();
          moveCursor(0, -cursor.c, e.shiftKey);
          return;
        }
        if (e.key === 'End' && cursor) {
          e.preventDefault();
          moveCursor(0, cols.length - 1 - cursor.c, e.shiftKey);
          return;
        }
        if (e.key === 'PageDown') {
          e.preventDefault();
          moveCursor(20, 0, e.shiftKey);
          return;
        }
        if (e.key === 'PageUp') {
          e.preventDefault();
          moveCursor(-20, 0, e.shiftKey);
          return;
        }
        // Enter / F2 进入编辑
        if ((e.key === 'Enter' || e.key === 'F2') && cursor && editable) {
          e.preventDefault();
          const orig = cols[cursor.c]?.i;
          if (orig === undefined) return;
          const v = rows[cursor.r]?.[orig];
          setEdit({
            r: cursor.r,
            c: orig,
            v: v?.t === 'Null' ? '' : cellText(v),
          });
          return;
        }
        if (e.key === 'Delete' && cursor && editable && onDeleteRows) {
          e.preventDefault();
          onDeleteRows([cursor.r]);
        }
      }}
    >
      <div
        className="grid-inner"
        style={{
          width: totalWidth,
          height:
            virtualizer.getTotalSize() +
            ROW_HEIGHT +
            (filterRow ? 24 : 0) +
            (filterMenu && (filterMenu.filters.length > 0 || filterMenu.advCount > 0) ? 27 : 0),
          ['--grid-zoom' as string]: zoom,
        }}
      >
        <div className="grid-header" style={{ width: totalWidth }}>
          <div className="cell idx" style={{ width: INDEX_WIDTH }}>
            #
          </div>
          {cols.map(({ c, i }) => {
            const dir = sortMap.get(c.name);
            const sorted = !!dir;
            const sortedAsc = dir === 'ASC';
            return (
              <div
                key={c.name}
                className={`cell head ${onSort ? 'sortable' : ''} ${
                  dropCol === c.name ? 'drop-target' : ''
                }`}
                style={{ width: colWidth(c.name, i) }}
                onClick={(e) => onSort?.(c.name, e.ctrlKey || e.metaKey || e.shiftKey)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setColMenu({ x: e.clientX, y: e.clientY });
                }}
                draggable
                onDragStart={(e) => {
                  dragCol.current = c.name;
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', c.name);
                }}
                onDragOver={(e) => {
                  if (!dragCol.current || dragCol.current === c.name) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setDropCol(c.name);
                }}
                onDragLeave={() => setDropCol((v) => (v === c.name ? null : v))}
                onDrop={(e) => {
                  e.preventDefault();
                  const from = dragCol.current;
                  dragCol.current = null;
                  setDropCol(null);
                  if (!from || from === c.name) return;
                  // 以当前可见顺序为基准重排
                  const base = order.length ? [...order] : cols.map((x) => x.c.name);
                  for (const n of columns.map((x) => x.name)) {
                    if (!base.includes(n)) base.push(n);
                  }
                  const fi = base.indexOf(from);
                  const ti = base.indexOf(c.name);
                  if (fi < 0 || ti < 0) return;
                  base.splice(fi, 1);
                  base.splice(ti, 0, from);
                  setOrder(base);
                }}
                onDragEnd={() => {
                  dragCol.current = null;
                  setDropCol(null);
                }}
                title={`${c.name} : ${c.type_name}${c.nullable ? '' : ' NOT NULL'}\n点击排序 · Ctrl+点击多列排序 · 拖动换列序 · 右键显示/隐藏`}
              >
                <span className="col-name">
                  {c.name}
                  {sorted && (
                    <span className="sort-mark">{sortedAsc ? '▲' : '▼'}</span>
                  )}
                  {filterMenu && (
                    <span
                      className={`col-funnel ${
                        filterMenu.filters.some((f) => f.column === c.name) ? 'on' : ''
                      }`}
                      title="筛选"
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        setFMenu({ x: r.left, y: r.bottom + 2, col: c });
                      }}
                    >
                      <Icon name="filter" size={10} />
                    </span>
                  )}
                </span>
                {/* Navicat 17 表头第二行显示列类型 */}
                <span className="col-type">{c.type_name}</span>
                <span
                  className="col-resizer"
                  title="拖动调整列宽 / 双击自适应"
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setOverrides((o) => {
                      const n = { ...o };
                      delete n[c.name];
                      return n;
                    });
                  }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dragRef.current = {
                      name: c.name,
                      startX: e.clientX,
                      startW: colWidth(c.name, i),
                    };
                    document.body.style.cursor = 'col-resize';
                  }}
                />
              </div>
            );
          })}
        </div>

        {filterRow && (
          <div className="grid-filterrow" style={{ width: totalWidth }}>
            <div
              className="cell idx"
              style={{ width: INDEX_WIDTH }}
              title="列筛选：支持 abc / >100 / <=9 / !=x / NULL / !NULL，回车应用"
            >
              <Icon name="filter" size={11} />
            </div>
            {cols.map(({ c, i }) => (
              <div
                key={c.name}
                className="cell filter-cell"
                style={{ width: colWidth(c.name, i) }}
              >
                <input
                  value={filterRow.values[c.name] ?? ''}
                  placeholder=""
                  title={`${c.name} 筛选：支持 abc / >100 / <=9 / !=x / NULL / !NULL`}
                  onChange={(e) => filterRow.onChange(c.name, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') filterRow.onApply();
                    if (e.key === 'Escape') filterRow.onChange(c.name, '');
                  }}
                />
              </div>
            ))}
          </div>
        )}

        {filterMenu &&
          (filterMenu.filters.length > 0 || filterMenu.advCount > 0) && (
            <div className="filter-chips" style={{ width: totalWidth }}>
              <span className="fc-label">
                <Icon name="filter" size={11} /> 筛选
              </span>
              {filterMenu.filters.map((f) => (
                <span key={f.column} className="fc-chip" title={describeFilter(f)}>
                  {describeFilter(f)}
                  <button
                    type="button"
                    className="fc-x"
                    title="移除该条件"
                    onClick={() => filterMenu.onRemove(f.column)}
                  >
                    <Icon name="close" size={9} />
                  </button>
                </span>
              ))}
              {filterMenu.advCount > 0 && (
                <span className="fc-chip fc-adv" title="高级筛选（AND / OR 嵌套）">
                  嵌套条件组（{filterMenu.advCount} 个条件）
                  <button
                    type="button"
                    className="fc-edit"
                    title="编辑高级筛选"
                    onClick={filterMenu.onOpenAdvanced}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="fc-x"
                    title="移除高级筛选"
                    onClick={filterMenu.onClearAdvanced}
                  >
                    <Icon name="close" size={9} />
                  </button>
                </span>
              )}
              <button
                type="button"
                className="fc-clear"
                onClick={() => {
                  filterMenu.onClearAll();
                  filterMenu.onClearAdvanced();
                }}
              >
                全部清除
              </button>
            </div>
          )}

        <div style={{ position: 'relative', height: virtualizer.getTotalSize() }}>
          {items.map((vi) => {
            const row = rows[vi.index];
            const isSel = sel.has(vi.index);
            return (
              <div
                key={vi.key}
                className={`grid-row ${vi.index % 2 ? 'odd' : ''} ${isSel ? 'sel' : ''}`}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: totalWidth,
                  height: ROW_HEIGHT,
                  transform: `translateY(${vi.start}px)`,
                }}
                onClick={(e) => onRowClick(vi.index, e)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (!sel.has(vi.index)) {
                    setSel(new Set([vi.index]));
                    anchorRef.current = vi.index;
                  }
                  setMenu({ x: e.clientX, y: e.clientY, row: vi.index });
                }}
              >
                <div
                  className={`cell idx ${cursor?.r === vi.index ? 'cursor-row' : ''}`}
                  style={{ width: INDEX_WIDTH }}
                  title="点击选中整行"
                  onClick={(e) => {
                    e.stopPropagation();
                    // Shift / Ctrl 都交给 onRowClick 统一处理，
                    // 否则行号列和行体的多选行为会不一致
                    if (e.shiftKey || e.ctrlKey || e.metaKey) {
                      onRowClick(vi.index, e);
                    } else {
                      setSel(new Set([vi.index]));
                      anchorRef.current = vi.index;
                      setCursor({ r: vi.index, c: cursor?.c ?? 0 });
                      setCellSel(null);
                    }
                    parentRef.current?.focus();
                  }}
                >
                  {vi.index + 1}
                </div>
                {cols.map(({ c, i: ci }, vc) => {
                  const v = row?.[ci];
                  const editing = edit && edit.r === vi.index && edit.c === ci;
                  const cls =
                    v?.t === 'Null'
                      ? 'cell null'
                      : v?.t === 'Bytes'
                        ? 'cell blob'
                        : v?.t === 'Int' || v?.t === 'UInt' || v?.t === 'Float'
                          ? 'cell num'
                          : 'cell';
                  if (editing) {
                    return (
                      <div
                        key={c.name}
                        className="cell editing"
                        style={{ width: colWidth(c.name, ci) }}
                      >
                        <input
                          autoFocus
                          value={edit.v}
                          onChange={(e) => setEdit({ ...edit, v: e.target.value })}
                          onBlur={() => {
                            commitEdit(vi.index, ci, edit.v, v);
                            setEdit(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              commitEdit(vi.index, ci, edit.v, v);
                              setEdit(null);
                            } else if (e.key === 'Escape') {
                              setEdit(null);
                            }
                          }}
                        />
                      </div>
                    );
                  }
                  const isCursor = cursor?.r === vi.index && cursor?.c === vc;
                  const isInSel = inSel(vi.index, vc);
                  return (
                    <div
                      key={c.name}
                      className={`${cls}${isCursor ? ' cursor' : ''}${isInSel ? ' in-sel' : ''}`}
                      style={{ width: colWidth(c.name, ci) }}
                      title={(() => {
                        const t = cellText(v);
                        return t.length > 200 ? `${t.slice(0, 200)}…` : t;
                      })()}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        setCursor({ r: vi.index, c: vc });
                        if (e.shiftKey && cellAnchor.current) {
                          const a = cellAnchor.current;
                          setCellSel({ r1: a.r, c1: a.c, r2: vi.index, c2: vc });
                        } else {
                          cellAnchor.current = { r: vi.index, c: vc };
                          setCellSel({ r1: vi.index, c1: vc, r2: vi.index, c2: vc });
                          dragging.current = true;
                        }
                        setSel(new Set([vi.index]));
                        anchorRef.current = vi.index;
                        parentRef.current?.focus();
                      }}
                      onMouseEnter={() => {
                        if (!dragging.current || !cellAnchor.current) return;
                        const a = cellAnchor.current;
                        setCellSel({ r1: a.r, c1: a.c, r2: vi.index, c2: vc });
                        setCursor({ r: vi.index, c: vc });
                      }}
                      onDoubleClick={() => {
                        if (editable) {
                          setEdit({ r: vi.index, c: ci, v: v?.t === 'Null' ? '' : cellText(v) });
                        } else {
                          setViewer({ col: c, value: v });
                        }
                      }}
                    >
                      {cellText(v)}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {colMenu && (
        <>
          <div
            className="menu-mask"
            onClick={() => setColMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setColMenu(null);
            }}
          />
          <div
            className="ctx-menu col-menu"
            style={clampMenu(colMenu.x, colMenu.y, 260, 420)}
          >
            <div className="ctx-title">显示列（{cols.length}/{columns.length}）</div>
            <div className="col-menu-list">
              {columns.map((c) => (
                <label key={c.name} className="col-menu-item">
                  <input
                    type="checkbox"
                    checked={!hidden.has(c.name)}
                    onChange={(e) => {
                      const next = new Set(hidden);
                      if (e.target.checked) next.delete(c.name);
                      else if (next.size < columns.length - 1) next.add(c.name);
                      setHidden(next);
                    }}
                  />
                  <span className="col-menu-name">{c.name}</span>
                  <span className="col-menu-type">{c.type_name}</span>
                </label>
              ))}
            </div>
            <div className="sep" />
            <div
              onClick={() => {
                setHidden(new Set());
                setColMenu(null);
              }}
            >
              显示全部
            </div>
            <div
              onClick={() => {
                setOverrides({});
                setColMenu(null);
              }}
            >
              列宽自适应
            </div>
          </div>
        </>
      )}

      {fMenu && filterMenu && (
        <FilterMenu
          column={fMenu.col}
          x={fMenu.x}
          y={fMenu.y}
          current={filterMenu.filters.find((f) => f.column === fMenu.col.name) ?? null}
          sortDir={sortMap.get(fMenu.col.name) ?? null}
          sessionId={filterMenu.sessionId}
          db={filterMenu.db}
          table={filterMenu.table}
          onApply={(f) => {
            filterMenu.onApply(fMenu.col.name, f);
            setFMenu(null);
          }}
          onSort={(dir) => {
            filterMenu.onSort(fMenu.col.name, dir);
            setFMenu(null);
          }}
          onClearSort={() => {
            filterMenu.onClearSort(fMenu.col.name);
            setFMenu(null);
          }}
          onClose={() => setFMenu(null)}
        />
      )}

      {viewer && (
        <div className="dialog-overlay" onMouseDown={() => setViewer(null)}>
          <div className="dialog cell-viewer" ref={viewerRef} onMouseDown={(e) => e.stopPropagation()}>
            <div className="dialog-header">
              <span>
                {viewer.col.name}
                <span className="viewer-type">{viewer.col.type_name}</span>
              </span>
              <button className="icon-btn" onClick={() => setViewer(null)}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <div className="viewer-meta">
              <span>
                {viewer.value?.t === 'Null'
                  ? 'NULL'
                  : `长度 ${cellText(viewer.value).length} 字符`}
              </span>
              <label className="viewer-wrap">
                <input
                  type="checkbox"
                  checked={wrap}
                  onChange={(e) => setWrap(e.target.checked)}
                />
                自动换行
              </label>
            </div>
            <textarea
              className={`viewer-body ${wrap ? 'wrap' : ''}`}
              readOnly
              value={viewer.value?.t === 'Null' ? '' : cellText(viewer.value)}
              spellCheck={false}
            />
            <div className="dialog-footer">
              <span className="spacer" />
              <button
                onClick={() => {
                  void copyText(cellText(viewer.value));
                }}
              >
                复制
              </button>
              <button className="primary" onClick={() => setViewer(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {menu && (
        <>
          <div
            className="menu-mask"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />
          <div className="ctx-menu" style={clampMenu(menu.x, menu.y, 180, 260)}>
            <div
              onClick={() => {
                copyTsv();
                setMenu(null);
              }}
            >
              复制（{selectedRows.length} 行）
            </div>
            <div
              className={tableName ? '' : 'disabled'}
              title={tableName ? '' : '查询结果没有关联表，无法生成 INSERT'}
              onClick={() => {
                if (!tableName) return;
                copyInsert();
                setMenu(null);
              }}
            >
              复制为 INSERT
            </div>
            <div
              onClick={() => {
                const idx = selectedRows.length ? selectedRows : [menu.row];
                // 标准 CSV 转义：含逗号/引号/换行的字段要包引号，内部引号翻倍
                const esc = (t: string) =>
                  /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
                const lines = [cols.map((x) => esc(x.c.name)).join(',')];
                for (const i of idx) {
                  lines.push(cols.map((x) => esc(cellText(rows[i]?.[x.i]))).join(','));
                }
                void copyText(lines.join('\n'));
                setMenu(null);
              }}
            >
              复制为 CSV
            </div>
            <div
              onClick={() => {
                const r = selectedRows.length ? selectedRows[0] : menu.row;
                const c = cursor?.c ?? 0;
                const col = cols[c]?.c;
                if (!col) return;
                setViewer({ col, value: rows[r]?.[cols[c].i] });
                setMenu(null);
              }}
            >
              查看单元格内容
            </div>
            {editable && (
              <>
                <div className="sep" />
                <div
                  className="danger"
                  onClick={() => {
                    const idx = selectedRows.length ? selectedRows : [menu.row];
                    setMenu(null);
                    void (async () => {
                      if (confirmDelete) {
                        const ok = await confirmDialog({
                          title: '删除行',
                          message: `确定删除选中的 ${idx.length} 行？此操作不可恢复。`,
                          danger: true,
                          okText: '删除',
                        });
                        if (!ok) return;
                      }
                      if (onDeleteRows) onDeleteRows(idx);
                      else onDeleteRow?.(idx[0]);
                    })();
                  }}
                >
                  删除选中行
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
