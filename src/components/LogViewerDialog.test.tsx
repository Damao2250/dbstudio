import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

const { logFile, logDir, readTextFile, openPath, writeText } = vi.hoisted(() => ({
  logFile: vi.fn(),
  logDir: vi.fn(),
  readTextFile: vi.fn(),
  openPath: vi.fn(),
  writeText: vi.fn((_t: string) => Promise.resolve()),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    logFile,
    logDir,
    readTextFile,
  };
});

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: (p: string) => openPath(p),
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (t: string) => writeText(t),
}));

import { LogViewerDialog } from './LogViewerDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';

beforeEach(() => {
  logFile.mockReset().mockResolvedValue('/data/dbstudio.log.2026-11-30');
  logDir.mockReset().mockResolvedValue('/data');
  readTextFile.mockReset().mockResolvedValue('line1\nline2\nline3');
  openPath.mockReset().mockResolvedValue(undefined);
  writeText.mockClear();
  useApp.setState({ logOpen: true });
  useUi.setState({ toasts: [] });
});

afterEach(cleanup);

describe('追踪日志', () => {
  it('加载并显示日志内容', async () => {
    const { container } = render(createElement(LogViewerDialog));
    await waitFor(() => expect(logFile).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.log-view')?.textContent).toContain('line3'));
    expect(container.textContent).toContain('dbstudio.log.2026-11-30');
  });

  it('只显示最后 2000 行', async () => {
    readTextFile.mockResolvedValue(
      Array.from({ length: 2500 }, (_, i) => `line${i}`).join('\n'),
    );
    const { container } = render(createElement(LogViewerDialog));
    await waitFor(() => expect(container.querySelector('.log-view')?.textContent).toContain('line2499'));
    expect(container.querySelector('.log-view')?.textContent).not.toContain('line0\n');
  });

  it('打开日志目录', async () => {
    const { container } = render(createElement(LogViewerDialog));
    await waitFor(() => expect(logFile).toHaveBeenCalled());
    const btn = [...container.querySelectorAll('.log-toolbar button')].find((b) =>
      b.textContent?.includes('打开目录'),
    ) as HTMLElement;
    fireEvent.click(btn);
    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/data'));
  });

  it('复制日志', async () => {
    const { container } = render(createElement(LogViewerDialog));
    await waitFor(() => expect(container.querySelector('.log-view')?.textContent).toContain('line3'));
    const btn = [...container.querySelectorAll('.log-toolbar button')].find((b) =>
      b.textContent?.includes('复制'),
    ) as HTMLElement;
    fireEvent.click(btn);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('line1\nline2\nline3'));
  });

  it('读取失败显示错误', async () => {
    readTextFile.mockRejectedValue(new Error('读不到'));
    const { container } = render(createElement(LogViewerDialog));
    await waitFor(() => expect(container.querySelector('.error-bar')?.textContent).toContain('读不到'));
  });
});
