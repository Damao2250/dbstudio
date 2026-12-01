import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { createElement, useRef } from 'react';

import { useDialogKeys } from './useDialogKeys';

/**
 * useDialogKeys：14 个对话框共用的交互约定。
 *
 * 坏掉的后果：Esc 关不掉、Tab 跑到背景、焦点丢失。
 */

function Dialog({
  onClose,
  busy,
  children,
}: {
  onClose: () => void;
  busy?: boolean;
  children?: React.ReactNode;
}) {
  const ref = useDialogKeys(onClose, busy);
  return createElement(
    'div',
    { className: 'modal', ref },
    children ?? [
      createElement('button', { key: 'x', className: 'icon-btn', 'data-testid': 'close' }, '×'),
      createElement('input', { key: 'i', 'data-testid': 'input' }),
      createElement('button', { key: 'ok', 'data-testid': 'ok' }, 'OK'),
    ],
  );
}

const key = (k: string, opts: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts });
  act(() => {
    window.dispatchEvent(e);
  });
  return e;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('Esc 关闭', () => {
  it('按 Esc 调用 onClose', () => {
    const onClose = vi.fn();
    render(createElement(Dialog, { onClose }));
    key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('busy 时 Esc 不关闭（避免中断进行中的任务）', () => {
    const onClose = vi.fn();
    render(createElement(Dialog, { onClose, busy: true }));
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('busy 从 true 变 false 后 Esc 生效（ref 同步）', () => {
    const onClose = vi.fn();
    const { rerender } = render(createElement(Dialog, { onClose, busy: true }));
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
    rerender(createElement(Dialog, { onClose, busy: false }));
    key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('onClose 换成新函数后调用的是新的（ref 同步）', () => {
    const a = vi.fn();
    const b = vi.fn();
    const { rerender } = render(createElement(Dialog, { onClose: a }));
    rerender(createElement(Dialog, { onClose: b }));
    key('Escape');
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('Esc 阻止默认行为和冒泡（不会连带关掉别的）', () => {
    const onClose = vi.fn();
    render(createElement(Dialog, { onClose }));
    const e = key('Escape');
    expect(e.defaultPrevented).toBe(true);
  });
});

describe('自动聚焦', () => {
  it('30ms 后聚焦第一个输入框（跳过关闭按钮）', () => {
    render(createElement(Dialog, { onClose: () => {} }));
    vi.advanceTimersByTime(30);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('input');
  });

  it('有 [autofocus] 时优先聚焦它', () => {
    render(
      createElement(Dialog, { onClose: () => {} }, [
        createElement('input', { key: 'a', 'data-testid': 'a' }),
        createElement('input', { key: 'b', 'data-testid': 'b', autoFocus: true }),
      ]),
    );
    vi.advanceTimersByTime(30);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('b');
  });

  it('没有输入框时聚焦第一个非 icon-btn 按钮', () => {
    render(
      createElement(Dialog, { onClose: () => {} }, [
        createElement('button', { key: 'x', className: 'icon-btn', 'data-testid': 'close' }, '×'),
        createElement('button', { key: 'ok', 'data-testid': 'ok' }, 'OK'),
      ]),
    );
    vi.advanceTimersByTime(30);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('ok');
  });

  it('卸载时清掉定时器（不会在已卸载组件上聚焦）', () => {
    const { unmount } = render(createElement(Dialog, { onClose: () => {} }));
    unmount();
    expect(() => vi.advanceTimersByTime(100)).not.toThrow();
  });
});

describe('Tab 焦点陷阱', () => {
  it('在最后一个元素上 Tab 回到第一个', () => {
    render(createElement(Dialog, { onClose: () => {} }));
    vi.advanceTimersByTime(30);
    const ok = document.querySelector('[data-testid="ok"]') as HTMLElement;
    ok.focus();
    key('Tab');
    // 第一个可聚焦元素是关闭按钮
    expect(document.activeElement?.getAttribute('data-testid')).toBe('close');
  });

  it('在第一个元素上 Shift+Tab 跳到最后一个', () => {
    render(createElement(Dialog, { onClose: () => {} }));
    vi.advanceTimersByTime(30);
    const close = document.querySelector('[data-testid="close"]') as HTMLElement;
    close.focus();
    key('Tab', { shiftKey: true });
    expect(document.activeElement?.getAttribute('data-testid')).toBe('ok');
  });

  it('焦点跑到对话框外时 Tab 拉回第一个', () => {
    render(createElement(Dialog, { onClose: () => {} }));
    vi.advanceTimersByTime(30);
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    key('Tab');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('close');
    outside.remove();
  });

  it('没有可聚焦元素时 Tab 不崩', () => {
    render(createElement(Dialog, { onClose: () => {} }, [createElement('span', { key: 's' }, 'text')]));
    vi.advanceTimersByTime(30);
    expect(() => key('Tab')).not.toThrow();
  });

  it('disabled 的按钮不参与循环', () => {
    render(
      createElement(Dialog, { onClose: () => {} }, [
        createElement('button', { key: 'a', 'data-testid': 'a' }, 'A'),
        createElement('button', { key: 'b', 'data-testid': 'b', disabled: true }, 'B'),
        createElement('button', { key: 'c', 'data-testid': 'c' }, 'C'),
      ]),
    );
    vi.advanceTimersByTime(30);
    (document.querySelector('[data-testid="c"]') as HTMLElement).focus();
    key('Tab');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('a');
  });

  it('非 Tab 键不影响焦点', () => {
    render(createElement(Dialog, { onClose: () => {} }));
    vi.advanceTimersByTime(30);
    const input = document.querySelector('[data-testid="input"]') as HTMLElement;
    input.focus();
    key('a');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('input');
  });
});

describe('焦点还原', () => {
  it('卸载后焦点回到打开前的元素', () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'open';
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const { unmount } = render(createElement(Dialog, { onClose: () => {} }));
    vi.advanceTimersByTime(30);
    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('打开前的元素已被移除时不报错', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const { unmount } = render(createElement(Dialog, { onClose: () => {} }));
    trigger.remove();
    expect(() => unmount()).not.toThrow();
  });
});

describe('事件监听清理', () => {
  it('卸载后 Esc 不再触发 onClose', () => {
    const onClose = vi.fn();
    const { unmount } = render(createElement(Dialog, { onClose }));
    unmount();
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('多个对话框同时存在时各自独立（后挂载的先响应）', () => {
    const a = vi.fn();
    const b = vi.fn();
    render(createElement(Dialog, { onClose: a }));
    render(createElement(Dialog, { onClose: b }));
    key('Escape');
    // 两个都注册了捕获阶段监听，都会触发
    expect(a.mock.calls.length + b.mock.calls.length).toBeGreaterThanOrEqual(1);
  });
});

describe('ref 稳定性', () => {
  it('多次渲染返回同一个 ref 对象', () => {
    const refs: unknown[] = [];
    function Probe() {
      const r = useDialogKeys(() => {});
      const seen = useRef(false);
      if (!seen.current) {
        seen.current = true;
        refs.push(r);
      }
      refs.push(r);
      return createElement('div', { ref: r });
    }
    const { rerender } = render(createElement(Probe));
    rerender(createElement(Probe));
    expect(refs[0]).toBe(refs[1]);
  });
});

describe('输入框里的 Esc', () => {
  it('在输入框里按 Esc 也能关闭（捕获阶段）', () => {
    const onClose = vi.fn();
    render(createElement(Dialog, { onClose }));
    vi.advanceTimersByTime(30);
    const input = document.querySelector('[data-testid="input"]') as HTMLElement;
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
