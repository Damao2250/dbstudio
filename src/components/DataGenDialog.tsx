import { useEffect, useMemo, useRef, useState } from 'react';
import { datagenInsert, datagenKinds, datagenPreview, datagenSuggest } from '../lib/api';
import type { ColumnGen, GenKind, GenSpec } from '../lib/types';
import { toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';

interface Props {
  sessionId: string;
  db: string;
  table: string;
  columns: { name: string; type_name: string }[];
  onClose: () => void;
  onDone?: () => void;
}

/** 需要额外参数的生成器 */
const NEEDS_ARGS: GenKind[] = ['enum', 'regex', 'foreign_key', 'fixed'];
/** 需要 min/max 的生成器 */
const NEEDS_RANGE: GenKind[] = ['integer', 'decimal', 'date_time', 'sequence'];

export function DataGenDialog({ sessionId, db, table, columns, onClose, onDone }: Props) {
  const ref = useDialogKeys(onClose);

  const [kinds, setKinds] = useState<[string, string][]>([]);
  const [gens, setGens] = useState<ColumnGen[]>([]);
  const [rows, setRows] = useState(100);
  const [seed, setSeed] = useState(1);
  const [preview, setPreview] = useState<string[][]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // 初始化：拉生成器清单 + 按列类型推荐
  //
  // 只在「目标表变了」时初始化一次。不能把 `columns` 放进依赖：
  // 父组件传的是 `columnsByTable[...] ?? []`，每次渲染都是新的数组身份，
  // 一旦父组件重渲染（store 任何更新都会），这里就会把用户已经调好的
  // 生成器配置全部冲掉。
  const initKey = `${sessionId}|${db}|${table}`;
  const initedRef = useRef('');
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  useEffect(() => {
    // 列还没加载完（对象树里表没展开过）时不要初始化：
    // 否则 gens 会是空数组，之后列加载了也不会重来，表格永远是空的。
    if (!columnsRef.current.length) return;
    if (initedRef.current === initKey) return;
    let alive = true;
    (async () => {
      try {
        const [ks, sug] = await Promise.all([
          datagenKinds(),
          datagenSuggest(sessionId, db, table).catch(() => [] as [string, string][]),
        ]);
        if (!alive) return;
        // 标记必须放在异步成功之后。
        // 如果提前标记，StrictMode 的双挂载会这样翻车：
        //   mount → 标记 + 启动异步 → unmount（alive=false）→ mount（已标记，直接 return）
        // 于是第一次的异步结果被丢弃，第二次又不跑，gens 永远是空。
        initedRef.current = initKey;
        setKinds(ks);
        const map = new Map(sug);
        setGens(
          columnsRef.current.map((c) => ({
            column: c.name,
            kind: (map.get(c.name) as GenKind) ?? 'text',
            args: [],
            min: null,
            max: null,
            nullRatio: 0,
            textLen: null,
          })),
        );
      } catch (e) {
        if (alive) setErr(String(e));
      }
    })();
    return () => {
      alive = false;
    };
    // columns.length 参与依赖：列从 0 变成非 0 时要重新初始化
  }, [initKey, sessionId, db, table, columns.length]);

  const spec: GenSpec = useMemo(
    () => ({ rows, columns: gens, seed }),
    [rows, gens, seed],
  );

  function patch(i: number, p: Partial<ColumnGen>) {
    setGens((prev) => prev.map((g, idx) => (idx === i ? { ...g, ...p } : g)));
  }

  async function doPreview() {
    setBusy(true);
    setErr('');
    try {
      setPreview(await datagenPreview({ ...spec, rows: Math.min(rows, 50) }));
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doInsert() {
    if (rows <= 0) {
      setErr('行数必须大于 0');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const n = await datagenInsert(sessionId, db, table, spec);
      toast(`已生成 ${n} 行`, 'success');
      onDone?.();
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide" ref={ref} role="dialog" aria-label="数据生成器">
        <div className="dialog-header">
          <span>
            <Icon name="sparkles" /> 数据生成器 · {db}.{table}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="x" />
          </button>
        </div>

        <div className="dialog-body datagen-bd">
          <div className="datagen-top">
            <label>
              生成行数
              <input
                type="number"
                min={1}
                max={1000000}
                value={rows}
                onChange={(e) => setRows(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
            <label>
              随机种子
              <input
                type="number"
                value={seed}
                onChange={(e) => setSeed(Number(e.target.value) || 1)}
                title="相同种子生成相同数据，便于复现"
              />
            </label>
            <button className="btn" onClick={doPreview} disabled={busy || gens.length === 0}>
              <Icon name="eye" /> 预览 50 行
            </button>
          </div>

          <div className="datagen-cols">
            <div className="datagen-row datagen-head">
              <span>列名</span>
              <span>生成器</span>
              <span>参数</span>
              <span title="空值比例 0~1">空值率</span>
            </div>
            {gens.map((g, i) => (
              <div className="datagen-row" key={g.column}>
                <span className="datagen-col" title={columns[i]?.type_name}>
                  {g.column}
                  <em>{columns[i]?.type_name}</em>
                </span>
                <select
                  value={g.kind}
                  onChange={(e) => patch(i, { kind: e.target.value as GenKind })}
                >
                  {kinds.map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
                <span className="datagen-args">
                  {NEEDS_ARGS.includes(g.kind) && (
                    <input
                      placeholder={
                        g.kind === 'regex'
                          ? String.raw`如 \d{4}-[A-Z]{2}`
                          : g.kind === 'fixed'
                            ? '固定值'
                            : '候选值，逗号分隔'
                      }
                      value={(g.args ?? []).join(',')}
                      onChange={(e) =>
                        patch(i, {
                          args: e.target.value
                            .split(',')
                            .map((x) => x.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  )}
                  {NEEDS_RANGE.includes(g.kind) && (
                    <>
                      <input
                        className="num"
                        placeholder="最小"
                        value={g.min ?? ''}
                        onChange={(e) =>
                          patch(i, { min: e.target.value === '' ? null : Number(e.target.value) })
                        }
                      />
                      <input
                        className="num"
                        placeholder="最大"
                        value={g.max ?? ''}
                        onChange={(e) =>
                          patch(i, { max: e.target.value === '' ? null : Number(e.target.value) })
                        }
                      />
                    </>
                  )}
                  {g.kind === 'text' && (
                    <input
                      className="num"
                      placeholder="长度"
                      value={g.textLen ?? ''}
                      onChange={(e) =>
                        patch(i, {
                          textLen: e.target.value === '' ? null : Number(e.target.value),
                        })
                      }
                    />
                  )}
                  {!NEEDS_ARGS.includes(g.kind) &&
                    !NEEDS_RANGE.includes(g.kind) &&
                    g.kind !== 'text' && <span className="dim">—</span>}
                </span>
                <input
                  className="num"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={g.nullRatio ?? 0}
                  onChange={(e) => patch(i, { nullRatio: Number(e.target.value) || 0 })}
                />
              </div>
            ))}
          </div>

          {preview.length > 0 && (
            <div className="datagen-preview">
              <div className="datagen-preview-hd">预览（前 {preview.length} 行）</div>
              <div className="datagen-preview-scroll">
                <table>
                  <thead>
                    <tr>
                      {gens.map((g) => (
                        <th key={g.column}>{g.column}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((line, i) => (
                      <tr key={i}>
                        {line.map((v, j) => (
                          <td key={j} title={v}>
                            {v === '' ? <span className="dim">NULL</span> : v}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {err && <div className="dialog-msg">{err}</div>}
        </div>

        <div className="dialog-footer">
          <span className="dim">将向 {db}.{table} 插入 {rows} 行</span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={doInsert} disabled={busy || gens.length === 0}>
            {busy ? '生成中…' : '生成并插入'}
          </button>
        </div>
      </div>
    </div>
  );
}
