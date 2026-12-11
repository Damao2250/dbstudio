import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * DialogHost：全局确认框 + Toast + 关于。
 *
 * 这是所有危险操作的最后一道确认，坏掉的话删除/清空会静默执行。
 */

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: () => Promise.resolve('0.3.0'),
}));

import { DialogHost } from './DialogHost';
import { confirmDialog, toast, useUi } from '../lib/ui';

beforeEach(() => {
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
});

afterEach(cleanup);

describe('确认框', () => {
  it('没有请求时不渲染', () => {
    const { container } = render(createElement(DialogHost));
    expect(container.querySelector('.confirm-modal')).toBeNull();
  });

  it('有请求时显示标题和消息', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      void confirmDialog({ title: '删除连接', message: '确定删除？' });
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    expect(container.textContent).toContain('删除连接');
    expect(container.textContent).toContain('确定删除？');
  });

  it('默认按钮文案是「取消 / 确定」', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      void confirmDialog({ title: 't', message: 'm' });
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    const btns = [...container.querySelectorAll('.dialog-footer button')].map((b) => b.textContent);
    expect(btns).toEqual(['取消', '确定']);
  });

  it('自定义按钮文案', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      void confirmDialog({ title: 't', message: 'm', okText: '删除', cancelText: '留下' });
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    const btns = [...container.querySelectorAll('.dialog-footer button')].map((b) => b.textContent);
    expect(btns).toEqual(['留下', '删除']);
  });

  it('danger 时确认按钮用 danger 样式', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      void confirmDialog({ title: 't', message: 'm', danger: true });
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    const ok = [...container.querySelectorAll('.dialog-footer button')][1];
    expect(ok.className).toContain('danger');
  });

  it('点确定 resolve(true)', async () => {
    const { container } = render(createElement(DialogHost));
    let result: boolean | null = null;
    act(() => {
      void confirmDialog({ title: 't', message: 'm' }).then((v) => (result = v));
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('.dialog-footer button')][1]);
    await waitFor(() => expect(result).toBe(true));
  });

  it('点取消 resolve(false)', async () => {
    const { container } = render(createElement(DialogHost));
    let result: boolean | null = null;
    act(() => {
      void confirmDialog({ title: 't', message: 'm' }).then((v) => (result = v));
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('.dialog-footer button')][0]);
    await waitFor(() => expect(result).toBe(false));
  });

  it('点遮罩 resolve(false)', async () => {
    const { container } = render(createElement(DialogHost));
    let result: boolean | null = null;
    act(() => {
      void confirmDialog({ title: 't', message: 'm' }).then((v) => (result = v));
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    fireEvent.click(container.querySelector('.dialog-overlay')!);
    await waitFor(() => expect(result).toBe(false));
  });

  it('点对话框内部不关闭', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      void confirmDialog({ title: 't', message: 'm' });
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    fireEvent.click(container.querySelector('.confirm-modal')!);
    expect(useUi.getState().confirmReq).toBeTruthy();
  });

  it('Esc 等于取消', async () => {
    const { container } = render(createElement(DialogHost));
    let result: boolean | null = null;
    act(() => {
      void confirmDialog({ title: 't', message: 'm' }).then((v) => (result = v));
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await waitFor(() => expect(result).toBe(false));
  });

  it('Enter 等于确定', async () => {
    const { container } = render(createElement(DialogHost));
    let result: boolean | null = null;
    act(() => {
      void confirmDialog({ title: 't', message: 'm' }).then((v) => (result = v));
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await waitFor(() => expect(result).toBe(true));
  });

  it('确认后对话框消失', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      void confirmDialog({ title: 't', message: 'm' });
    });
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeTruthy());
    fireEvent.click([...container.querySelectorAll('.dialog-footer button')][1]);
    await waitFor(() => expect(container.querySelector('.confirm-modal')).toBeNull());
  });

  it('没有请求时按 Esc/Enter 不崩', () => {
    render(createElement(DialogHost));
    expect(() => {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      });
    }).not.toThrow();
  });
});

describe('Toast', () => {
  it('渲染消息和 kind 类', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      toast('保存成功', 'success');
    });
    await waitFor(() => expect(container.querySelector('.toast')).toBeTruthy());
    expect(container.querySelector('.toast')?.className).toContain('success');
    expect(container.textContent).toContain('保存成功');
  });

  it('多条 toast 按顺序堆叠', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      toast('a');
      toast('b');
      toast('c');
    });
    await waitFor(() => expect(container.querySelectorAll('.toast').length).toBe(3));
    expect([...container.querySelectorAll('.toast')].map((t) => t.textContent)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('点 toast 关闭它', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      toast('a');
      toast('b');
    });
    await waitFor(() => expect(container.querySelectorAll('.toast').length).toBe(2));
    fireEvent.click(container.querySelector('.toast')!);
    await waitFor(() => expect(container.querySelectorAll('.toast').length).toBe(1));
    expect(container.textContent).toContain('b');
  });
});

describe('关于', () => {
  it('aboutOpen 时显示版本和许可', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      useUi.getState().setAboutOpen(true);
    });
    await waitFor(() => expect(container.textContent).toContain('关于 DB Studio'));
    expect(container.textContent).toContain('MIT License');
    expect(container.textContent).toContain('Tauri 2');
  });

  it('版本号从 Tauri 取', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      useUi.getState().setAboutOpen(true);
    });
    await waitFor(() => expect(container.textContent).toContain('0.3.0'));
  });

  it('点关闭按钮收起', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      useUi.getState().setAboutOpen(true);
    });
    await waitFor(() => expect(container.textContent).toContain('关于 DB Studio'));
    const close = [...container.querySelectorAll('.dialog-footer button')].find(
      (b) => b.textContent === '关闭',
    ) as HTMLElement;
    fireEvent.click(close);
    await waitFor(() => expect(useUi.getState().aboutOpen).toBe(false));
  });

  it('点遮罩收起', async () => {
    const { container } = render(createElement(DialogHost));
    act(() => {
      useUi.getState().setAboutOpen(true);
    });
    await waitFor(() => expect(container.textContent).toContain('关于 DB Studio'));
    fireEvent.click(container.querySelector('.dialog-overlay')!);
    await waitFor(() => expect(useUi.getState().aboutOpen).toBe(false));
  });
});
