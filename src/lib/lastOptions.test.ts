import { describe, expect, it, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { loadLastOptions, mergeKnown, saveLastOptions, useLastOptions } from './lastOptions';

beforeEach(() => {
  localStorage.clear();
});

describe('mergeKnown', () => {
  it('只保留默认值里声明过的键', () => {
    const out = mergeKnown({ a: 1, b: 2 }, { a: 9, evil: 'x' });
    expect(out).toEqual({ a: 9, b: 2 });
  });

  it('非对象输入退回默认值', () => {
    expect(mergeKnown({ a: 1 }, null)).toEqual({ a: 1 });
    expect(mergeKnown({ a: 1 }, 'x')).toEqual({ a: 1 });
    expect(mergeKnown({ a: 1 }, [1, 2])).toEqual({ a: 1 });
  });

  it('不修改传入的 defaults', () => {
    const d = { a: 1 };
    mergeKnown(d, { a: 2 });
    expect(d.a).toBe(1);
  });
});

describe('load / save', () => {
  it('没存过时返回默认值', () => {
    expect(loadLastOptions('k', { format: 'csv' })).toEqual({ format: 'csv' });
  });

  it('往返一致', () => {
    saveLastOptions('k', { format: 'json' });
    expect(loadLastOptions('k', { format: 'csv' })).toEqual({ format: 'json' });
  });

  it('坏 JSON 不抛异常', () => {
    localStorage.setItem('dbstudio.last.k', '{oops');
    expect(loadLastOptions('k', { format: 'csv' })).toEqual({ format: 'csv' });
  });

  it('新增字段自动补默认值（旧数据兼容）', () => {
    saveLastOptions('k', { format: 'json' });
    expect(loadLastOptions('k', { format: 'csv', compress: true })).toEqual({
      format: 'json',
      compress: true,
    });
  });
});

describe('useLastOptions', () => {
  it('初始值来自存储', () => {
    saveLastOptions('export', { format: 'markdown' });
    const { result } = renderHook(() => useLastOptions('export', { format: 'csv' }));
    expect(result.current[0].format).toBe('markdown');
  });

  it('patch 立即写进 localStorage', () => {
    const { result } = renderHook(() => useLastOptions('export', { format: 'csv' }));
    act(() => result.current[1]({ format: 'json' }));
    expect(result.current[0].format).toBe('json');
    expect(JSON.parse(localStorage.getItem('dbstudio.last.export')!).format).toBe('json');
  });

  it('不同 key 互不干扰', () => {
    const a = renderHook(() => useLastOptions('a', { v: 1 }));
    const b = renderHook(() => useLastOptions('b', { v: 1 }));
    act(() => a.result.current[1]({ v: 2 }));
    expect(a.result.current[0].v).toBe(2);
    expect(b.result.current[0].v).toBe(1);
  });

  it('未知字段被丢弃', () => {
    const { result } = renderHook(() => useLastOptions('k', { v: 1 }));
    act(() => result.current[1]({ evil: 'x' } as never));
    expect(Object.keys(result.current[0])).toEqual(['v']);
  });
});
