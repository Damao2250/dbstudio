import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { createElement } from 'react';
import { useUi } from '../lib/ui';
import type { QueryParamSpec, QueryParamValue } from '../lib/ui';
import { QueryParamsDialog } from './QueryParamsDialog';

/**
 * 查询参数填写框（Navicat 第 8 章「查询 → 参数」）。
 */

const SPECS: QueryParamSpec[] = [
  { name: 'id', pos: 30 },
  { name: 'name', pos: 45 },
];

beforeEach(() => {
  useUi.setState({ queryParamsReq: null });
});

afterEach(cleanup);

/** 打开对话框，返回一个能拿到结果的 promise */
function open(params: QueryParamSpec[] = SPECS) {
  let result: QueryParamValue[] | null | undefined;
  act(() => {
    void useUi.getState().askQueryParams('SELECT :id, :name', params).then((v) => {
      result = v;
    });
  });
  return () => result;
}

describe('QueryParamsDialog', () => {
  it('没有请求时不渲染', () => {
    const r = render(createElement(QueryParamsDialog));
    expect(r.container.querySelector('.param-modal')).toBeNull();
  });

  it('列出全部参数名', () => {
    open();
    const r = render(createElement(QueryParamsDialog));
    expect(r.getByText(':id')).toBeTruthy();
    expect(r.getByText(':name')).toBeTruthy();
    expect(r.getByText(/2 个参数/)).toBeTruthy();
  });

  it('默认类型是「自动」', () => {
    open();
    const r = render(createElement(QueryParamsDialog));
    const selects = r.container.querySelectorAll('select');
    expect([...selects].map((s) => (s as HTMLSelectElement).value)).toEqual(['auto', 'auto']);
  });

  it('填写后确认，返回 name/value/type', async () => {
    const get = open();
    const r = render(createElement(QueryParamsDialog));

    const inputs = r.container.querySelectorAll<HTMLInputElement>('.param-row input');
    fireEvent.change(inputs[0], { target: { value: '7' } });
    fireEvent.change(inputs[1], { target: { value: "O'Brien" } });
    fireEvent.click(r.getByText('执行'));

    await waitFor(() =>
      expect(get()).toEqual([
        { name: 'id', value: '7', type: 'auto' },
        { name: 'name', value: "O'Brien", type: 'auto' },
      ]),
    );
  });

  it('取消返回 null', async () => {
    const get = open();
    const r = render(createElement(QueryParamsDialog));
    fireEvent.click(r.getByText('取消'));
    await waitFor(() => expect(get()).toBeNull());
  });

  it('点遮罩也取消', async () => {
    const get = open();
    const r = render(createElement(QueryParamsDialog));
    fireEvent.click(r.container.querySelector('.dialog-overlay')!);
    await waitFor(() => expect(get()).toBeNull());
  });

  it('切换成 NULL 时输入框禁用', () => {
    open();
    const r = render(createElement(QueryParamsDialog));
    const selects = r.container.querySelectorAll<HTMLSelectElement>('.param-row select');
    fireEvent.change(selects[0], { target: { value: 'null' } });

    const inputs = r.container.querySelectorAll<HTMLInputElement>('.param-row input');
    expect(inputs[0].disabled).toBe(true);
    expect(inputs[0].placeholder).toBe('（NULL）');
  });

  it('类型选择会带进返回值', async () => {
    const get = open([{ name: 'zip', pos: 7 }]);
    const r = render(createElement(QueryParamsDialog));
    const input = r.container.querySelector<HTMLInputElement>('.param-row input')!;
    fireEvent.change(input, { target: { value: '007' } });
    fireEvent.change(r.container.querySelector('.param-row select')!, {
      target: { value: 'text' },
    });
    fireEvent.click(r.getByText('执行'));
    await waitFor(() =>
      expect(get()).toEqual([{ name: 'zip', value: '007', type: 'text' }]),
    );
  });

  it('在输入框按 Enter 直接执行', async () => {
    const get = open([{ name: 'id', pos: 7 }]);
    const r = render(createElement(QueryParamsDialog));
    const input = r.container.querySelector<HTMLInputElement>('.param-row input')!;
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(get()).toEqual([{ name: 'id', value: '1', type: 'auto' }]),
    );
  });

  it('重新打开会清空上一次的输入', () => {
    open([{ name: 'id', pos: 7 }]);
    const r = render(createElement(QueryParamsDialog));
    const input = r.container.querySelector<HTMLInputElement>('.param-row input')!;
    fireEvent.change(input, { target: { value: '999' } });
    expect(input.value).toBe('999');

    act(() => useUi.getState().resolveQueryParams(null));
    open([{ name: 'id', pos: 7 }]);
    r.rerender(createElement(QueryParamsDialog));
    const again = r.container.querySelector<HTMLInputElement>('.param-row input')!;
    expect(again.value).toBe('');
  });
});
