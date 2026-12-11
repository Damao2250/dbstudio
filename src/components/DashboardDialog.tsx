import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  dashboardAutoArrange,
  dashboardDelete,
  dashboardDuplicate,
  dashboardList,
  dashboardPalettes,
  dashboardRunWidget,
  dashboardSave,
  dashboardWidgetKinds,
} from '../lib/api';
import { buildSeries, pieSlices, shortNum, toNumber, type Series } from '../lib/chart';
import type { CellValue, Dashboard, DashboardControl, Widget, WidgetKind } from '../lib/types';
import { confirmDialog, toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { useApp } from '../store/app';
import { Icon } from './Icon';

const COLS = 12;
const CELL_W = 88;
const CELL_H = 56;

/** 每张卡片的数据 */
interface WidgetData {
  columns: string[];
  rows: CellValue[][];
  error: string;
  loading: boolean;
}

function emptyData(): WidgetData {
  return { columns: [], rows: [], error: '', loading: false };
}

/** 把仪表板控件的值替换进 SQL 里的 `:name` 占位符。 */
function applyControls(sql: string, values: Record<string, string>): string {
  let out = sql;
  for (const [name, value] of Object.entries(values)) {
    const lit = /^-?\d+(\.\d+)?$/.test(value)
      ? value
      : `'${value.replace(/'/g, "''")}'`;
    // 只替换完整参数名：`:id` 不能把 `:ids` 也改掉。
    const re = new RegExp(
      `(^|[^A-Za-z0-9_]):${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`,
      'g',
    );
    out = out.replace(re, (_m, prefix: string) => prefix + lit);
  }
  return out;
}

/** 把两列数据（标签 + 数值）转成 Series */
function toSeries(d: WidgetData): Series[] {
  if (d.columns.length < 2 || d.rows.length === 0) return [];
  return buildSeries(d.columns, d.rows, {
    kind: 'bar',
    x: d.columns[0],
    ys: d.columns.slice(1, 4),
    agg: 'none',
  });
}

/** 把日期标签按用户格式渲染；解析失败时原样返回。 */
function formatDateLabel(label: string, fmt?: string): string {
  if (!fmt) return label;
  const d = new Date(label);
  if (Number.isNaN(d.getTime())) return label;
  const p = (n: number) => String(n).padStart(2, '0');
  return fmt
    .replace(/%Y/g, String(d.getFullYear()))
    .replace(/%m/g, p(d.getMonth() + 1))
    .replace(/%d/g, p(d.getDate()))
    .replace(/%H/g, p(d.getHours()))
    .replace(/%M/g, p(d.getMinutes()))
    .replace(/%S/g, p(d.getSeconds()));
}

/** 纯 SVG 图表（复用 chart.ts 的整形逻辑） */
function MiniChart({
  kind,
  series,
  colors,
  w,
  h,
  dateFormat,
  showGrid = true,
}: {
  kind: WidgetKind;
  series: Series[];
  colors: string[];
  w: number;
  h: number;
  dateFormat?: string;
  showGrid?: boolean;
}) {
  if (series.length === 0) {
    return <div className="bi-empty">没有数据</div>;
  }

  const labels = series[0].points.map((p) => formatDateLabel(p.label, dateFormat));
  const all = series.flatMap((s) => s.points.map((p) => p.value));
  const max = Math.max(1, ...all);
  const min = Math.min(0, ...all);
  const span = max - min || 1;
  const padL = 34;
  const padB = 18;
  const padT = 8;
  const padR = 8;
  const iw = Math.max(20, w - padL - padR);
  const ih = Math.max(20, h - padT - padB);

  const yOf = (v: number) => padT + ih - ((v - min) / span) * ih;

  // 饼图 / 环形图
  if (kind === 'pie' || kind === 'donut') {
    const slices = pieSlices([series[0]]);
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) / 2 - 10;
    const inner = kind === 'donut' ? r * 0.55 : 0;
    // 只有一个分类时，弧的起点和终点重合，SVG 规范规定这种弧不渲染 ——
    // 必须单独画一个整圆，否则「饼图只有一个值」会显示成空白。
    if (slices.length === 1) {
      return (
        <svg width={w} height={h} className="bi-svg">
          <circle cx={cx} cy={cy} r={r} fill={colors[0]} opacity={0.88}>
            <title>
              {slices[0].label}: {slices[0].value} (100%)
            </title>
          </circle>
          {inner > 0 && <circle cx={cx} cy={cy} r={inner} fill="var(--bg)" />}
        </svg>
      );
    }

    let acc = -Math.PI / 2;
    return (
      <svg width={w} height={h} className="bi-svg">
        {slices.map((s, i) => {
          const ang = (s.pct / 100) * Math.PI * 2;
          const x1 = cx + r * Math.cos(acc);
          const y1 = cy + r * Math.sin(acc);
          const x2 = cx + r * Math.cos(acc + ang);
          const y2 = cy + r * Math.sin(acc + ang);
          const large = ang > Math.PI ? 1 : 0;
          const d =
            inner > 0
              ? `M ${cx + inner * Math.cos(acc)} ${cy + inner * Math.sin(acc)} ` +
                `L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} ` +
                `L ${cx + inner * Math.cos(acc + ang)} ${cy + inner * Math.sin(acc + ang)} ` +
                `A ${inner} ${inner} 0 ${large} 0 ${cx + inner * Math.cos(acc)} ${cy + inner * Math.sin(acc)} Z`
              : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
          acc += ang;
          return (
            <path key={i} d={d} fill={colors[i % colors.length]} opacity={0.88}>
              <title>
                {s.label}: {s.value} ({s.pct.toFixed(1)}%)
              </title>
            </path>
          );
        })}
      </svg>
    );
  }

  // 表格
  if (kind === 'table') {
    return (
      <div className="bi-table">
        <table>
          <thead>
            <tr>
              {series.map((s) => (
                <th key={s.name}>{s.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.slice(0, 50).map((lbl, i) => (
              <tr key={i}>
                <td className="bi-td-label">{lbl}</td>
                {series.map((s) => (
                  <td key={s.name}>{s.points[i]?.value ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  // 折线 / 面积 / 散点
  if (kind === 'line' || kind === 'area' || kind === 'scatter') {
    return (
      <svg width={w} height={h} className="bi-svg">
        {showGrid &&
          [0, 0.5, 1].map((f) => (
            <line
              key={f}
              x1={padL}
              x2={w - padR}
              y1={padT + ih * f}
              y2={padT + ih * f}
              className="bi-grid"
            />
          ))}
        {series.map((s, si) => {
          const step = s.points.length > 1 ? iw / (s.points.length - 1) : 0;
          const pts = s.points.map((p, i) => `${padL + i * step},${yOf(p.value)}`);
          return (
            <g key={s.name}>
              {kind === 'area' && (
                <polygon
                  points={`${padL},${padT + ih} ${pts.join(' ')} ${padL + (s.points.length - 1) * step},${padT + ih}`}
                  fill={colors[si % colors.length]}
                  opacity={0.22}
                />
              )}
              {kind !== 'scatter' && (
                <polyline
                  points={pts.join(' ')}
                  fill="none"
                  stroke={colors[si % colors.length]}
                  strokeWidth={1.8}
                />
              )}
              {kind === 'scatter' &&
                s.points.map((p, i) => (
                  <circle
                    key={i}
                    cx={padL + i * step}
                    cy={yOf(p.value)}
                    r={2.6}
                    fill={colors[si % colors.length]}
                  />
                ))}
            </g>
          );
        })}
      </svg>
    );
  }

  // 条形图（横向）
  if (kind === 'horizontal_bar') {
    const n = labels.length;
    const rowH = Math.max(10, ih / Math.max(1, n));
    return (
      <svg width={w} height={h} className="bi-svg">
        {labels.slice(0, 20).map((l, i) => {
          const v = series[0].points[i]?.value ?? 0;
          const bw = (v / max) * (iw - 40);
          return (
            <g key={i}>
              <text x={padL - 4} y={padT + i * rowH + rowH / 2 + 3} textAnchor="end" className="bi-axis">
                {l.length > 6 ? `${l.slice(0, 6)}…` : l}
              </text>
              <rect
                x={padL}
                y={padT + i * rowH + 1}
                width={Math.max(1, bw)}
                height={Math.max(4, rowH - 3)}
                fill={colors[0]}
                opacity={0.85}
              />
            </g>
          );
        })}
      </svg>
    );
  }

  // 漏斗图：按值从大到小画梯形
  if (kind === 'funnel') {
    const pts = series[0].points
      .map((p, i) => ({ ...p, i }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
    const n = Math.max(1, pts.length);
    const rowH = ih / n;
    const maxV = Math.max(1, ...pts.map((p) => p.value));
    return (
      <svg width={w} height={h} className="bi-svg">
        {pts.map((p, i) => {
          const wTop = (p.value / maxV) * iw;
          const wBot = ((pts[i + 1]?.value ?? p.value * 0.6) / maxV) * iw;
          const y = padT + i * rowH;
          const cx0 = padL + iw / 2;
          return (
            <g key={p.label}>
              <polygon
                points={`${cx0 - wTop / 2},${y} ${cx0 + wTop / 2},${y} ${cx0 + wBot / 2},${y + rowH - 1} ${cx0 - wBot / 2},${y + rowH - 1}`}
                fill={colors[i % colors.length]}
                opacity={0.85}
              >
                <title>
                  {p.label}: {p.value}
                </title>
              </polygon>
              <text x={cx0} y={y + rowH / 2 + 3} textAnchor="middle" className="bi-axis">
                {p.label.length > 10 ? `${p.label.slice(0, 10)}…` : p.label}
              </text>
            </g>
          );
        })}
      </svg>
    );
  }

  // 仪表盘：半圆弧 + 指针，显示第一个值占最大值的比例
  if (kind === 'gauge') {
    const v = series[0].points[0]?.value ?? 0;
    const ratio = Math.max(0, Math.min(1, v / max));
    const cx = w / 2;
    const cy = h - 14;
    const r = Math.min(w / 2 - 12, h - 28);
    const a0 = Math.PI;
    const a1 = Math.PI * (1 - ratio);
    const arc = (from: number, to: number, radius: number) =>
      `M ${cx + radius * Math.cos(from)} ${cy + radius * Math.sin(from)} ` +
      `A ${radius} ${radius} 0 0 1 ${cx + radius * Math.cos(to)} ${cy + radius * Math.sin(to)}`;
    return (
      <svg width={w} height={h} className="bi-svg">
        <path d={arc(a0, 0, r)} stroke="var(--border)" strokeWidth={10} fill="none" />
        {ratio > 0 && (
          <path d={arc(a0, a1, r)} stroke={colors[0]} strokeWidth={10} fill="none" />
        )}
        <line
          x1={cx}
          y1={cy}
          x2={cx + (r - 14) * Math.cos(a1)}
          y2={cy + (r - 14) * Math.sin(a1)}
          stroke={colors[1] ?? colors[0]}
          strokeWidth={2}
        />
        <circle cx={cx} cy={cy} r={4} fill={colors[1] ?? colors[0]} />
        <text x={cx} y={cy - 10} textAnchor="middle" className="bi-gauge-val">
          {shortNum(v)}
        </text>
      </svg>
    );
  }

  // 雷达图：每个分类一个轴，多系列各画一个多边形
  if (kind === 'radar') {
    const n = Math.max(3, labels.length);
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) / 2 - 22;
    const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const ring = (f: number) =>
      Array.from({ length: n }, (_, i) => {
        const a = angle(i);
        return `${cx + r * f * Math.cos(a)},${cy + r * f * Math.sin(a)}`;
      }).join(' ');
    return (
      <svg width={w} height={h} className="bi-svg">
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <polygon key={f} points={ring(f)} className="bi-grid" fill="none" />
        ))}
        {Array.from({ length: n }, (_, i) => {
          const a = angle(i);
          return (
            <line
              key={i}
              x1={cx}
              y1={cy}
              x2={cx + r * Math.cos(a)}
              y2={cy + r * Math.sin(a)}
              className="bi-grid"
            />
          );
        })}
        {series.map((s, si) => {
          const pts = Array.from({ length: n }, (_, i) => {
            const v = s.points[i]?.value ?? 0;
            const a = angle(i);
            const rr = (Math.max(0, v) / max) * r;
            return `${cx + rr * Math.cos(a)},${cy + rr * Math.sin(a)}`;
          }).join(' ');
          return (
            <polygon
              key={s.name}
              points={pts}
              fill={colors[si % colors.length]}
              fillOpacity={0.22}
              stroke={colors[si % colors.length]}
              strokeWidth={1.6}
            />
          );
        })}
      </svg>
    );
  }

  // 堆叠柱状图：同一分类的各系列累加
  if (kind === 'stacked_bar') {
    const n = labels.length;
    const groupW = iw / Math.max(1, n);
    const barW = Math.max(3, groupW * 0.62);
    const totals = labels.map((_, i) =>
      series.reduce((acc, s) => acc + Math.max(0, s.points[i]?.value ?? 0), 0),
    );
    const stackMax = Math.max(1, ...totals);
    return (
      <svg width={w} height={h} className="bi-svg">
        {showGrid &&
          [0, 0.5, 1].map((f) => (
            <line
              key={f}
              x1={padL}
              x2={w - padR}
              y1={padT + ih * f}
              y2={padT + ih * f}
              className="bi-grid"
            />
          ))}
        {labels.slice(0, 40).map((l, i) => {
          let acc = 0;
          return (
            <g key={i}>
              {series.map((s, si) => {
                const v = Math.max(0, s.points[i]?.value ?? 0);
                const bh = (v / stackMax) * ih;
                const y = padT + ih - (acc / stackMax) * ih - bh;
                acc += v;
                if (v === 0) return null;
                return (
                  <rect
                    key={s.name}
                    x={padL + i * groupW + (groupW - barW) / 2}
                    y={y}
                    width={barW}
                    height={Math.max(1, bh)}
                    fill={colors[si % colors.length]}
                    opacity={0.9}
                  >
                    <title>
                      {l} · {s.name}: {v}
                    </title>
                  </rect>
                );
              })}
            </g>
          );
        })}
      </svg>
    );
  }

  // 瀑布图：按累计值画阶梯柱
  if (kind === 'waterfall') {
    const vals = series[0].points.map((p) => p.value);
    let acc = 0;
    const steps = vals.map((v) => {
      const from = acc;
      acc += v;
      return { from, to: acc, v };
    });
    const wMax = Math.max(1, ...steps.map((s) => Math.max(s.from, s.to)));
    const wMin = Math.min(0, ...steps.map((s) => Math.min(s.from, s.to)));
    const wSpan = wMax - wMin || 1;
    const yOfW = (v: number) => padT + ih - ((v - wMin) / wSpan) * ih;
    const groupW = iw / Math.max(1, steps.length);
    const barW = Math.max(4, groupW * 0.62);
    return (
      <svg width={w} height={h} className="bi-svg">
        {[0, 0.5, 1].map((f) => (
          <line key={f} x1={padL} x2={w - padR} y1={padT + ih * f} y2={padT + ih * f} className="bi-grid" />
        ))}
        {steps.map((s, i) => {
          const y1 = yOfW(s.from);
          const y2 = yOfW(s.to);
          const top = Math.min(y1, y2);
          const height = Math.max(1, Math.abs(y2 - y1));
          return (
            <g key={i}>
              <rect
                x={padL + i * groupW + (groupW - barW) / 2}
                y={top}
                width={barW}
                height={height}
                fill={s.v >= 0 ? colors[0] : colors[3] ?? colors[1]}
                opacity={0.88}
              >
                <title>
                  {labels[i]}: {s.v >= 0 ? '+' : ''}{s.v}（累计 {s.to}）
                </title>
              </rect>
              {i < steps.length - 1 && (
                <line
                  x1={padL + i * groupW + (groupW + barW) / 2}
                  x2={padL + (i + 1) * groupW + (groupW - barW) / 2}
                  y1={y2}
                  y2={y2}
                  className="bi-grid"
                  strokeDasharray="2 2"
                />
              )}
            </g>
          );
        })}
      </svg>
    );
  }

  // 飓风图：左右两侧对比（第一个系列向右，第二个系列向左）
  if (kind === 'hurricane') {
    const right = series[0];
    const left = series[1] ?? series[0];
    const nH = Math.max(right?.points.length ?? 0, left?.points.length ?? 0);
    const rowH = ih / Math.max(1, nH);
    const maxH = Math.max(
      1,
      ...right.points.map((p) => Math.abs(p.value)),
      ...left.points.map((p) => Math.abs(p.value)),
    );
    const mid = padL + iw / 2;
    return (
      <svg width={w} height={h} className="bi-svg">
        <line x1={mid} x2={mid} y1={padT} y2={padT + ih} className="bi-grid" />
        {Array.from({ length: nH }, (_, i) => {
          const rv = right.points[i]?.value ?? 0;
          const lv = left.points[i]?.value ?? 0;
          const rw = (Math.abs(rv) / maxH) * (iw / 2 - 4);
          const lw = (Math.abs(lv) / maxH) * (iw / 2 - 4);
          const y = padT + i * rowH + 1;
          return (
            <g key={i}>
              <rect x={mid} y={y} width={Math.max(1, rw)} height={Math.max(3, rowH - 2)} fill={colors[0]} opacity={0.85}>
                <title>{right.name} · {labels[i]}: {rv}</title>
              </rect>
              <rect x={mid - lw} y={y} width={Math.max(1, lw)} height={Math.max(3, rowH - 2)} fill={colors[1] ?? colors[0]} opacity={0.85}>
                <title>{left.name} · {labels[i]}: {lv}</title>
              </rect>
            </g>
          );
        })}
      </svg>
    );
  }

  // 组合图：柱状 + 折线
  if (kind === 'combo') {
    const nC = labels.length;
    const groupW = iw / Math.max(1, nC);
    const barW = Math.max(2, groupW * 0.55);
    const lineSeries = series[1] ?? series[0];
    const step = lineSeries.points.length > 1 ? iw / (lineSeries.points.length - 1) : 0;
    return (
      <svg width={w} height={h} className="bi-svg">
        {[0, 0.5, 1].map((f) => (
          <line key={f} x1={padL} x2={w - padR} y1={padT + ih * f} y2={padT + ih * f} className="bi-grid" />
        ))}
        {labels.slice(0, 40).map((l, i) => {
          const v = series[0].points[i]?.value ?? 0;
          const bh = ((v - min) / span) * ih;
          return (
            <rect
              key={i}
              x={padL + i * groupW + (groupW - barW) / 2}
              y={padT + ih - bh}
              width={barW}
              height={Math.max(1, bh)}
              fill={colors[0]}
              opacity={0.75}
            >
              <title>{l} · {series[0].name}: {v}</title>
            </rect>
          );
        })}
        <polyline
          points={lineSeries.points.map((p, i) => `${padL + i * step},${yOf(p.value)}`).join(' ')}
          fill="none"
          stroke={colors[1] ?? colors[0]}
          strokeWidth={2}
        />
      </svg>
    );
  }

  // 热图：系列 × 分类的强度网格
  if (kind === 'heatmap') {
    const rows = series.length;
    const cols = labels.length;
    const cw = iw / Math.max(1, cols);
    const ch = ih / Math.max(1, rows);
    const maxV = Math.max(1, ...series.flatMap((s) => s.points.map((p) => Math.abs(p.value))));
    return (
      <svg width={w} height={h} className="bi-svg">
        {series.map((s, ri) =>
          s.points.map((p, ci) => {
            const alpha = 0.12 + 0.78 * (Math.abs(p.value) / maxV);
            return (
              <rect
                key={`${ri}-${ci}`}
                x={padL + ci * cw + 1}
                y={padT + ri * ch + 1}
                width={Math.max(1, cw - 2)}
                height={Math.max(1, ch - 2)}
                fill={colors[ri % colors.length]}
                opacity={alpha}
              >
                <title>{s.name} · {labels[ci]}: {p.value}</title>
              </rect>
            );
          }),
        )}
      </svg>
    );
  }

  // 树状图：按值面积切分矩形
  if (kind === 'treemap') {
    const items = series[0].points
      .map((p, i) => ({ label: p.label, value: Math.max(0, p.value), i }))
      .sort((a, b) => b.value - a.value);
    const total = items.reduce((a, b) => a + b.value, 0) || 1;
    const rects: { x: number; y: number; w: number; h: number; label: string; value: number; i: number }[] = [];
    const layout = (
      list: typeof items,
      x: number,
      y: number,
      rw: number,
      rh: number,
      vertical: boolean,
    ) => {
      if (list.length === 0) return;
      if (list.length === 1) {
        rects.push({ x, y, w: rw, h: rh, ...list[0] });
        return;
      }
      const sum = list.reduce((a, b) => a + b.value, 0) || 1;
      let acc = 0;
      let split = 1;
      for (let i = 0; i < list.length; i++) {
        acc += list[i].value;
        if (acc >= sum / 2) {
          split = i + 1;
          break;
        }
      }
      const first = list.slice(0, split);
      const rest = list.slice(split);
      const firstSum = first.reduce((a, b) => a + b.value, 0);
      if (vertical) {
        const fw = (rw * firstSum) / sum;
        layout(first, x, y, fw, rh, false);
        layout(rest, x + fw, y, rw - fw, rh, false);
      } else {
        const fh = (rh * firstSum) / sum;
        layout(first, x, y, rw, fh, true);
        layout(rest, x, y + fh, rw, rh - fh, true);
      }
    };
    layout(items, padL, padT, iw, ih, iw >= ih);
    return (
      <svg width={w} height={h} className="bi-svg">
        {rects.map((r) => (
          <g key={r.i}>
            <rect
              x={r.x + 1}
              y={r.y + 1}
              width={Math.max(1, r.w - 2)}
              height={Math.max(1, r.h - 2)}
              fill={colors[r.i % colors.length]}
              opacity={0.82}
            >
              <title>{r.label}: {r.value}（{(r.value / total * 100).toFixed(1)}%）</title>
            </rect>
            {r.w > 46 && r.h > 18 && (
              <text x={r.x + 5} y={r.y + 14} className="bi-axis">
                {r.label.length > 8 ? `${r.label.slice(0, 8)}…` : r.label}
              </text>
            )}
          </g>
        ))}
      </svg>
    );
  }

  // 数据透视表：行标签 + 各系列列 + 合计
  if (kind === 'pivot') {
    return (
      <div className="bi-table">
        <table>
          <thead>
            <tr>
              <th>行</th>
              {series.map((s) => (
                <th key={s.name}>{s.name}</th>
              ))}
              <th>合计</th>
            </tr>
          </thead>
          <tbody>
            {labels.slice(0, 50).map((lbl, i) => {
              const total = series.reduce((a, s) => a + (s.points[i]?.value ?? 0), 0);
              return (
                <tr key={i}>
                  <td className="bi-td-label">{lbl}</td>
                  {series.map((s) => (
                    <td key={s.name}>{s.points[i]?.value ?? ''}</td>
                  ))}
                  <td className="bi-td-total">{shortNum(total)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  // 柱状图（默认）
  const n = labels.length;
  const groupW = iw / Math.max(1, n);
  const barW = Math.max(2, (groupW * 0.7) / series.length);
  return (
    <svg width={w} height={h} className="bi-svg">
      {[0, 0.5, 1].map((f) => (
        <line
          key={f}
          x1={padL}
          x2={w - padR}
          y1={padT + ih * f}
          y2={padT + ih * f}
          className="bi-grid"
        />
      ))}
      <text x={2} y={padT + 8} className="bi-axis">
        {shortNum(max)}
      </text>
      <text x={2} y={padT + ih} className="bi-axis">
        {shortNum(min)}
      </text>
      {labels.slice(0, 40).map((l, i) => (
        <g key={i}>
          {series.map((s, si) => {
            const v = s.points[i]?.value ?? 0;
            const bh = ((v - min) / span) * ih;
            return (
              <rect
                key={s.name}
                x={padL + i * groupW + si * barW + groupW * 0.15}
                y={padT + ih - bh}
                width={barW}
                height={Math.max(1, bh)}
                fill={colors[si % colors.length]}
                opacity={0.88}
              >
                <title>
                  {l} · {s.name}: {v}
                </title>
              </rect>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

/** 单张卡片 */
function WidgetCard({
  w,
  data,
  colors,
  onEdit,
  onRemove,
  onResize,
}: {
  w: Widget;
  data: WidgetData;
  colors: string[];
  onEdit: () => void;
  onRemove: () => void;
  onResize: (dw: number, dh: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const series = useMemo(() => toSeries(data), [data]);

  // KPI：取第一个数值
  const kpi = useMemo(() => {
    if (data.rows.length === 0) return null;
    const last = data.columns.length - 1;
    const v = toNumber(data.rows[0][last]);
    return v;
  }, [data]);

  return (
    <div
      className="bi-card"
      style={{
        left: (w.x ?? 0) * CELL_W,
        top: (w.y ?? 0) * CELL_H,
        width: (w.w ?? 6) * CELL_W - 8,
        height: (w.h ?? 4) * CELL_H - 8,
      }}
    >
      <div className="bi-card-hd">
        <span className="bi-card-title" title={w.title}>
          {w.title}
        </span>
        <div className="grow" />
        <button className="icon-btn" title="编辑" onClick={onEdit}>
          <Icon name="design" size={11} />
        </button>
        <button className="icon-btn danger" title="删除" onClick={onRemove}>
          <Icon name="trash" size={11} />
        </button>
      </div>
      <div className="bi-card-bd" ref={ref}>
        {data.loading && <div className="bi-empty">加载中…</div>}
        {!data.loading && data.error && <div className="bi-err">{data.error}</div>}
        {!data.loading && !data.error && w.kind === 'text' && (
          <div className="bi-text">{w.text || '（空文本）'}</div>
        )}
        {!data.loading && !data.error && w.kind === 'image' && (
          w.image ? (
            <img className="bi-image" src={w.image} alt={w.title} />
          ) : (
            <div className="bi-empty">在编辑面板里填写图片 URL</div>
          )
        )}
        {!data.loading && !data.error && w.kind === 'shape' && (
          <svg width={size.w} height={size.h} className="bi-svg">
            {w.shape === 'ellipse' ? (
              <ellipse
                cx={size.w / 2}
                cy={size.h / 2}
                rx={size.w * 0.4}
                ry={size.h * 0.35}
                fill={colors[0]}
                opacity={0.75}
              />
            ) : w.shape === 'line' ? (
              <line
                x1={size.w * 0.1}
                y1={size.h * 0.8}
                x2={size.w * 0.9}
                y2={size.h * 0.2}
                stroke={colors[0]}
                strokeWidth={3}
              />
            ) : (
              <rect
                x={size.w * 0.1}
                y={size.h * 0.15}
                width={size.w * 0.8}
                height={size.h * 0.7}
                rx={8}
                fill={colors[0]}
                opacity={0.75}
              />
            )}
          </svg>
        )}
        {!data.loading && !data.error && w.kind === 'kpi' && (
          <div className="bi-kpi">
            <b>
              {w.prefix ?? ''}
              {kpi == null ? '—' : shortNum(kpi)}
              {w.suffix ?? ''}
            </b>
            <em>{data.columns[data.columns.length - 1] ?? ''}</em>
          </div>
        )}
        {!data.loading &&
          !data.error &&
          w.kind !== 'text' &&
          w.kind !== 'kpi' &&
          w.kind !== 'image' &&
          w.kind !== 'shape' &&
          size.w > 0 && (
            <>
              {w.show_legend !== false && series.length > 1 && (
                <div className="bi-legend">
                  {series.map((s, i) => (
                    <span key={s.name}>
                      <i style={{ background: colors[i % colors.length] }} />
                      {s.name}
                    </span>
                  ))}
                </div>
              )}
              <MiniChart
                kind={w.kind}
                series={series}
                colors={colors}
                w={size.w}
                h={size.h}
                dateFormat={w.date_format}
                showGrid={w.show_grid !== false}
              />
            </>
          )}
      </div>
      <div className="bi-resize">
        <span title="加宽" onClick={() => onResize(1, 0)} />
        <span title="加高" onClick={() => onResize(0, 1)} />
      </div>
    </div>
  );
}

/** 仪表板控件编辑 */
function DashboardControlsDialog({
  controls,
  onClose,
  onSave,
}: {
  controls: DashboardControl[];
  onClose: () => void;
  onSave: (controls: DashboardControl[]) => void;
}) {
  const ref = useDialogKeys(onClose);
  const [rows, setRows] = useState<DashboardControl[]>(controls);
  const patch = (i: number, p: Partial<DashboardControl>) =>
    setRows((r) => r.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog bi-controls-dlg" ref={ref} role="dialog" aria-label="仪表板控件">
        <div className="dialog-header">
          <span>仪表板控件</span>
          <button className="icon-btn" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">
          <div className="opt-note">
            在卡片 SQL 里写 <code>:name</code>，控件值会自动替换。数字原样替换，文本按 SQL 字面量转义。
          </div>
          {rows.length === 0 && <div className="dim">还没有控件</div>}
          {rows.map((c, i) => (
            <div key={i} className="bi-control-row">
              <input
                value={c.name}
                onChange={(e) => patch(i, { name: e.target.value })}
                placeholder="name"
                title="占位符名（SQL 里写 :name）"
              />
              <input
                value={c.label ?? ''}
                onChange={(e) => patch(i, { label: e.target.value })}
                placeholder="显示名称"
              />
              <select
                value={c.kind ?? 'text'}
                onChange={(e) =>
                  patch(i, { kind: e.target.value as DashboardControl['kind'] })
                }
              >
                <option value="text">文本</option>
                <option value="number">数字</option>
                <option value="date">日期</option>
                <option value="select">下拉</option>
              </select>
              <input
                value={c.default ?? ''}
                onChange={(e) => patch(i, { default: e.target.value })}
                placeholder="默认值"
              />
              {c.kind === 'select' && (
                <input
                  value={(c.options ?? []).join(',')}
                  onChange={(e) =>
                    patch(i, {
                      options: e.target.value
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder="选项1,选项2"
                />
              )}
              <button
                className="icon-btn danger"
                title="删除"
                onClick={() => setRows((r) => r.filter((_, j) => j !== i))}
              >
                <Icon name="trash" size={12} />
              </button>
            </div>
          ))}
          <button
            className="btn"
            onClick={() => setRows((r) => [...r, { name: '', label: '', kind: 'text', default: '' }])}
          >
            <Icon name="plus" /> 添加控件
          </button>
        </div>
        <div className="dialog-footer">
          <span className="dim">{rows.length} 个控件</span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => onSave(rows.filter((c) => c.name.trim()))}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

/** 卡片编辑面板 */
function WidgetEditor({
  w,
  kinds,
  palettes,
  onChange,
  onClose,
}: {
  w: Widget;
  kinds: [string, string][];
  palettes: [string, string[]][];
  onChange: (p: Partial<Widget>) => void;
  onClose: () => void;
}) {
  const ref = useDialogKeys(onClose);
  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" ref={ref} role="dialog" aria-label="编辑卡片">
        <div className="dialog-header">
          <span>编辑卡片</span>
          <button className="icon-btn" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body bi-edit">
          <label>
            标题
            <input value={w.title} onChange={(e) => onChange({ title: e.target.value })} />
          </label>
          <label>
            图表类型
            <select
              value={w.kind}
              onChange={(e) => onChange({ kind: e.target.value as WidgetKind })}
            >
              {kinds.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            配色
            <select value={w.palette ?? ''} onChange={(e) => onChange({ palette: e.target.value })}>
              <option value="">默认</option>
              {palettes.map(([n]) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {w.kind === 'image' && (
            <label>
              图片 URL / 路径
              <input
                value={w.image ?? ''}
                onChange={(e) => onChange({ image: e.target.value })}
                placeholder="https://… 或 /path/to/image.png"
              />
            </label>
          )}
          {w.kind === 'shape' && (
            <label>
              形状
              <select
                value={w.shape ?? 'rect'}
                onChange={(e) => onChange({ shape: e.target.value })}
              >
                <option value="rect">矩形</option>
                <option value="ellipse">椭圆</option>
                <option value="line">直线</option>
              </select>
            </label>
          )}
          {w.kind !== 'text' &&
            w.kind !== 'kpi' &&
            w.kind !== 'image' &&
            w.kind !== 'shape' && (
              <>
                <label>
                  日期标签格式
                  <input
                    value={w.date_format ?? ''}
                    onChange={(e) => onChange({ date_format: e.target.value })}
                    placeholder="%Y-%m-%d（留空原样显示）"
                  />
                </label>
                <div className="bi-edit-row">
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={w.show_legend !== false}
                      onChange={(e) => onChange({ show_legend: e.target.checked })}
                    />
                    显示图例
                  </label>
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={w.show_grid !== false}
                      onChange={(e) => onChange({ show_grid: e.target.checked })}
                    />
                    显示网格线
                  </label>
                </div>
              </>
            )}
          {w.kind === 'text' ? (
            <label>
              正文
              <textarea
                rows={4}
                value={w.text ?? ''}
                onChange={(e) => onChange({ text: e.target.value })}
              />
            </label>
          ) : (
            <label>
              数据 SQL（第一列是标签，后面是数值）
              <textarea
                rows={5}
                className="mono"
                value={w.sql ?? ''}
                onChange={(e) => onChange({ sql: e.target.value })}
                placeholder="SELECT status, COUNT(*) FROM orders GROUP BY status"
              />
            </label>
          )}
          {w.kind === 'kpi' && (
            <div className="bi-edit-row">
              <label>
                前缀
                <input value={w.prefix ?? ''} onChange={(e) => onChange({ prefix: e.target.value })} />
              </label>
              <label>
                后缀
                <input value={w.suffix ?? ''} onChange={(e) => onChange({ suffix: e.target.value })} />
              </label>
            </div>
          )}
          <div className="bi-edit-row">
            <label>
              宽（格）
              <input
                type="number"
                min={1}
                max={12}
                value={w.w ?? 6}
                onChange={(e) => onChange({ w: Number(e.target.value) || 1 })}
              />
            </label>
            <label>
              高（格）
              <input
                type="number"
                min={1}
                max={20}
                value={w.h ?? 4}
                onChange={(e) => onChange({ h: Number(e.target.value) || 1 })}
              />
            </label>
          </div>
        </div>
        <div className="dialog-footer">
          <div className="grow" />
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

/** BI 工作区主对话框 */
export function DashboardDialog({ onClose }: { onClose: () => void }) {
  const ref = useDialogKeys(onClose);
  const session = useApp((s) => s.session);

  const [docs, setDocs] = useState<Dashboard[]>([]);
  const [cur, setCur] = useState<Dashboard | null>(null);
  /** 定时刷新要拿「最新」的仪表板，而不是 effect 创建时捕获的旧对象 */
  const curRef = useRef<Dashboard | null>(null);
  curRef.current = cur;
  const [kinds, setKinds] = useState<[string, string][]>([]);
  const [palettes, setPalettes] = useState<[string, string[]][]>([]);
  const [data, setData] = useState<Record<string, WidgetData>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [controlValues, setControlValues] = useState<Record<string, string>>({});
  const controlValuesRef = useRef<Record<string, string>>({});
  controlValuesRef.current = controlValues;
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [list, ks, ps] = await Promise.all([
          dashboardList(),
          dashboardWidgetKinds(),
          dashboardPalettes(),
        ]);
        if (!alive) return;
        setDocs(list);
        setKinds(ks);
        setPalettes(ps);
        if (list.length) setCur(list[0]);
      } catch (e) {
        if (alive) setErr(String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const paletteOf = useCallback(
    (name?: string) => {
      const found = palettes.find(([n]) => n === name) ?? palettes[0];
      return found?.[1] ?? ['#4c8dff', '#4ec9b0', '#dcdcaa', '#ce9178', '#c586c0', '#9cdcfe'];
    },
    [palettes],
  );

  const runWidgets = useCallback(
    async (d: Dashboard) => {
      if (!session) return;
      const next: Record<string, WidgetData> = {};
      for (const w of d.widgets) {
        if (w.kind === 'text' || !w.sql?.trim()) {
          next[w.id] = emptyData();
          continue;
        }
        next[w.id] = { ...emptyData(), loading: true };
        setData((prev) => ({ ...prev, [w.id]: next[w.id] }));
        try {
          const [cols, rows] = await dashboardRunWidget(
            session.session_id,
            applyControls(w.sql, controlValuesRef.current),
            2000,
          );
          next[w.id] = { columns: cols, rows, error: '', loading: false };
        } catch (e) {
          next[w.id] = { ...emptyData(), error: String(e) };
        }
        setData((prev) => ({ ...prev, [w.id]: next[w.id] }));
      }
    },
    [session],
  );

  // 打开时 / 定时刷新
  useEffect(() => {
    const d = curRef.current;
    if (!d) return;
    if (d.refresh === 'on_open' || d.refresh === 'interval') void runWidgets(d);
    if (d.refresh !== 'interval') return;
    const secs = Math.max(5, d.interval_secs ?? 60);
    const t = setInterval(() => {
      const latest = curRef.current;
      if (latest) void runWidgets(latest);
    }, secs * 1000);
    return () => clearInterval(t);
  }, [cur?.id, cur?.refresh, cur?.interval_secs, runWidgets]);

  function patch(p: Partial<Dashboard>) {
    setCur((d) => (d ? { ...d, ...p } : d));
    setDirty(true);
  }

  function patchWidget(id: string, p: Partial<Widget>) {
    setCur((d) =>
      d ? { ...d, widgets: d.widgets.map((w) => (w.id === id ? { ...w, ...p } : w)) } : d,
    );
    setDirty(true);
  }

  function addWidget(kind: WidgetKind) {
    if (!cur) return;
    const id = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const maxY = cur.widgets.reduce((m, w) => Math.max(m, (w.y ?? 0) + (w.h ?? 4)), 0);
    const nw: Widget = {
      id,
      title: kinds.find(([k]) => k === kind)?.[1] ?? '新卡片',
      kind,
      sql: '',
      x: 0,
      y: maxY,
      w: 6,
      h: 4,
      palette: '',
      text: kind === 'text' ? '在这里写说明文字' : '',
      prefix: '',
      suffix: '',
      date_format: '',
      show_legend: true,
      show_grid: true,
      image: '',
      shape: 'rect',
      page,
    };
    patch({ widgets: [...cur.widgets, nw] });
    setEditing(id);
  }

  async function doSave() {
    if (!cur) return;
    setBusy(true);
    setErr('');
    try {
      const saved = await dashboardSave(cur);
      setCur(saved);
      setDocs((prev) => {
        const i = prev.findIndex((d) => d.id === saved.id);
        return i >= 0 ? prev.map((d) => (d.id === saved.id ? saved : d)) : [...prev, saved];
      });
      setDirty(false);
      toast('仪表板已保存', 'success');
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doNew() {
    const id = `d${Date.now().toString(36)}`;
    const d: Dashboard = {
      id,
      name: '新仪表板',
      description: '',
      widgets: [],
      refresh: 'manual',
      interval_secs: 60,
      theme: 'dark',
      updated_at: 0,
    };
    setCur(d);
    setDirty(true);
    setData({});
  }

  async function doDuplicate(d: Dashboard) {
    try {
      const copy = await dashboardDuplicate(d.id);
      setDocs((prev) => [...prev, copy]);
      setCur(copy);
      toast('已复制', 'success');
    } catch (e) {
      setErr(String(e));
    }
  }

  async function doDelete(d: Dashboard) {
    const ok = await confirmDialog({
      title: '删除仪表板',
      message: `确定删除「${d.name}」？`,
      danger: true,
      okText: '删除',
    });
    if (!ok) return;
    try {
      await dashboardDelete(d.id);
      setDocs((prev) => prev.filter((x) => x.id !== d.id));
      if (cur?.id === d.id) setCur(null);
      toast('已删除', 'success');
    } catch (e) {
      setErr(String(e));
    }
  }

  async function doArrange() {
    if (!cur) return;
    try {
      const next = await dashboardAutoArrange(cur);
      setCur(next);
      setDirty(true);
    } catch (e) {
      setErr(String(e));
    }
  }

  useEffect(() => {
    setPage(0);
  }, [cur?.id]);

  useEffect(() => {
    const vals: Record<string, string> = {};
    for (const c of cur?.controls ?? []) vals[c.name] = c.default ?? '';
    setControlValues(vals);
  }, [cur?.id, cur?.controls]);

  const pages = cur?.pages?.length ? cur.pages : ['页面 1'];
  const pageWidgets = cur ? cur.widgets.filter((w) => (w.page ?? 0) === page) : [];

  const canvasH = useMemo(() => {
    if (!cur) return 400;
    const ws = cur.widgets.filter((w) => (w.page ?? 0) === page);
    return Math.max(
      400,
      ws.reduce((m, w) => Math.max(m, ((w.y ?? 0) + (w.h ?? 4)) * CELL_H), 0) + 40,
    );
  }, [cur, page]);

  function exportHtml() {
    if (!cur) return;
    const canvas = document.querySelector('.bi-canvas');
    if (!canvas) return;
    const css = `
      body{margin:0;padding:16px;background:#1e1e1e;color:#d4d4d4;font-family:system-ui,sans-serif}
      .bi-canvas{position:relative;width:1056px;margin:0 auto}
      .bi-card{position:absolute;background:#252526;border:1px solid #3c3c3c;border-radius:6px;overflow:hidden}
      .bi-card-hd{display:flex;align-items:center;padding:6px 8px;border-bottom:1px solid #3c3c3c;font-size:12px}
      .bi-card-bd{position:absolute;inset:28px 0 0 0}
      .bi-svg{display:block}.bi-axis{fill:#9d9d9d;font-size:10px}.bi-grid{stroke:#3c3c3c}
      .bi-text{padding:12px;white-space:pre-wrap}.bi-kpi{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%}
      .bi-kpi b{font-size:28px}.bi-kpi em{font-size:11px;color:#9d9d9d;font-style:normal}
      .bi-table{overflow:auto;height:100%}.bi-table table{border-collapse:collapse;width:100%;font-size:11px}
      .bi-table th,.bi-table td{border:1px solid #3c3c3c;padding:3px 6px;text-align:left}
      .bi-image{width:100%;height:100%;object-fit:contain}.bi-legend{display:flex;gap:8px;flex-wrap:wrap;font-size:10px;padding:2px 4px}
      .bi-legend i{width:8px;height:8px;display:inline-block;border-radius:2px;margin-right:3px}
      .bi-empty,.bi-err{padding:12px;color:#9d9d9d}
    `;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${cur.name}</title><style>${css}</style></head><body>${canvas.outerHTML}</body></html>`;
    const blob = new Blob([html], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${cur.name || 'dashboard'}.html`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const editTarget = cur?.widgets.find((w) => w.id === editing) ?? null;

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog full" ref={ref} role="dialog" aria-label="BI 工作区">
        <div className="dialog-header">
          <span>
            <Icon name="chart" /> BI 工作区
            {dirty && <em className="dirty-dot" title="有未保存的改动" />}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" />
          </button>
        </div>

        <div className="dialog-body bi-bd">
          <div className="bi-side">
            <div className="bi-side-hd">
              仪表板（{docs.length}）
              <button className="icon-btn" title="新建" onClick={doNew}>
                <Icon name="plus" size={11} />
              </button>
            </div>
            <div className="bi-side-list">
              {docs.length === 0 && (
                <div className="dim bi-side-empty">还没有仪表板，点 + 新建</div>
              )}
              {docs.map((d) => (
                <div
                  key={d.id}
                  className={`bi-item ${cur?.id === d.id ? 'active' : ''}`}
                  onClick={() => {
                    void (async () => {
                      if (
                        dirty &&
                        !(await confirmDialog({
                          title: '放弃未保存的改动',
                          message: '当前仪表板有未保存的改动，切换会丢失。继续？',
                          danger: true,
                          okText: '放弃并切换',
                        }))
                      ) {
                        return;
                      }
                      setCur(d);
                      setDirty(false);
                      setData({});
                    })();
                  }}
                >
                  <Icon name="chart" size={12} />
                  <span className="bi-item-name" title={d.name}>
                    {d.name}
                  </span>
                  <span className="dim">{d.widgets.length}</span>
                  <button
                    className="icon-btn"
                    title="复制"
                    onClick={(e) => {
                      e.stopPropagation();
                      void doDuplicate(d);
                    }}
                  >
                    <Icon name="copy" size={11} />
                  </button>
                  <button
                    className="icon-btn danger"
                    title="删除"
                    onClick={(e) => {
                      e.stopPropagation();
                      void doDelete(d);
                    }}
                  >
                    <Icon name="trash" size={11} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="bi-main">
            {!cur && <div className="dim bi-empty-main">选择左侧仪表板，或点 + 新建</div>}

            {cur && (
              <>
                <div className="bi-toolbar">
                  <input
                    className="bi-name"
                    value={cur.name}
                    onChange={(e) => patch({ name: e.target.value })}
                    title="仪表板名"
                  />
                  <select
                    value={cur.refresh ?? 'manual'}
                    onChange={(e) => patch({ refresh: e.target.value as Dashboard['refresh'] })}
                    title="刷新策略"
                  >
                    <option value="manual">手动刷新</option>
                    <option value="on_open">打开时刷新</option>
                    <option value="interval">定时刷新</option>
                  </select>
                  {cur.refresh === 'interval' && (
                    <input
                      className="bi-interval"
                      type="number"
                      min={5}
                      value={cur.interval_secs ?? 60}
                      onChange={(e) => patch({ interval_secs: Number(e.target.value) || 60 })}
                      title="刷新间隔（秒）"
                    />
                  )}
                  <button className="btn" onClick={() => void runWidgets(cur)} disabled={!session}>
                    <Icon name="refresh" /> 刷新数据
                  </button>
                  <button className="btn" onClick={doArrange}>
                    <Icon name="align" /> 自动排布
                  </button>
                  <button className="btn" onClick={() => setControlsOpen(true)}>
                    <Icon name="settings" /> 控件
                  </button>
                  <select
                    className="bi-add"
                    value=""
                    onChange={(e) => e.target.value && addWidget(e.target.value as WidgetKind)}
                  >
                    <option value="">+ 添加卡片</option>
                    {kinds.map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <div className="grow" />
                  <button className="btn" onClick={exportHtml}>
                    <Icon name="file" /> 导出 HTML
                  </button>
                  <button className="btn" onClick={() => window.print()}>
                    <Icon name="file" /> 打印
                  </button>
                  <button className="btn primary" onClick={doSave} disabled={busy || !dirty}>
                    <Icon name="save" /> 保存
                  </button>
                </div>

                {err && <div className="dialog-msg">{err}</div>}
                {!session && <div className="dialog-msg">未连接数据库，图表无法取数</div>}

                {(cur.controls?.length ?? 0) > 0 && (
                  <div className="bi-controls">
                    {cur.controls!.map((c) => (
                      <label key={c.name}>
                        <span>{c.label || c.name}</span>
                        {c.kind === 'select' ? (
                          <select
                            value={controlValues[c.name] ?? ''}
                            onChange={(e) =>
                              setControlValues((v) => ({ ...v, [c.name]: e.target.value }))
                            }
                          >
                            {(c.options ?? []).map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type={c.kind === 'number' ? 'number' : c.kind === 'date' ? 'date' : 'text'}
                            value={controlValues[c.name] ?? ''}
                            onChange={(e) =>
                              setControlValues((v) => ({ ...v, [c.name]: e.target.value }))
                            }
                          />
                        )}
                      </label>
                    ))}
                    <button className="btn" onClick={() => void runWidgets(cur)}>
                      <Icon name="refresh" /> 应用
                    </button>
                  </div>
                )}

                <div className="bi-pages">
                  {pages.map((name, i) => (
                    <button
                      key={i}
                      className={i === page ? 'active' : ''}
                      onClick={() => setPage(i)}
                    >
                      {name}
                    </button>
                  ))}
                  <button
                    className="bi-page-add"
                    title="添加页面"
                    onClick={() => {
                      const next = [...pages, `页面 ${pages.length + 1}`];
                      patch({ pages: next });
                      setPage(next.length - 1);
                    }}
                  >
                    +
                  </button>
                  {pages.length > 1 && (
                    <button
                      className="bi-page-del"
                      title="删除当前页面"
                      onClick={() => {
                        if (!cur) return;
                        const next = pages.filter((_, i) => i !== page);
                        patch({
                          pages: next,
                          widgets: cur.widgets
                            .filter((w) => (w.page ?? 0) !== page)
                            .map((w) =>
                              (w.page ?? 0) > page ? { ...w, page: (w.page ?? 0) - 1 } : w,
                            ),
                        });
                        setPage(Math.max(0, page - 1));
                      }}
                    >
                      删除页面
                    </button>
                  )}
                </div>

                <div className="bi-canvas" style={{ height: canvasH }}>
                  {pageWidgets.length === 0 && (
                    <div className="dim bi-empty-main">
                      这一页还没有卡片。用右上角「+ 添加卡片」开始。
                    </div>
                  )}
                  {pageWidgets.map((w) => (
                    <WidgetCard
                      key={w.id}
                      w={w}
                      data={data[w.id] ?? emptyData()}
                      colors={paletteOf(w.palette)}
                      onEdit={() => setEditing(w.id)}
                      onRemove={() => {
                        patch({ widgets: cur.widgets.filter((x) => x.id !== w.id) });
                      }}
                      onResize={(dw, dh) =>
                        patchWidget(w.id, {
                          w: Math.min(COLS, (w.w ?? 6) + dw),
                          h: Math.min(20, (w.h ?? 4) + dh),
                        })
                      }
                    />
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="dialog-footer">
          <span className="dim">
            {cur ? `${cur.widgets.length} 张卡片` : '未选择仪表板'}
            {cur?.refresh === 'interval' ? ` · 每 ${cur.interval_secs ?? 60} 秒刷新` : ''}
          </span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>

      {controlsOpen && cur && (
        <DashboardControlsDialog
          controls={cur.controls ?? []}
          onClose={() => setControlsOpen(false)}
          onSave={(controls) => {
            patch({ controls });
            const vals: Record<string, string> = {};
            for (const c of controls) vals[c.name] = c.default ?? '';
            setControlValues(vals);
            setControlsOpen(false);
          }}
        />
      )}

      {editTarget && (
        <WidgetEditor
          w={editTarget}
          kinds={kinds}
          palettes={palettes}
          onChange={(p) => patchWidget(editTarget.id, p)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
