import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

/**
 * ui.ts：确认框 + Toast。
 *
 * 这两个是全局交互的唯一入口，坏掉的话所有危险操作都会静默执行。
 */

const writes: string[] = [];
let tauriFails = false;

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (t: string) => {
    if (tauriFails) return Promise.reject(new Error('tauri clipboard unavailable'));
    writes.push(t);
    return Promise.resolve();
  },
}));

import { confirmDialog, toast, useUi } from './ui';
import { copyText } from './clipboard';

beforeEach(() => {
  writes.length = 0;
  tauriFails = false;
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('confirmDialog', () => {
  it('调用后进入待确认状态', async () => {
    const p = confirmDialog({ title: '删除', message: '确定？' });
    expect(useUi.getState().confirmReq?.title).toBe('删除');
    expect(useUi.getState().confirmReq?.message).toBe('确定？');
    useUi.getState().resolveConfirm(true);
    await expect(p).resolves.toBe(true);
  });

  it('取消返回 false', async () => {
    const p = confirmDialog({ title: 't', message: 'm' });
    useUi.getState().resolveConfirm(false);
    await expect(p).resolves.toBe(false);
  });

  it('确认后清空请求', async () => {
    const p = confirmDialog({ title: 't', message: 'm' });
    useUi.getState().resolveConfirm(true);
    await p;
    expect(useUi.getState().confirmReq).toBeNull();
  });

  it('透传 danger / okText / cancelText', async () => {
    const p = confirmDialog({
      title: 't',
      message: 'm',
      danger: true,
      okText: '删除',
      cancelText: '留下',
    });
    const req = useUi.getState().confirmReq!;
    expect(req.danger).toBe(true);
    expect(req.okText).toBe('删除');
    expect(req.cancelText).toBe('留下');
    useUi.getState().resolveConfirm(false);
    await p;
  });

  it('没有待确认请求时 resolveConfirm 不崩', () => {
    expect(() => useUi.getState().resolveConfirm(true)).not.toThrow();
  });

  it('连续两次 confirmDialog：后一个覆盖前一个（前一个永远 pending）', async () => {
    const p1 = confirmDialog({ title: 'a', message: 'a' });
    const p2 = confirmDialog({ title: 'b', message: 'b' });
    expect(useUi.getState().confirmReq?.title).toBe('b');
    useUi.getState().resolveConfirm(true);
    await expect(p2).resolves.toBe(true);
    // p1 的 resolve 被丢弃了，这里只验证不崩
    void p1;
  });
});

describe('toast', () => {
  it('默认 kind=info', () => {
    toast('hello');
    const t = useUi.getState().toasts;
    expect(t).toHaveLength(1);
    expect(t[0].msg).toBe('hello');
    expect(t[0].kind).toBe('info');
  });

  it('可以指定 kind', () => {
    toast('ok', 'success');
    toast('bad', 'error');
    const t = useUi.getState().toasts;
    expect(t.map((x) => x.kind)).toEqual(['success', 'error']);
  });

  it('id 递增且唯一', () => {
    toast('a');
    toast('b');
    const ids = useUi.getState().toasts.map((t) => t.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[1]).toBeGreaterThan(ids[0]);
  });

  it('info / success 3 秒后自动消失', () => {
    toast('a', 'info');
    expect(useUi.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(2999);
    expect(useUi.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(useUi.getState().toasts).toHaveLength(0);
  });

  it('error 6 秒后才消失（给用户更多时间读）', () => {
    toast('boom', 'error');
    vi.advanceTimersByTime(3000);
    expect(useUi.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(useUi.getState().toasts).toHaveLength(0);
  });

  it('dismissToast 只移除指定 id', () => {
    toast('a');
    toast('b');
    const [first] = useUi.getState().toasts;
    useUi.getState().dismissToast(first.id);
    expect(useUi.getState().toasts).toHaveLength(1);
    expect(useUi.getState().toasts[0].msg).toBe('b');
  });

  it('dismiss 不存在的 id 不崩', () => {
    toast('a');
    expect(() => useUi.getState().dismissToast(99999)).not.toThrow();
    expect(useUi.getState().toasts).toHaveLength(1);
  });

  it('多条 toast 各自独立计时', () => {
    toast('a');
    vi.advanceTimersByTime(1000);
    toast('b');
    vi.advanceTimersByTime(2000); // a 到期
    expect(useUi.getState().toasts.map((t) => t.msg)).toEqual(['b']);
    vi.advanceTimersByTime(1000); // b 到期
    expect(useUi.getState().toasts).toHaveLength(0);
  });
});

describe('aboutOpen', () => {
  it('setAboutOpen 开关', () => {
    useUi.getState().setAboutOpen(true);
    expect(useUi.getState().aboutOpen).toBe(true);
    useUi.getState().setAboutOpen(false);
    expect(useUi.getState().aboutOpen).toBe(false);
  });
});

describe('copyText', () => {
  it('优先走 Tauri 剪贴板', async () => {
    await expect(copyText('hello')).resolves.toBe(true);
    expect(writes).toEqual(['hello']);
  });

  it('Tauri 失败时回退到 navigator.clipboard', async () => {
    tauriFails = true;
    const navWrites: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (t: string) => (navWrites.push(t), Promise.resolve()) },
    });
    await expect(copyText('fallback')).resolves.toBe(true);
    expect(navWrites).toEqual(['fallback']);
  });

  it('两条路都失败时返回 false（不抛异常）', async () => {
    tauriFails = true;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('denied')) },
    });
    await expect(copyText('x')).resolves.toBe(false);
  });

  it('navigator.clipboard 不存在时也不崩', async () => {
    tauriFails = true;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    await expect(copyText('x')).resolves.toBe(false);
  });

  it('空字符串也能复制', async () => {
    await expect(copyText('')).resolves.toBe(true);
    expect(writes).toEqual(['']);
  });
});
