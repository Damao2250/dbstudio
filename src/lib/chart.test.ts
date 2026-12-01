import { describe, expect, it } from 'vitest';

import {
  buildSeries,
  niceTicks,
  pieSlices,
  shortNum,
  toNumber,
  valueRange,
} from './chart';
import type { CellValue } from './types';

const T = (s: string): CellValue => ({ t: 'Text', v: s });
const I = (n: number): CellValue => ({ t: 'Int', v: n });
const F = (n: number): CellValue => ({ t: 'Float', v: n });
const N: CellValue = { t: 'Null' };

const COLS = ['region', 'sales', 'profit'];
const ROWS: CellValue[][] = [
  [T('华东'), I(100), I(20)],
  [T('华北'), I(50), I(10)],
  [T('华东'), I(30), I(5)],
  [T('华南'), I(70), N],
];

describe('toNumber', () => {
  it('识别数值类型', () => {
    expect(toNumber(I(42))).toBe(42);
    expect(toNumber(F(1.5))).toBe(1.5);
  });
  it('解析数字字符串', () => {
    expect(toNumber(T('3.14'))).toBe(3.14);
    expect(toNumber(T('  -7 '))).toBe(-7);
  });
  it('非数值返回 null', () => {
    expect(toNumber(T('abc'))).toBeNull();
    expect(toNumber(N)).toBeNull();
    expect(toNumber(T(''))).toBeNull();
    expect(toNumber(undefined)).toBeNull();
  });
});

describe('buildSeries', () => {
  it('agg=none 每行一个点', () => {
    const s = buildSeries(COLS, ROWS, { kind: 'line', x: 'region', ys: ['sales'], agg: 'none' });
    expect(s).toHaveLength(1);
    expect(s[0].points).toHaveLength(4);
    expect(s[0].points[0]).toEqual({ label: '华东', value: 100 });
  });

  it('agg=none 跳过非数值行', () => {
    const s = buildSeries(COLS, ROWS, { kind: 'line', x: 'region', ys: ['profit'], agg: 'none' });
    expect(s[0].points).toHaveLength(3);
  });

  it('sum 按 X 分组求和，保持首次出现顺序', () => {
    const s = buildSeries(COLS, ROWS, { kind: 'bar', x: 'region', ys: ['sales'], agg: 'sum' });
    expect(s[0].points).toEqual([
      { label: '华东', value: 130 },
      { label: '华北', value: 50 },
      { label: '华南', value: 70 },
    ]);
  });

  it('avg / min / max / count', () => {
    const avg = buildSeries(COLS, ROWS, { kind: 'bar', x: 'region', ys: ['sales'], agg: 'avg' });
    expect(avg[0].points[0].value).toBe(65);
    const min = buildSeries(COLS, ROWS, { kind: 'bar', x: 'region', ys: ['sales'], agg: 'min' });
    expect(min[0].points[0].value).toBe(30);
    const max = buildSeries(COLS, ROWS, { kind: 'bar', x: 'region', ys: ['sales'], agg: 'max' });
    expect(max[0].points[0].value).toBe(100);
    const cnt = buildSeries(COLS, ROWS, { kind: 'bar', x: 'region', ys: ['sales'], agg: 'count' });
    expect(cnt[0].points[0].value).toBe(2);
  });

  it('多 Y 轴', () => {
    const s = buildSeries(COLS, ROWS, {
      kind: 'bar',
      x: 'region',
      ys: ['sales', 'profit'],
      agg: 'sum',
    });
    expect(s).toHaveLength(2);
    expect(s[1].name).toBe('profit');
    expect(s[1].points[0].value).toBe(25);
  });

  it('列不存在返回空', () => {
    expect(buildSeries(COLS, ROWS, { kind: 'bar', x: 'nope', ys: ['sales'], agg: 'sum' })).toEqual(
      [],
    );
    expect(buildSeries(COLS, ROWS, { kind: 'bar', x: 'region', ys: ['nope'], agg: 'sum' })).toEqual(
      [],
    );
  });

  it('空数据不崩', () => {
    const s = buildSeries(COLS, [], { kind: 'bar', x: 'region', ys: ['sales'], agg: 'sum' });
    expect(s[0].points).toEqual([]);
  });
});

describe('valueRange', () => {
  it('包含 0 基线', () => {
    const s = buildSeries(COLS, ROWS, { kind: 'bar', x: 'region', ys: ['sales'], agg: 'sum' });
    const r = valueRange(s);
    expect(r.min).toBe(0);
    expect(r.max).toBe(130);
  });

  it('负值也纳入范围', () => {
    const rows: CellValue[][] = [[T('a'), I(-10)], [T('b'), I(5)]];
    const s = buildSeries(['k', 'v'], rows, { kind: 'bar', x: 'k', ys: ['v'], agg: 'none' });
    const r = valueRange(s);
    expect(r.min).toBe(-10);
    expect(r.max).toBe(5);
  });

  it('全 0 时给一个非零范围', () => {
    const rows: CellValue[][] = [[T('a'), I(0)]];
    const s = buildSeries(['k', 'v'], rows, { kind: 'bar', x: 'k', ys: ['v'], agg: 'none' });
    const r = valueRange(s);
    expect(r.max).toBeGreaterThan(r.min);
  });

  it('空序列不崩', () => {
    expect(valueRange([])).toEqual({ min: 0, max: 1 });
  });
});

describe('niceTicks', () => {
  it('生成整齐刻度', () => {
    const t = niceTicks(0, 130, 5);
    expect(t[0]).toBe(0);
    expect(t[t.length - 1]).toBeGreaterThanOrEqual(130);
    // 步长应一致
    const step = t[1] - t[0];
    for (let i = 2; i < t.length; i++) {
      expect(t[i] - t[i - 1]).toBeCloseTo(step, 6);
    }
  });

  it('负区间', () => {
    const t = niceTicks(-10, 5, 5);
    expect(t[0]).toBeLessThanOrEqual(-10);
    expect(t[t.length - 1]).toBeGreaterThanOrEqual(5);
  });

  it('退化区间', () => {
    expect(niceTicks(5, 5)).toEqual([5]);
  });
});

describe('shortNum', () => {
  it('缩写大数', () => {
    expect(shortNum(1234)).toBe('1.2k');
    expect(shortNum(1_500_000)).toBe('1.5M');
    expect(shortNum(2_000_000_000)).toBe('2.0G');
  });
  it('整数原样', () => {
    expect(shortNum(42)).toBe('42');
    expect(shortNum(0)).toBe('0');
  });
  it('小数保留两位', () => {
    expect(shortNum(1.234)).toBe('1.23');
  });
});

describe('pieSlices', () => {
  it('算百分比', () => {
    const s = buildSeries(COLS, ROWS, { kind: 'pie', x: 'region', ys: ['sales'], agg: 'sum' });
    const p = pieSlices(s);
    expect(p).toHaveLength(3);
    const sum = p.reduce((a, x) => a + x.pct, 0);
    expect(sum).toBeCloseTo(1, 6);
    expect(p[0].pct).toBeCloseTo(130 / 250, 6);
  });

  it('全 0 返回空', () => {
    const rows: CellValue[][] = [[T('a'), I(0)]];
    const s = buildSeries(['k', 'v'], rows, { kind: 'pie', x: 'k', ys: ['v'], agg: 'none' });
    expect(pieSlices(s)).toEqual([]);
  });

  it('空序列返回空', () => {
    expect(pieSlices([])).toEqual([]);
  });
});
