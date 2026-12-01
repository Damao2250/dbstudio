import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { createElement } from 'react';

/**
 * TabBar：标签栏交互。
 *
 * 覆盖：点击切换、中键关闭、右键菜单、拖拽排序、双击空白新建、
 * 滚轮横向滚动、运行中指示、关闭按钮。
 */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = () => Promise.resolve(null);
  return {
    ...actual,
    api: new Proxy({}, { get: () => noop }),
  };
});

import { TabBar } from './TabBar';
import { useApp } from '../store/app';
import type { Tab } from '../store/app';

const mkTab = (over: Partial<Tab> = {}): Tab =>
  ({
    id: 't1',
    kind: 'query',
    title: 'q',
    sql: '',
    resultSets: [],
    activeSet: 0,
    running: false,
    queryId: null,
    status: '',
    error: null,
    ...over,
  }) as Tab;

function seed(tabs: Tab[], activeId?: string | null) {
  useApp.setState({
    tabs,
    activeTabId: activeId ?? tabs[0]?.id ?? null,
    closedTabs: [],
    session: null,
  });
}

const tabs = () => [...document.querySelectorAll('.tab')] as HTMLElement[];
const menu = () => document.querySelector('.ctx-menu') as HTMLElement | null;

beforeEach(() => {
  seed([]);
});

afterEach(cleanup);

describe('渲染', () => {
  it('无标签时只有新建按钮', () => {
    seed([]);
    const { container } = render(createElement(TabBar));
    expect(tabs()).toHaveLength(0);
    expect(container.querySelector('.tab-new')).toBeTruthy();
  });

  it('每个标签显示标题', () => {
    seed([mkTab({ id: 'a', title: '查询 1' }), mkTab({ id: 'b', title: '查询 2' })]);
    render(createElement(TabBar));
    expect(tabs().map((t) => t.querySelector('.tab-title')?.textContent)).toEqual([
      '查询 1',
      '查询 2',
    ]);
  });

  it('当前标签有 active 类', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'b');
    render(createElement(TabBar));
    expect(tabs()[0].className).not.toContain('active');
    expect(tabs()[1].className).toContain('active');
  });

  it('运行中的标签显示转圈指示', () => {
    seed([mkTab({ id: 'a', running: true })]);
    render(createElement(TabBar));
    expect(document.querySelector('.tab-spin')).toBeTruthy();
  });

  it('不同 kind 用不同图标', () => {
    seed([
      mkTab({ id: 'a', kind: 'query' }),
      mkTab({ id: 'b', kind: 'data' }),
      mkTab({ id: 'c', kind: 'ddl' }),
      mkTab({ id: 'd', kind: 'er' }),
      mkTab({ id: 'e', kind: 'plan' }),
    ]);
    render(createElement(TabBar));
    expect(tabs()).toHaveLength(5);
    // 图标都渲染出来了
    expect(document.querySelectorAll('.tab-icon svg').length).toBe(5);
  });
});

describe('切换', () => {
  it('点击标签切换激活', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    fireEvent.click(tabs()[1]);
    expect(useApp.getState().activeTabId).toBe('b');
  });
});

describe('关闭', () => {
  it('点关闭按钮移除标签', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    fireEvent.click(tabs()[0].querySelector('.tab-close')!);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b']);
  });

  it('中键点击关闭', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    fireEvent(tabs()[0], new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b']);
  });

  it('左键 auxclick 不关闭', () => {
    seed([mkTab({ id: 'a' })], 'a');
    render(createElement(TabBar));
    fireEvent(tabs()[0], new MouseEvent('auxclick', { button: 0, bubbles: true }));
    expect(useApp.getState().tabs).toHaveLength(1);
  });
});

describe('右键菜单', () => {
  it('右键打开菜单并激活该标签', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    fireEvent.contextMenu(tabs()[1], { clientX: 50, clientY: 50 });
    expect(menu()).toBeTruthy();
    expect(useApp.getState().activeTabId).toBe('b');
  });

  it('菜单包含四个操作', () => {
    seed([mkTab({ id: 'a' })], 'a');
    render(createElement(TabBar));
    fireEvent.contextMenu(tabs()[0], { clientX: 50, clientY: 50 });
    const text = menu()!.textContent ?? '';
    expect(text).toContain('关闭');
    expect(text).toContain('关闭其他');
    expect(text).toContain('关闭右侧所有');
    expect(text).toContain('全部关闭');
  });

  it('「关闭其他」只留当前', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' }), mkTab({ id: 'c' })], 'b');
    render(createElement(TabBar));
    fireEvent.contextMenu(tabs()[1], { clientX: 50, clientY: 50 });
    const item = [...menu()!.querySelectorAll(':scope > div')].find(
      (d) => d.textContent === '关闭其他',
    ) as HTMLElement;
    fireEvent.click(item);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b']);
  });

  it('「关闭右侧所有」保留左边', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' }), mkTab({ id: 'c' })], 'a');
    render(createElement(TabBar));
    fireEvent.contextMenu(tabs()[0], { clientX: 50, clientY: 50 });
    const item = [...menu()!.querySelectorAll(':scope > div')].find(
      (d) => d.textContent === '关闭右侧所有',
    ) as HTMLElement;
    fireEvent.click(item);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a']);
  });

  it('最后一个标签的「关闭右侧所有」是 disabled', () => {
    seed([mkTab({ id: 'a' })], 'a');
    render(createElement(TabBar));
    fireEvent.contextMenu(tabs()[0], { clientX: 50, clientY: 50 });
    const item = [...menu()!.querySelectorAll(':scope > div')].find(
      (d) => d.textContent === '关闭右侧所有',
    ) as HTMLElement;
    expect(item.className).toContain('disabled');
    fireEvent.click(item);
    expect(useApp.getState().tabs).toHaveLength(1);
  });

  it('「全部关闭」清空', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    fireEvent.contextMenu(tabs()[0], { clientX: 50, clientY: 50 });
    const item = [...menu()!.querySelectorAll(':scope > div')].find(
      (d) => d.textContent === '全部关闭',
    ) as HTMLElement;
    fireEvent.click(item);
    expect(useApp.getState().tabs).toHaveLength(0);
  });

  it('点遮罩关闭菜单', () => {
    seed([mkTab({ id: 'a' })], 'a');
    render(createElement(TabBar));
    fireEvent.contextMenu(tabs()[0], { clientX: 50, clientY: 50 });
    fireEvent.click(document.querySelector('.menu-mask')!);
    expect(menu()).toBeNull();
  });
});

