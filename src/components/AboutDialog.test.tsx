import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * 「关于」对话框：版本、作者署名、后端构建时间。
 *
 * 构建时间是排查「后端命令 not found」的关键线索 ——
 * 它比源码旧就说明跑的是上一次成功编译的旧二进制。
 */

const { appInfo } = vi.hoisted(() => ({ appInfo: vi.fn() }));

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: () => Promise.resolve('0.3.0'),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, appInfo };
});

import { DialogHost } from './DialogHost';
import { useUi } from '../lib/ui';

beforeEach(() => {
  appInfo.mockReset().mockResolvedValue({
    name: 'DB Studio',
    version: '0.3.0',
    author: 'Damao',
    drivers: ['mysql', 'postgres', 'sqlite'],
    build_time: 1764312000,
  });
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: true });
});

afterEach(cleanup);

describe('关于对话框', () => {
  it('显示作者署名', async () => {
    const { container } = render(createElement(DialogHost));
    await waitFor(() => expect(container.querySelector('.about-author')).toBeTruthy());
    expect(container.querySelector('.about-author')?.textContent).toContain('Damao');
  });

  it('显示后端构建时间', async () => {
    const { container } = render(createElement(DialogHost));
    await waitFor(() => expect(container.textContent).toContain('后端构建于'));
  });

  it('后端拿不到信息时仍显示默认署名', async () => {
    appInfo.mockRejectedValue('boom');
    const { container } = render(createElement(DialogHost));
    await waitFor(() => expect(container.querySelector('.about-author')).toBeTruthy());
    expect(container.querySelector('.about-author')?.textContent).toContain('Damao');
    // 拿不到构建时间就不显示那一行，而不是显示一个假时间
    expect(container.textContent).not.toContain('后端构建于');
  });

  it('显示版本号与许可证', async () => {
    const { container } = render(createElement(DialogHost));
    await waitFor(() => expect(container.textContent).toContain('0.3.0'));
    expect(container.textContent).toContain('MIT License');
  });
});
