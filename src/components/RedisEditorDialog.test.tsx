import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadRedisKey, runRedisScript } from '../lib/redis';
import { RedisEditorDialog } from './RedisEditorDialog';

vi.mock('../lib/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/redis')>();
  return {
    ...actual,
    loadRedisKey: vi.fn(),
    runRedisScript: vi.fn(),
  };
});

const loadMock = vi.mocked(loadRedisKey);
const runMock = vi.mocked(runRedisScript);

beforeEach(() => {
  loadMock.mockReset();
  runMock.mockReset();
  loadMock.mockResolvedValue({
    key: 'user:1',
    type: 'string',
    ttl: 60,
    rows: [[{ t: 'Text', v: 'hello' }]],
  });
  runMock.mockResolvedValue([]);
});

afterEach(cleanup);

describe('RedisEditorDialog', () => {
  it('加载 String 并保存，保留 TTL', async () => {
    const onClose = vi.fn();
    const onSaved = vi.fn();
    const { container } = render(
      <RedisEditorDialog
        open
        sessionId="s1"
        redisKey="user:1"
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    await waitFor(() => expect(container.textContent).toContain('String'));
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).toBe('hello');
    fireEvent.change(textarea, { target: { value: 'world' } });

    const save = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存'),
    ) as HTMLButtonElement;
    fireEvent.click(save);

    await waitFor(() =>
      expect(runMock).toHaveBeenCalledWith(
        's1',
        'MULTI\nSET "user:1" "world"\nEXPIRE "user:1" 60\nEXEC',
      ),
    );
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('Hash 字段改名会删除旧字段', async () => {
    loadMock.mockResolvedValue({
      key: 'user:1',
      type: 'hash',
      ttl: -1,
      rows: [[{ t: 'Text', v: 'name' }, { t: 'Text', v: 'damao' }]],
    });
    const { container } = render(
      <RedisEditorDialog open sessionId="s1" redisKey="user:1" onClose={() => {}} />,
    );
    await waitFor(() => expect(container.textContent).toContain('Hash'));
    const field = container.querySelector('input') as HTMLInputElement;
    expect(field.value).toBe('name');
    fireEvent.change(field, { target: { value: 'nick' } });

    const save = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存'),
    ) as HTMLButtonElement;
    fireEvent.click(save);

    await waitFor(() =>
      expect(runMock).toHaveBeenCalledWith(
        's1',
        'MULTI\nHDEL "user:1" "name"\nHSET "user:1" "nick" "damao"\nEXEC',
      ),
    );
  });

  it('Stream 只读，保存按钮禁用', async () => {
    loadMock.mockResolvedValue({
      key: 'events',
      type: 'stream',
      ttl: -1,
      rows: [[{ t: 'Text', v: '1-0' }, { t: 'Text', v: 'a' }, { t: 'Text', v: '1' }]],
    });
    const { container } = render(
      <RedisEditorDialog open sessionId="s1" redisKey="events" onClose={() => {}} />,
    );
    await waitFor(() => expect(container.textContent).toContain('Stream'));
    const save = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('保存'),
    ) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });
});
