import { useEffect, useMemo, useRef, useState } from 'react';

import { buildSeries, colorOf, niceTicks, pieSlices, shortNum, valueRange } from '../lib/chart';
import type { Agg, ChartConfig, ChartKind } from '../lib/chart';
import type { CellValue, ColumnMeta } from '../lib/types';
import { Icon } from './Icon';

const M = { top: 16, right: 20, bottom: 64, left: 64 };

interface Props {
  columns: ColumnMeta[];
  rows: CellValue[][];
  onClose: () => void;
}

export function ChartView({ columns, rows, onClose }: Props) {
  const names = useMemo(() => columns.map((c) => c.name), [columns]);
  const numeric = useMemo(
    () =>
      columns
        .filter((c) => /int|decimal|numeric|float|double|real|number/i.test(c.type_name))
        .map((c) => c.name),
    [columns],
  );

  const [cfg, setCfg] = useState<ChartConfig>(() => ({
    kind: 'bar',
    x: names[0] ?? '',
    ys: numeric.length ? [numeric[0]] : names[1] ? [names[1]] : [],
    agg: 'sum',
  }));

  // 列在结果返回前是空的；等列就绪后补齐默认配置，
  // 否则 cfg.x / cfg.ys 会永远停在空串上（图表一直显示「无法出图」）
  useEffect(() => {
    if (!names.length) return;
    setCfg((c) => {
      const xOk = names.includes(c.x);
      const ysOk = c.ys.length > 0 && c.ys.every((y) => names.includes(y));
      if (xOk && ysOk) return c;
      const fallbackY = numeric.length ? [numeric[0]] : names[1] ? [names[1]] : [];
      return {
        ...c,
        x: xOk ? c.x : names[0],
        ys: ysOk ? c.ys : fallbackY,
      };
    });
  }, [names, numeric]);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 900, h: 420 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const series = useMemo(() => buildSeries(names, rows, cfg), [names, rows, cfg]);
  const hasData = series.some((s) => s.points.length > 0);

  const exportSvg = () => {
    const svg = wrapRef.current?.querySelector('svg');
    if (!svg) return;
    const text = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([text], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chart-${cfg.kind}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="chart-pane">
      <div className="chart-toolbar">
        <div className="chart-kinds">
          {(
            [
              ['bar', '柱状图'],
              ['line', '折线图'],
              ['area', '面积图'],
              ['pie', '饼图'],
            ] as [ChartKind, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              className={cfg.kind === k ? 'active' : ''}
              onClick={() => setCfg({ ...cfg, kind: k })}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="toolbar-sep" />

        <label className="chart-field">
          X 轴
          <select value={cfg.x} onChange={(e) => setCfg({ ...cfg, x: e.target.value })}>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>

        <label className="chart-field">
          Y 轴
          <select
            value={cfg.ys[0] ?? ''}
            onChange={(e) => setCfg({ ...cfg, ys: [e.target.value] })}
          >
            <option value="">—</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>

        <label className="chart-field">
          聚合
          <select
            value={cfg.agg}
            onChange={(e) => setCfg({ ...cfg, agg: e.target.value as Agg })}
          >
            <option value="none">不聚合</option>
            <option value="sum">求和</option>
            <option value="avg">平均</option>
            <option value="count">计数</option>
            <option value="min">最小</option>
            <option value="max">最大</option>
          </select>
        </label>

        <div className="spacer" />
        <button onClick={exportSvg} title="导出 SVG">
          <Icon name="download" /> SVG
        </button>
        <button onClick={onClose} title="关闭图表">
          <Icon name="close" /> 关闭
        </button>
      </div>

      <div className="chart-canvas" ref={wrapRef}>
        {!hasData ? (
          <div className="empty-hint">
            当前结果集无法出图：请选择数值型的 Y 轴列，或换一个 X 轴。
          </div>
        ) : cfg.kind === 'pie' ? (
          <PieChart series={series} w={size.w} h={size.h} />
        ) : (
          <CartesianChart series={series} w={size.w} h={size.h} kind={cfg.kind} />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 直角坐标

function CartesianChart({
  series,
  w,
  h,
  kind,
}: {
  series: ReturnType<typeof buildSeries>;
  w: number;
  h: number;
  kind: ChartKind;
}) {
  const iw = Math.max(80, w - M.left - M.right);
  const ih = Math.max(60, h - M.top - M.bottom);
  const { min, max } = valueRange(series);
  const ticks = niceTicks(min, max, 5);
  const yMin = Math.min(min, ticks[0]);
  const yMax = Math.max(max, ticks[ticks.length - 1]);
  const yOf = (v: number) => M.top + ih - ((v - yMin) / (yMax - yMin || 1)) * ih;

  const labels = series[0]?.points.map((p) => p.label) ?? [];
  const n = labels.length || 1;
  const bandW = iw / n;
  const groupW = bandW * 0.7;
  const barW = groupW / Math.max(1, series.length);

  // X 轴标签太密时旋转
  const rotate = n > 12 || labels.some((l) => l.length > 8);

  return (
    <svg width={w} height={h} className="chart-svg">
      {/* 网格 + Y 轴刻度 */}
      {ticks.map((t, i) => {
        const y = yOf(t);
        return (
          <g key={i}>
            <line
              x1={M.left}
              x2={M.left + iw}
              y1={y}
              y2={y}
              className={t === 0 ? 'chart-axis' : 'chart-grid'}
            />
            <text x={M.left - 8} y={y + 4} className="chart-tick" textAnchor="end">
              {shortNum(t)}
            </text>
          </g>
        );
      })}

      {/* 柱状图 */}
      {kind === 'bar' &&
        series.map((s, si) =>
          s.points.map((p, pi) => {
            const x = M.left + pi * bandW + (bandW - groupW) / 2 + si * barW;
            const y0 = yOf(0);
            const y1 = yOf(p.value);
            const top = Math.min(y0, y1);
            const height = Math.abs(y1 - y0);
            return (
              <rect
                key={`${si}-${pi}`}
                x={x}
                y={top}
                width={Math.max(1, barW - 1)}
                height={Math.max(1, height)}
                fill={colorOf(si)}
                opacity={0.85}
              >
                <title>{`${s.name} · ${p.label}: ${p.value}`}</title>
              </rect>
            );
          }),
        )}

      {/* 折线 / 面积 */}
      {(kind === 'line' || kind === 'area') &&
        series.map((s, si) => {
          const pts = s.points.map((p, pi) => {
            const x = M.left + pi * bandW + bandW / 2;
            return [x, yOf(p.value)] as const;
          });
          const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
          const areaD =
            pts.length > 0
              ? `${d} L${pts[pts.length - 1][0]},${yOf(0)} L${pts[0][0]},${yOf(0)} Z`
              : '';
          return (
            <g key={si}>
              {kind === 'area' && <path d={areaD} fill={colorOf(si)} opacity={0.18} />}
              <path d={d} fill="none" stroke={colorOf(si)} strokeWidth={2} />
              {pts.map(([x, y], i) => (
                <circle key={i} cx={x} cy={y} r={2.5} fill={colorOf(si)}>
                  <title>{`${s.name} · ${s.points[i].label}: ${s.points[i].value}`}</title>
                </circle>
              ))}
            </g>
          );
        })}

      {/* X 轴标签：数量多时按间隔显示，否则 60 个标签会挤成一团黑块 */}
      {(() => {
        // 每个标签至少需要的宽度（旋转后可以窄一点）
        const minGap = rotate ? 22 : 34;
        const maxLabels = Math.max(2, Math.floor(iw / minGap));
        const step = Math.max(1, Math.ceil(n / maxLabels));
        return labels.map((l, i) => {
          if (i % step !== 0) return null;
          const x = M.left + i * bandW + bandW / 2;
          const y = M.top + ih + 14;
          return rotate ? (
            <text
              key={i}
              x={x}
              y={y}
              className="chart-tick"
              textAnchor="end"
              transform={`rotate(-35 ${x} ${y})`}
            >
              {l.length > 14 ? `${l.slice(0, 14)}…` : l}
            </text>
          ) : (
            <text key={i} x={x} y={y} className="chart-tick" textAnchor="middle">
              {l.length > 14 ? `${l.slice(0, 14)}…` : l}
            </text>
          );
        });
      })()}

      {/* 图例 */}
      {series.length > 1 &&
        series.map((s, si) => (
          <g key={si} transform={`translate(${M.left + si * 120}, ${h - 16})`}>
            <rect width={10} height={10} y={-9} rx={2} fill={colorOf(si)} />
            <text x={15} y={0} className="chart-tick">
              {s.name}
            </text>
          </g>
        ))}
    </svg>
  );
}

// ---------------------------------------------------------------- 饼图

function PieChart({
  series,
  w,
  h,
}: {
  series: ReturnType<typeof buildSeries>;
  w: number;
  h: number;
}) {
  const slices = pieSlices(series);
  const cx = Math.min(w * 0.38, 260);
  const cy = h / 2;
  const r = Math.max(40, Math.min(cx - 40, cy - 40, 160));

  let angle = -Math.PI / 2;
  const arcs = slices.map((s, i) => {
    const sweep = s.pct * Math.PI * 2;
    const x1 = cx + r * Math.cos(angle);
    const y1 = cy + r * Math.sin(angle);
    const x2 = cx + r * Math.cos(angle + sweep);
    const y2 = cy + r * Math.sin(angle + sweep);
    const large = sweep > Math.PI ? 1 : 0;
    const d =
      slices.length === 1
        ? `M${cx - r},${cy} a${r},${r} 0 1,0 ${r * 2},0 a${r},${r} 0 1,0 ${-r * 2},0`
        : `M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large},1 ${x2},${y2} Z`;
    angle += sweep;
    return { d, color: colorOf(i), label: s.label, value: s.value, pct: s.pct };
  });

  return (
    <svg width={w} height={h} className="chart-svg">
      {arcs.map((a, i) => (
        <path key={i} d={a.d} fill={a.color} opacity={0.9}>
          <title>{`${a.label}: ${a.value} (${(a.pct * 100).toFixed(1)}%)`}</title>
        </path>
      ))}
      {/* 图例 */}
      {arcs.slice(0, 16).map((a, i) => (
        <g key={i} transform={`translate(${cx + r + 40}, ${40 + i * 20})`}>
          <rect width={10} height={10} y={-9} rx={2} fill={a.color} />
          <text x={15} y={0} className="chart-tick">
            {a.label.length > 16 ? `${a.label.slice(0, 16)}…` : a.label}
            {`  ${(a.pct * 100).toFixed(1)}%`}
          </text>
        </g>
      ))}
    </svg>
  );
}
