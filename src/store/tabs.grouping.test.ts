import { describe, expect, it } from 'vitest';
import { insertGrouped, type Tab } from './app';

const tab = (id: string, connId?: string): Tab =>
  ({
    id,
    kind: 'query',
    title: id,
    connId,
    sql: '',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
  }) as Tab;

const ids = (tabs: Tab[]) => tabs.map((t) => t.id);

describe('insertGrouped（同连接标签聚合）', () => {
  it('没有同连接标签时追加到末尾', () => {
    const out = insertGrouped([tab('a', 'c1'), tab('b', 'c1')], tab('x', 'c2'));
    expect(ids(out)).toEqual(['a', 'b', 'x']);
  });

  it('插到同连接最后一个标签后面', () => {
    const out = insertGrouped([tab('a', 'c1'), tab('b', 'c2'), tab('c', 'c1')], tab('x', 'c1'));
    expect(ids(out)).toEqual(['a', 'b', 'c', 'x']);
  });

  it('中间插入时不影响其他连接的相对顺序', () => {
    const out = insertGrouped(
      [tab('a', 'c1'), tab('b', 'c1'), tab('c', 'c2'), tab('d', 'c2')],
      tab('x', 'c1'),
    );
    expect(ids(out)).toEqual(['a', 'b', 'x', 'c', 'd']);
  });

  it('无连接归属的标签追加到末尾', () => {
    const out = insertGrouped([tab('a', 'c1')], tab('x'));
    expect(ids(out)).toEqual(['a', 'x']);
  });

  it('空列表直接放进去', () => {
    expect(ids(insertGrouped([], tab('x', 'c1')))).toEqual(['x']);
  });

  it('不修改原数组（zustand 需要新引用才触发渲染）', () => {
    const orig = [tab('a', 'c1')];
    const out = insertGrouped(orig, tab('x', 'c1'));
    expect(orig).toHaveLength(1);
    expect(out).not.toBe(orig);
  });

  it('三个连接交错时各自聚在一起', () => {
    let tabs: Tab[] = [];
    for (const c of ['c1', 'c2', 'c1', 'c3', 'c2', 'c1']) {
      tabs = insertGrouped(tabs, tab(`${c}-${tabs.length}`, c));
    }
    expect(tabs.map((t) => t.connId)).toEqual(['c1', 'c1', 'c1', 'c2', 'c2', 'c3']);
  });
});