describe('拖拽排序', () => {
  it('拖到另一个标签上换位', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' }), mkTab({ id: 'c' })], 'a');
    render(createElement(TabBar));
    const [a, , c] = tabs();
    fireEvent.dragStart(a, { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    fireEvent.dragOver(c, { dataTransfer: { dropEffect: '' } });
    fireEvent.drop(c, { dataTransfer: { dropEffect: '' } });
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b', 'c', 'a']);
  });

  it('拖到自己身上不变', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    const [a] = tabs();
    fireEvent.dragStart(a, { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    fireEvent.drop(a, { dataTransfer: { dropEffect: '' } });
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('dragOver 给目标加高亮类', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    const [a, b] = tabs();
    fireEvent.dragStart(a, { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    fireEvent.dragOver(b, { dataTransfer: { dropEffect: '' } });
    expect(tabs()[1].className).toContain('drag-over');
  });

  it('dragEnd 清掉高亮', () => {
    seed([mkTab({ id: 'a' }), mkTab({ id: 'b' })], 'a');
    render(createElement(TabBar));
    const [a, b] = tabs();
    fireEvent.dragStart(a, { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    fireEvent.dragOver(b, { dataTransfer: { dropEffect: '' } });
    fireEvent.dragEnd(a);
    expect(tabs()[1].className).not.toContain('drag-over');
  });
});

describe('新建', () => {
  it('点 + 按钮新建查询', () => {
    seed([]);
    const { container } = render(createElement(TabBar));
    fireEvent.click(container.querySelector('.tab-new')!);
    expect(useApp.getState().tabs).toHaveLength(1);
    expect(useApp.getState().tabs[0].kind).toBe('query');
  });

  it('双击空白处新建查询', () => {
    seed([mkTab({ id: 'a' })], 'a');
    const { container } = render(createElement(TabBar));
    const bar = container.querySelector('.tabbar')!;
    fireEvent.doubleClick(bar);
    expect(useApp.getState().tabs).toHaveLength(2);
  });

  it('双击标签本身不新建', () => {
    seed([mkTab({ id: 'a' })], 'a');
    render(createElement(TabBar));
    fireEvent.doubleClick(tabs()[0]);
    expect(useApp.getState().tabs).toHaveLength(1);
  });
});

describe('滚轮横向滚动', () => {
  it('内容溢出时滚轮改 scrollLeft', () => {
    seed([mkTab({ id: 'a' })]);
    const { container } = render(createElement(TabBar));
    const bar = container.querySelector('.tabbar') as HTMLElement;
    Object.defineProperty(bar, 'scrollWidth', { configurable: true, value: 1000 });
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 200 });
    bar.scrollLeft = 0;
    act(() => {
      bar.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
    });
    expect(bar.scrollLeft).toBe(100);
  });

  it('内容不溢出时不动', () => {
    seed([mkTab({ id: 'a' })]);
    const { container } = render(createElement(TabBar));
    const bar = container.querySelector('.tabbar') as HTMLElement;
    Object.defineProperty(bar, 'scrollWidth', { configurable: true, value: 100 });
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 200 });
    bar.scrollLeft = 0;
    act(() => {
      bar.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
    });
    expect(bar.scrollLeft).toBe(0);
  });
});

describe('未保存标记', () => {
  it('查询内容与 savedSql 不同时显示脏标记', () => {
    seed([mkTab({ id: 'a', sql: 'SELECT 1', savedSql: 'SELECT 0' })]);
    render(createElement(TabBar));
    expect(tabs()[0].querySelector('.tab-dirty')).toBeTruthy();
  });

  it('已保存的查询不显示脏标记', () => {
    seed([mkTab({ id: 'a', sql: 'SELECT 1', savedSql: 'SELECT 1' })]);
    render(createElement(TabBar));
    expect(tabs()[0].querySelector('.tab-dirty')).toBeNull();
  });
});
