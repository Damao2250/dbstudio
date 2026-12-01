import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { createElement } from 'react';

import { ErrorBoundary } from './ErrorBoundary';

/**
 * ErrorBoundary：崩溃兜底。
 *
 * 这是「一个组件崩了不能白屏」的最后一道防线，必须验证它真的能接住。
 */

function Boom({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error('组件炸了');
  return createElement('div', { 'data-testid': 'ok' }, '正常内容');
}

let origError: typeof console.error;
let logged: unknown[][] = [];

beforeEach(() => {
  origError = console.error;
  logged = [];
  console.error = (...a: unknown[]) => {
    logged.push(a);
  };
});

afterEach(() => {
  console.error = origError;
  cleanup();
});

describe('正常渲染', () => {
  it('子组件不抛错时原样渲染', () => {
    const { container } = render(
      createElement(ErrorBoundary, null, createElement(Boom, { shouldThrow: false })),
    );
    expect(container.textContent).toBe('正常内容');
    expect(container.querySelector('.crash-panel')).toBeNull();
  });
});

describe('捕获错误', () => {
  it('子组件抛错时显示兜底 UI 而不是白屏', () => {
    const { container } = render(
      createElement(ErrorBoundary, null, createElement(Boom, { shouldThrow: true })),
    );
    expect(container.querySelector('.crash-panel')).toBeTruthy();
    expect(container.textContent).toContain('界面出错了');
    expect(container.textContent).toContain('组件炸了');
  });

  it('带 label 时标题显示具体区域', () => {
    const { container } = render(
      createElement(ErrorBoundary, {
        label: '查询生成器',
        children: createElement(Boom, { shouldThrow: true }),
      }),
    );
    expect(container.textContent).toContain('查询生成器出错了');
  });

  it('错误信息可读（不是 [object Object]）', () => {
    const { container } = render(
      createElement(ErrorBoundary, null, createElement(Boom, { shouldThrow: true })),
    );
    expect(container.querySelector('.crash-msg')?.textContent).toBe('组件炸了');
  });

  it('技术细节可展开', () => {
    const { container } = render(
      createElement(ErrorBoundary, null, createElement(Boom, { shouldThrow: true })),
    );
    const details = container.querySelector('.crash-detail');
    expect(details).toBeTruthy();
    expect(details?.querySelector('pre')?.textContent).toContain('组件炸了');
  });

  it('把错误打到 console.error（方便用户反馈时贴日志）', () => {
    render(createElement(ErrorBoundary, null, createElement(Boom, { shouldThrow: true })));
    // React 自己会打一条，我们的 componentDidCatch 再打一条
    const all = logged.flat().map(String).join('\n');
    expect(all).toContain('渲染失败');
    expect(all).toContain('组件炸了');
  });

  it('label 出现在日志里', () => {
    render(
      createElement(ErrorBoundary, {
        label: '备份',
        children: createElement(Boom, { shouldThrow: true }),
      }),
    );
    const all = logged.flat().map(String).join('\n');
    expect(all).toContain('备份渲染失败');
  });

  it('日志里带组件栈（定位到具体组件）', () => {
    render(createElement(ErrorBoundary, null, createElement(Boom, { shouldThrow: true })));
    const all = logged.flat().map(String).join('\n');
    expect(all).toContain('Boom');
  });
});

describe('恢复', () => {
  it('点「重试」清掉错误并重新渲染子组件', () => {
    let shouldThrow = true;
    function Toggle() {
      if (shouldThrow) throw new Error('boom');
      return createElement('div', { 'data-testid': 'ok' }, '恢复了');
    }
    const { container } = render(createElement(ErrorBoundary, null, createElement(Toggle)));
    expect(container.querySelector('.crash-panel')).toBeTruthy();

    shouldThrow = false;
    const retry = [...container.querySelectorAll('.crash-actions button')].find(
      (b) => b.textContent === '重试',
    ) as HTMLElement;
    fireEvent.click(retry);
    expect(container.textContent).toBe('恢复了');
    expect(container.querySelector('.crash-panel')).toBeNull();
  });

  it('「重新加载界面」调用 location.reload', () => {
    const reload = vi.fn();
    const orig = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...orig, reload },
    });

    const { container } = render(
      createElement(ErrorBoundary, null, createElement(Boom, { shouldThrow: true })),
    );
    const btn = [...container.querySelectorAll('.crash-actions button')].find(
      (b) => b.textContent === '重新加载界面',
    ) as HTMLElement;
    fireEvent.click(btn);
    expect(reload).toHaveBeenCalled();

    Object.defineProperty(window, 'location', { configurable: true, value: orig });
  });
});

describe('自定义兜底', () => {
  it('传 fallback 时用它渲染', () => {
    const { container } = render(
      createElement(ErrorBoundary, {
        fallback: (err: Error) => createElement('div', { className: 'my-fallback' }, err.message),
        children: createElement(Boom, { shouldThrow: true }),
      }),
    );
    expect(container.querySelector('.my-fallback')?.textContent).toBe('组件炸了');
    expect(container.querySelector('.crash-panel')).toBeNull();
  });

  it('fallback 拿到 reset 函数', () => {
    let resetFn: (() => void) | null = null;
    render(
      createElement(ErrorBoundary, {
        fallback: (_err: Error, reset: () => void) => {
          resetFn = reset;
          return createElement('div', null, 'custom');
        },
        children: createElement(Boom, { shouldThrow: true }),
      }),
    );
    expect(typeof resetFn).toBe('function');
  });
});

describe('边界隔离', () => {
  it('一个边界崩了不影响兄弟边界', () => {
    const { container } = render(
      createElement(
        'div',
        null,
        createElement(ErrorBoundary, {
          label: 'A',
          children: createElement(Boom, { shouldThrow: true }),
        }),
        createElement(ErrorBoundary, {
          label: 'B',
          children: createElement(Boom, { shouldThrow: false }),
        }),
      ),
    );
    expect(container.textContent).toContain('A出错了');
    expect(container.textContent).toContain('正常内容');
  });

  it('嵌套边界：内层接住，外层不受影响', () => {
    const { container } = render(
      createElement(ErrorBoundary, {
        label: '外层',
        children: createElement(
          'div',
          null,
          createElement(ErrorBoundary, {
            label: '内层',
            children: createElement(Boom, { shouldThrow: true }),
          }),
          createElement('span', null, '外层其他内容'),
        ),
      }),
    );
    expect(container.textContent).toContain('内层出错了');
    expect(container.textContent).toContain('外层其他内容');
    expect(container.textContent).not.toContain('外层出错了');
  });
});
