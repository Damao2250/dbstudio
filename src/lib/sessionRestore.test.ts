import { beforeEach, describe, expect, it } from 'vitest';
import { clearOpenTabs, loadOpenTabs, saveOpenTabs } from './sessionRestore';
import type { Tab } from '../store/app';

function tab(patch: Partial<Tab>): Tab {
  return {
    id: 't1',
    kind: 'query',
    title: '查询 1',
    sql: 'SELECT 1',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...patch,
  } as Tab;
}

describe('sessionRestore', () => {
  beforeEach(() => localStorage.clear());

  it('只保存有 SQL 的查询标签', () => {
    saveOpenTabs([
      tab({ id: 'a', title: 'A', sql: 'SELECT 1' }),
      tab({ id: 'b', title: 'B', sql: '   ' }),
      tab({ id: 'c', kind: 'data', title: 'C', sql: '' }),
    ]);
    expect(loadOpenTabs()).toEqual([{ title: 'A', sql: 'SELECT 1' }]);
  });

  it('没有可保存标签时清空存储', () => {
    saveOpenTabs([tab({ sql: '' })]);
    expect(loadOpenTabs()).toEqual([]);
    expect(localStorage.getItem('dbstudio.openTabs')).toBeNull();
  });

  it('坏 JSON / 非数组返回空', () => {
    localStorage.setItem('dbstudio.openTabs', '{bad');
    expect(loadOpenTabs()).toEqual([]);
    localStorage.setItem('dbstudio.openTabs', '{"a":1}');
    expect(loadOpenTabs()).toEqual([]);
  });

  it('过滤缺字段的条目，最多 50 条', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ title: `T${i}`, sql: 'SELECT 1' }));
    localStorage.setItem(
      'dbstudio.openTabs',
      JSON.stringify([{ title: 'ok', sql: 'SELECT 1' }, { title: 1 }, ...many]),
    );
    const out = loadOpenTabs();
    expect(out[0]).toEqual({ title: 'ok', sql: 'SELECT 1' });
    expect(out).toHaveLength(50);
  });

  it('clearOpenTabs 清空', () => {
    saveOpenTabs([tab({})]);
    clearOpenTabs();
    expect(loadOpenTabs()).toEqual([]);
  });
});
