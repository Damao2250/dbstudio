/**
 * 图表数据整形：把结果集的行列数据转成图表可用的序列。
 *
 * 纯函数，便于单测（见 chart.test.ts）。
 */

import type { CellValue } from './types';
import { cellText } from './types';

export type Agg = 'none' | 'sum' | 'avg' | 'count' | 'min' | 'max';
export type ChartKind = 'bar' | 'line' | 'area' | 'pie';

export interface ChartConfig {
  kind: ChartKind;
  /** X 轴列（分类） */
  x: string;
  /** Y 轴列（可多选） */
  ys: string[];
  agg: Agg;
}

export interface Series {
  name: string;
  points: { label: string; value: number }[];
}

/** 取数值；非数值返回 null */
export function toNumber(v: CellValue | undefined): number | null {
  if (!v || v.t === 'Null') return null;
  if (v.t === 'Int' || v.t === 'UInt' || v.t === 'Float') return Number(v.v);
  const s = cellText(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function aggValues(values: number[], agg: Agg): number {
  if (values.length === 0) return 0;
  switch (agg) {
    case 'sum':
      return values.reduce((a, b) => a + b, 0);
    case 'avg':
      return values.reduce((a, b) => a + b, 0) / values.length;
    case 'count':
      return values.length;
    case 'min':
      return Math.min(...values);
    case 'max':
      return Math.max(...values);
    default:
      return values[0];
  }
}

/**
 * 构建序列。
 *
 * - `agg === 'none'`：每行一个点（X 重复时保留重复，适合折线看趋势）
 * - 其他聚合：按 X 分组，每组算一个值
 */
export function buildSeries(
  columns: string[],
  rows: CellValue[][],
  cfg: ChartConfig,
): Series[] {
  const xi = columns.indexOf(cfg.x);
  if (xi < 0) return [];

  const yIdx = cfg.ys
    .map((y) => ({ name: y, i: columns.indexOf(y) }))
    .filter((y) => y.i >= 0);
  if (yIdx.length === 0) return [];

  if (cfg.agg === 'none') {
    return yIdx.map((y) => ({
      name: y.name,
      points: rows
        .map((r) => ({
          label: cellText(r[xi]),
          value: toNumber(r[y.i]),
        }))
        .filter((p): p is { label: string; value: number } => p.value !== null),
    }));
  }

  // 分组：保持 X 首次出现顺序
  const order: string[] = [];
  const groups = new Map<string, number[][]>();
  for (const r of rows) {
    const label = cellText(r[xi]);
    if (!groups.has(label)) {
      groups.set(label, yIdx.map(() => []));
      order.push(label);
    }
    const bucket = groups.get(label)!;
    yIdx.forEach((y, k) => {
      const n = toNumber(r[y.i]);
      if (n !== null) bucket[k].push(n);
    });
  }

  return yIdx.map((y, k) => ({
    name: y.name,
    points: order.map((label) => ({
      label,
      value: aggValues(groups.get(label)![k], cfg.agg),
    })),
  }));
}

/** 所有序列的数值范围（含 0，保证柱状图基线正确） */
export function valueRange(series: Series[]): { min: number; max: number } {
  let min = 0;
  let max = 0;
  let seen = false;
  for (const s of series) {
    for (const p of s.points) {
      if (!seen) {
        min = Math.min(0, p.value);
        max = Math.max(0, p.value);
        seen = true;
      } else {
        min = Math.min(min, p.value);
        max = Math.max(max, p.value);
      }
    }
  }
  if (!seen) return { min: 0, max: 1 };
  if (min === max) return { min: Math.min(0, min), max: max === 0 ? 1 : max };
  return { min, max };
}

/** 生成「好看」的刻度值 */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (max <= min) return [min];
  const span = max - min;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const start = Math.floor(min / step) * step;
  const out: number[] = [];
  for (let v = start; v <= max + step * 0.5; v += step) {
    out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return out;
}

/** 数字缩写：12345 → 12.3k */
export function shortNum(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}

/** 饼图切片：把多序列压成一个（取第一个），并算百分比 */
export function pieSlices(series: Series[]): { label: string; value: number; pct: number }[] {
  const s = series[0];
  if (!s) return [];
  const total = s.points.reduce((a, p) => a + Math.max(0, p.value), 0);
  if (total <= 0) return [];
  return s.points.map((p) => ({
    label: p.label,
    value: p.value,
    pct: Math.max(0, p.value) / total,
  }));
}

/** 稳定的配色（按索引循环） */
export const PALETTE = [
  '#3a7bd5',
  '#4caf50',
  '#e08b3a',
  '#c04fa0',
  '#3aa6a6',
  '#e05252',
  '#7a5cd6',
  '#d8b93a',
];

export function colorOf(i: number): string {
  return PALETTE[i % PALETTE.length];
}
