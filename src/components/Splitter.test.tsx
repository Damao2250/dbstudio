import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { createElement } from 'react';

import { Splitter } from './Splitter';

/**
 * Splitter：侧栏 / 编辑器分隔条。
 *
 * 注意语义：`vertical=true` 是**竖着的分隔条**（左右拖动改宽度），
 * `vertical=false` 是横着的（上下拖动改高度）。
 */

function setup(over: Partial<Parameters<typeof Splitter>[0]> = {}) {
  const onChange = vi.fn();
  const props = { value: 252, min: 180, max: 520, onChange, ...over };
  const r = render(createElement(Splitter, props));
  return { ...r, onChange, props };
}

const bar = (c: HTMLElement) => c.querySelector('.splitter') as HTMLElement;

const move = (init: MouseEventInit) =>
  act(() => {
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ...init }));
  });
const up = () =>
  act(() => {
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });

beforeEach(() => {
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
});

afterEach(cleanup);

describe('渲染', () => {
  it('默认是横向分隔条（h）', () => {
    const { container } = setup();
    expect(bar(container).className).toContain('splitter');
    expect(bar(container).className).toContain('h');
  });

  it('vertical=true 是竖向分隔条（v）', () => {
    const { container } = setup({ vertical: true });
    expect(bar(container).className).toContain('v');
  });

  it('title 提示对应方向', () => {
    const { container } = setup({ vertical: true });
    expect(bar(container).title).toContain('宽度');
    cleanup();
    const r2 = setup({ vertical: false });
    expect(bar(r2.container).title).toContain('高度');
  });
});

describe('竖向分隔条（改宽度，用 clientX）', () => {
  it('向右拖 48px → 252 + 48', () => {
    const { container, onChange } = setup({ value: 252, vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    move({ clientX: 300 });
    expect(onChange).toHaveBeenCalledWith(300);
  });

  it('向左拖到小于 min 时夹紧', () => {
    const { container, onChange } = setup({ value: 252, min: 180, vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    move({ clientX: 10 });
    expect(onChange).toHaveBeenCalledWith(180);
  });

  it('向右拖到大于 max 时夹紧', () => {
    const { container, onChange } = setup({ value: 252, max: 520, vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    move({ clientX: 9999 });
    expect(onChange).toHaveBeenCalledWith(520);
  });

  it('拖拽时 body 光标是 col-resize', () => {
    const { container } = setup({ vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    expect(document.body.style.cursor).toBe('col-resize');
  });

  it('拖拽时禁用文本选择', () => {
    const { container } = setup({ vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    expect(document.body.style.userSelect).toBe('none');
  });
});

describe('横向分隔条（改高度，用 clientY）', () => {
  it('向下拖 120px → 280 + 120', () => {
    const { container, onChange } = setup({ value: 280, min: 80, max: 600, vertical: false });
    fireEvent.mouseDown(bar(container), { clientY: 280 });
    move({ clientY: 400 });
    expect(onChange).toHaveBeenCalledWith(400);
  });

  it('向上拖到小于 min 时夹紧', () => {
    const { container, onChange } = setup({ value: 280, min: 80, vertical: false });
    fireEvent.mouseDown(bar(container), { clientY: 280 });
    move({ clientY: -500 });
    expect(onChange).toHaveBeenCalledWith(80);
  });

  it('拖拽时 body 光标是 row-resize', () => {
    const { container } = setup({ vertical: false });
    fireEvent.mouseDown(bar(container), { clientY: 280 });
    expect(document.body.style.cursor).toBe('row-resize');
  });
});

describe('拖拽生命周期', () => {
  it('连续 mousemove 每次都回调', () => {
    const { container, onChange } = setup({ vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    move({ clientX: 300 });
    move({ clientX: 350 });
    move({ clientX: 400 });
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([300, 350, 400]);
  });

  it('mouseup 后停止响应', () => {
    const { container, onChange } = setup({ vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    up();
    onChange.mockClear();
    move({ clientX: 400 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('mouseup 后恢复光标和文本选择', () => {
    const { container } = setup({ vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    up();
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
  });

  it('没按下时 mousemove 不触发', () => {
    const { onChange } = setup();
    move({ clientX: 400 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('mousedown 阻止默认行为（不选中文字）', () => {
    const { container } = setup();
    const e = new MouseEvent('mousedown', { clientX: 252, bubbles: true, cancelable: true });
    act(() => {
      bar(container).dispatchEvent(e);
    });
    expect(e.defaultPrevented).toBe(true);
  });

  it('两次独立拖拽互不影响', () => {
    const { container, onChange } = setup({ value: 252, vertical: true });
    fireEvent.mouseDown(bar(container), { clientX: 252 });
    move({ clientX: 300 });
    up();
    onChange.mockClear();
    fireEvent.mouseDown(bar(container), { clientX: 300 });
    move({ clientX: 320 });
    // 第二次的基准是新的 value（252，因为 props 没变）
    expect(onChange).toHaveBeenCalledWith(272);
  });
});
