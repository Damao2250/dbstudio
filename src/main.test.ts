import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

/**
 * main.tsx：应用入口。
 *
 * 只验证「启动时做了什么」，不验证 React 渲染细节
 * （渲染由 App.test.tsx 覆盖）。
 */

const { render, createRoot } = vi.hoisted(() => {
  const r = vi.fn();
  return { render: r, createRoot: vi.fn(() => ({ render: r })) };
});

vi.mock('react-dom/client', () => ({ createRoot, default: { createRoot } }));

vi.mock('./App', () => ({ default: () => null }));

vi.mock('./components/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: { children: unknown }) => children,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: () => Promise.resolve(null),
  Channel: class {},
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: () => Promise.resolve(() => {}),
    close: () => Promise.resolve(),
    destroy: () => Promise.resolve(),
  }),
}));

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    static getByLabel() {
      return Promise.resolve(null);
    }
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.resolve(null),
  save: () => Promise.resolve(null),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
}));

beforeEach(() => {
  render.mockClear();
  createRoot.mockClear();
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.className = '';
});

afterEach(() => {
  vi.resetModules();
});

describe('入口启动', () => {
  it('挂载到 #root', async () => {
    await import('./main');
    expect(createRoot).toHaveBeenCalled();
    expect((createRoot.mock.calls[0] as unknown[])[0]).toBe(document.getElementById('root'));
    expect(render).toHaveBeenCalled();
  });

  it('Windows/Linux UA 不加 platform-mac', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    });
    await import('./main');
    expect(document.documentElement.classList.contains('platform-mac')).toBe(false);
  });

  it('Mac UA 加 platform-mac', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    });
    await import('./main');
    expect(document.documentElement.classList.contains('platform-mac')).toBe(true);
  });

  it('iPad UA 也算 mac', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)',
    });
    await import('./main');
    expect(document.documentElement.classList.contains('platform-mac')).toBe(true);
  });

  it('未处理的 Promise 拒绝会打到 console.error', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await import('./main');
    const ev = new Event('unhandledrejection') as Event & { reason?: unknown };
    ev.reason = new Error('boom');
    window.dispatchEvent(ev);
    expect(errSpy).toHaveBeenCalled();
    expect(String(errSpy.mock.calls[0][0])).toContain('未处理的 Promise 拒绝');
    errSpy.mockRestore();
  });
});
