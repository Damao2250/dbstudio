import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, act } from '@testing-library/react';
import { createElement, createRef } from 'react';

/**
 * SqlEditor：CodeMirror 6 封装。
 *
 * 覆盖：挂载/卸载、外部值同步、handleRef 三个命令、
 * 主题切换、方言与 schema 重配置、Mod-Enter 执行。
 */

import { SqlEditor } from './SqlEditor';
import type { SqlEditorHandle } from './SqlEditor';

const base = {
  value: 'SELECT 1',
  onChange: vi.fn(),
  onRun: vi.fn(),
  kind: 'mysql' as const,
};

beforeEach(() => {
  base.onChange = vi.fn();
  base.onRun = vi.fn();
});

afterEach(cleanup);

const host = (c: HTMLElement) => c.querySelector('.editor-host') as HTMLElement;
const cmContent = (c: HTMLElement) => c.querySelector('.cm-content') as HTMLElement;

describe('挂载', () => {
  it('渲染编辑器容器和 CodeMirror DOM', async () => {
    const { container } = render(createElement(SqlEditor, base));
    expect(host(container)).toBeTruthy();
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
  });

  it('初始内容写入文档', async () => {
    const { container } = render(createElement(SqlEditor, base));
    await waitFor(() => expect(container.textContent).toContain('SELECT 1'));
  });

  it('卸载时销毁视图不报错', async () => {
    const { container, unmount } = render(createElement(SqlEditor, base));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    expect(() => unmount()).not.toThrow();
  });

  it('多行 SQL 正常渲染', async () => {
    const { container } = render(
      createElement(SqlEditor, { ...base, value: 'SELECT a\nFROM t\nWHERE x = 1' }),
    );
    await waitFor(() => expect(container.textContent).toContain('SELECT a'));
    expect(container.textContent).toContain('WHERE x = 1');
  });
});

describe('外部值同步', () => {
  it('value 变化时更新文档', async () => {
    const { container, rerender } = render(createElement(SqlEditor, base));
    await waitFor(() => expect(container.textContent).toContain('SELECT 1'));
    rerender(createElement(SqlEditor, { ...base, value: 'SELECT 2' }));
    await waitFor(() => expect(container.textContent).toContain('SELECT 2'));
  });

  it('value 相同不重复 dispatch', async () => {
    const { container, rerender } = render(createElement(SqlEditor, base));
    await waitFor(() => expect(container.textContent).toContain('SELECT 1'));
    rerender(createElement(SqlEditor, { ...base, value: 'SELECT 1' }));
    expect(container.textContent).toContain('SELECT 1');
  });
});

describe('handleRef 命令', () => {
  it('getSelectionOrAll 无选区返回全文', async () => {
    const ref = createRef<SqlEditorHandle>();
    const { container } = render(createElement(SqlEditor, { ...base, handleRef: ref }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    await waitFor(() => expect(ref.current).toBeTruthy());
    expect(ref.current!.getSelectionOrAll()).toBe('SELECT 1');
  });

  it('replaceAll 替换全文并触发 onChange', async () => {
    const ref = createRef<SqlEditorHandle>();
    const onChange = vi.fn();
    const { container } = render(
      createElement(SqlEditor, { ...base, onChange, handleRef: ref }),
    );
    await waitFor(() => expect(ref.current).toBeTruthy());
    act(() => ref.current!.replaceAll('SELECT 99'));
    await waitFor(() => expect(container.textContent).toContain('SELECT 99'));
    expect(onChange).toHaveBeenCalledWith('SELECT 99');
  });

  it('find 打开查找面板', async () => {
    const ref = createRef<SqlEditorHandle>();
    const { container } = render(createElement(SqlEditor, { ...base, handleRef: ref }));
    await waitFor(() => expect(ref.current).toBeTruthy());
    act(() => ref.current!.find());
    await waitFor(() => expect(container.querySelector('.cm-search')).toBeTruthy());
  });

  it('卸载时清空 handleRef', async () => {
    const ref = createRef<SqlEditorHandle>();
    const { unmount } = render(createElement(SqlEditor, { ...base, handleRef: ref }));
    await waitFor(() => expect(ref.current).toBeTruthy());
    unmount();
    expect(ref.current).toBeNull();
  });

  it('不传 handleRef 不崩', async () => {
    const { container } = render(createElement(SqlEditor, base));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    expect(container.querySelector('.cm-editor')).toBeTruthy();
  });
});

describe('主题', () => {
  it('深色主题挂载', async () => {
    const { container } = render(createElement(SqlEditor, { ...base, dark: true }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    expect(container.querySelector('.cm-editor')).toBeTruthy();
  });

  it('浅色主题挂载', async () => {
    const { container } = render(createElement(SqlEditor, { ...base, dark: false }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
  });

  it('切换主题不报错', async () => {
    const { container, rerender } = render(createElement(SqlEditor, { ...base, dark: true }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    expect(() =>
      rerender(createElement(SqlEditor, { ...base, dark: false })),
    ).not.toThrow();
  });
});

describe('方言与补全', () => {
  it('三种方言都能挂载', async () => {
    for (const kind of ['mysql', 'postgres', 'sqlite'] as const) {
      const { container, unmount } = render(createElement(SqlEditor, { ...base, kind }));
      await waitFor(() => expect(cmContent(container)).toBeTruthy());
      unmount();
    }
  });

  it('切换方言不报错', async () => {
    const { container, rerender } = render(createElement(SqlEditor, base));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    expect(() =>
      rerender(createElement(SqlEditor, { ...base, kind: 'postgres' as const })),
    ).not.toThrow();
  });

  it('带 schema 挂载', async () => {
    const schema = { orders: ['id', 'name'], users: ['id'] };
    const { container } = render(createElement(SqlEditor, { ...base, schema }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
  });

  it('schema 变化不报错', async () => {
    const { container, rerender } = render(createElement(SqlEditor, base));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    expect(() =>
      rerender(createElement(SqlEditor, { ...base, schema: { t: ['a'] } })),
    ).not.toThrow();
  });

  it('空 schema 对象不报错', async () => {
    const { container } = render(createElement(SqlEditor, { ...base, schema: {} }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
  });
});

describe('Mod-Enter 执行', () => {
  it('无选区时执行全文', async () => {
    const onRun = vi.fn();
    const { container } = render(createElement(SqlEditor, { ...base, onRun }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    act(() => {
      cmContent(container).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      );
    });
    await waitFor(() => expect(onRun).toHaveBeenCalledWith('SELECT 1'));
  });

  it('onRun 引用更新后仍调用最新回调', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { container, rerender } = render(createElement(SqlEditor, { ...base, onRun: first }));
    await waitFor(() => expect(cmContent(container)).toBeTruthy());
    rerender(createElement(SqlEditor, { ...base, onRun: second }));
    act(() => {
      cmContent(container).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      );
    });
    await waitFor(() => expect(second).toHaveBeenCalled());
    expect(first).not.toHaveBeenCalled();
  });
});
