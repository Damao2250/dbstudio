import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { createElement } from 'react';

/**
 * AI 助手对话框。
 *
 * 覆盖：没 key 时落到设置页、快捷动作禁用条件、发送与错误气泡、
 * 写入编辑器、保存设置、切换服务商自动填地址、测试连接。
 */

const { aiConfigGet, aiConfigSave, aiProviderPresets, aiChat, aiTest } = vi.hoisted(() => ({
  aiConfigGet: vi.fn(),
  aiConfigSave: vi.fn(),
  aiProviderPresets: vi.fn(),
  aiChat: vi.fn(),
  aiTest: vi.fn(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    aiConfigGet,
    aiConfigSave,
    aiProviderPresets,
    aiChat,
    aiTest,
    api: new Proxy({}, { get: () => () => Promise.resolve(null) }),
  };
});

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: () => Promise.resolve(),
  readText: () => Promise.resolve(''),
}));

import { AiDialog } from './AiDialog';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import type { AiConfig } from '../lib/types';

const CFG: AiConfig = {
  provider: 'openai',
  base_url: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  max_tokens: 2048,
  temperature: 0.2,
  has_key: true,
};

const PRESETS: [string, string, string][] = [
  ['openai', 'OpenAI', 'https://api.openai.com/v1'],
  ['deepseek', 'DeepSeek', 'https://api.deepseek.com/v1'],
  ['ollama', 'Ollama（本地）', 'http://127.0.0.1:11434'],
];

function seed(over: Record<string, unknown> = {}) {
  useApp.setState({
    tabs: [],
    activeTabId: null,
    aiOpen: true,
    aiContext: null,
    ...over,
  });
  useUi.setState({ confirmReq: null, toasts: [], aboutOpen: false });
}

/** 已配 key 时默认在对话页，设置页要先点一下 */
async function openSettings(c: HTMLElement) {
  await waitFor(() => expect(c.querySelector('.ai-body')).toBeTruthy());
  fireEvent.click(btn(c, '设置')!);
  await waitFor(() => expect(c.querySelector('.ai-settings')).toBeTruthy());
}

const btn = (c: HTMLElement, label: string) =>
  Array.from(c.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;

beforeEach(() => {
  aiConfigGet.mockReset().mockResolvedValue(CFG);
  aiConfigSave.mockReset().mockResolvedValue(CFG);
  aiProviderPresets.mockReset().mockResolvedValue(PRESETS);
  aiChat.mockReset().mockResolvedValue({
    text: 'SELECT 1;',
    model: 'gpt-4o-mini',
    elapsed_ms: 120,
    usage: [10, 5],
  });
  aiTest.mockReset().mockResolvedValue('gpt-4o-mini · 88 ms · 可用');
  seed();
});

afterEach(cleanup);

describe('初始状态', () => {
  it('已配 key 时停在对话页', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.textContent).toContain('gpt-4o-mini'));
    expect(container.querySelector('.ai-body')).toBeTruthy();
    expect(container.querySelector('.ai-settings')).toBeNull();
  });

  it('没配 key 且不是 Ollama 时自动落到设置页', async () => {
    aiConfigGet.mockResolvedValue({ ...CFG, has_key: false });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-settings')).toBeTruthy());
    // 设置页签上有提示点
    expect(container.querySelector('.tab-dot')).toBeTruthy();
  });

  it('Ollama 不需要 key，不强制进设置页', async () => {
    aiConfigGet.mockResolvedValue({ ...CFG, provider: 'ollama', has_key: false });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-body')).toBeTruthy());
    expect(container.querySelector('.ai-settings')).toBeNull();
  });
});

describe('快捷动作', () => {
  it('没有 SQL 上下文时全部禁用', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelectorAll('.ai-chip').length).toBe(5));
    for (const chip of Array.from(container.querySelectorAll('.ai-chip'))) {
      expect((chip as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('有 SQL 时可用，点击直接发固定指令', async () => {
    seed({ aiContext: { sql: 'SELECT * FROM t', kind: 'mysql' } });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelectorAll('.ai-chip').length).toBe(5));
    const explain = Array.from(container.querySelectorAll('.ai-chip')).find((c) =>
      c.textContent?.includes('解释'),
    ) as HTMLButtonElement;
    expect(explain.disabled).toBe(false);
    fireEvent.click(explain);
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(1));
    const [messages] = aiChat.mock.calls[0];
    expect(messages[0].content).toContain('解释');
  });

  it('有报错时提示已带上上下文', async () => {
    seed({ aiContext: { sql: 'SELECT', error: 'Unknown column' } });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-ctx-hint')).toBeTruthy());
  });
});

describe('对话', () => {
  it('发送后显示用户消息与 AI 回复', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());

    const input = container.querySelector('.ai-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '帮我写个查询' } });
    fireEvent.click(btn(container, '发送')!);

    await waitFor(() => expect(container.textContent).toContain('SELECT 1;'));
    expect(container.textContent).toContain('帮我写个查询');
    expect(container.textContent).toContain('gpt-4o-mini · 120 ms · 10+5 tokens');
  });

  it('Enter 发送，Shift+Enter 不发送', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());
    const input = container.querySelector('.ai-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'hi' } });

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(aiChat).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(1));
  });

  it('后端报错显示成错误气泡', async () => {
    aiChat.mockRejectedValue('模型服务返回 401：invalid api key');
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());
    fireEvent.change(container.querySelector('.ai-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '发送')!);
    await waitFor(() => expect(container.querySelector('.ai-turn.err')).toBeTruthy());
    expect(container.textContent).toContain('401');
  });

  it('「写入编辑器」把回复里的 SQL 塞进当前标签', async () => {
    seed({
      tabs: [
        {
          id: 't1',
          kind: 'query',
          title: 'q',
          sql: '',
          resultSets: [],
          activeSet: 0,
          running: false,
          queryId: null,
          status: '',
          error: null,
        },
      ],
      activeTabId: 't1',
    });
    aiChat.mockResolvedValue({
      text: '这是结果：\n```sql\nSELECT 42;\n```\n',
      model: 'm',
      elapsed_ms: 1,
      usage: null,
    });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());
    fireEvent.change(container.querySelector('.ai-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '发送')!);
    await waitFor(() => expect(btn(container, '写入编辑器')).toBeTruthy());
    fireEvent.click(btn(container, '写入编辑器')!);
    expect(useApp.getState().tabs[0].sql).toBe('SELECT 42;');
  });

  it('没有查询标签时写入给出错误提示', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());
    fireEvent.change(container.querySelector('.ai-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '发送')!);
    await waitFor(() => expect(btn(container, '写入编辑器')).toBeTruthy());
    fireEvent.click(btn(container, '写入编辑器')!);
    const toasts = useUi.getState().toasts;
    expect(toasts.some((t) => t.kind === 'error')).toBe(true);
  });

  it('清空对话', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());
    fireEvent.change(container.querySelector('.ai-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '发送')!);
    await waitFor(() => expect(container.textContent).toContain('SELECT 1;'));
    fireEvent.click(btn(container, '清空对话')!);
    expect(container.textContent).not.toContain('SELECT 1;');
  });
});

describe('设置', () => {
  it('切换服务商自动填默认地址', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await openSettings(container);
    const sel = container.querySelector('.opt-select') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'deepseek' } });
    const url = Array.from(container.querySelectorAll('input')).find((i) =>
      (i as HTMLInputElement).value.startsWith('https://api.deepseek.com'),
    );
    expect(url).toBeTruthy();
  });

  it('保存把草稿发给后端', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await openSettings(container);
    const key = Array.from(container.querySelectorAll('input')).find(
      (i) => (i as HTMLInputElement).type === 'password',
    ) as HTMLInputElement;
    fireEvent.change(key, { target: { value: 'sk-test' } });
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(aiConfigSave).toHaveBeenCalledTimes(1));
    expect(aiConfigSave.mock.calls[0][0].api_key).toBe('sk-test');
  });

  it('保存成功后回到对话页', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await openSettings(container);
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() => expect(container.querySelector('.ai-body')).toBeTruthy());
  });

  it('保存失败给出错误提示且不切页', async () => {
    aiConfigSave.mockRejectedValue('接口地址不能为空');
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await openSettings(container);
    fireEvent.click(btn(container, '保存')!);
    await waitFor(() =>
      expect(useUi.getState().toasts.some((t) => t.kind === 'error')).toBe(true),
    );
    expect(container.querySelector('.ai-settings')).toBeTruthy();
  });

  it('没 key 时「测试连接」禁用', async () => {
    aiConfigGet.mockResolvedValue({ ...CFG, has_key: false });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(btn(container, '测试连接')).toBeTruthy());
    expect(btn(container, '测试连接')!.disabled).toBe(true);
  });

  it('有 key 时「测试连接」调后端并提示结果', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-body')).toBeTruthy());
    fireEvent.click(btn(container, '设置')!);
    await waitFor(() => expect(btn(container, '测试连接')).toBeTruthy());
    fireEvent.click(btn(container, '测试连接')!);
    await waitFor(() => expect(aiTest).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(useUi.getState().toasts.some((t) => t.kind === 'success')).toBe(true),
    );
  });

  it('「测试连接」测的是当前表单，不是已保存配置', async () => {
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-body')).toBeTruthy());
    fireEvent.click(btn(container, '设置')!);
    await waitFor(() => expect(btn(container, '测试连接')).toBeTruthy());

    // 改模型 + 填一个新 key，但**不保存**
    const model = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).placeholder === 'gpt-4o-mini',
    ) as HTMLInputElement;
    fireEvent.change(model, { target: { value: 'gpt-4o' } });
    const key = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'password',
    ) as HTMLInputElement;
    fireEvent.change(key, { target: { value: 'sk-draft' } });

    fireEvent.click(btn(container, '测试连接')!);
    await waitFor(() => expect(aiTest).toHaveBeenCalledTimes(1));
    const arg = aiTest.mock.calls[0][0];
    expect(arg.model).toBe('gpt-4o');
    expect(arg.api_key).toBe('sk-draft');
  });

  it('草稿里填了新 key 时，即使没保存过也能测试', async () => {
    aiConfigGet.mockResolvedValue({ ...CFG, has_key: false });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-settings')).toBeTruthy());
    expect(btn(container, '测试连接')!.disabled).toBe(true);

    const key = [...container.querySelectorAll('input')].find(
      (i) => (i as HTMLInputElement).type === 'password',
    ) as HTMLInputElement;
    fireEvent.change(key, { target: { value: 'sk-new' } });
    expect(btn(container, '测试连接')!.disabled).toBe(false);
  });

  it('Ollama 不需要 key 也能测试', async () => {
    aiConfigGet.mockResolvedValue({ ...CFG, provider: 'ollama', has_key: false });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-body')).toBeTruthy());
    fireEvent.click(btn(container, '设置')!);
    await waitFor(() => expect(btn(container, '测试连接')).toBeTruthy());
    expect(btn(container, '测试连接')!.disabled).toBe(false);
  });
});

describe('失败重试', () => {
  it('错误气泡带「重试」按钮，点击重新发送同一条消息', async () => {
    aiChat.mockRejectedValueOnce('模型服务暂时不可用（503）：busy').mockResolvedValue({
      text: 'SELECT 9;',
      model: 'm',
      elapsed_ms: 10,
      usage: null,
    });
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());

    fireEvent.change(container.querySelector('.ai-input')!, { target: { value: '写个查询' } });
    fireEvent.click(btn(container, '发送')!);
    await waitFor(() => expect(container.querySelector('.ai-turn.err')).toBeTruthy());
    expect(container.textContent).toContain('503');

    fireEvent.click(btn(container, '重试')!);
    await waitFor(() => expect(container.textContent).toContain('SELECT 9;'));

    // 重试时发的是同一条用户消息，且没有重复堆积
    expect(aiChat).toHaveBeenCalledTimes(2);
    const second = aiChat.mock.calls[1][0];
    expect(second).toHaveLength(1);
    expect(second[0].content).toBe('写个查询');
    // 错误气泡被替换掉了
    expect(container.querySelector('.ai-turn.err')).toBeNull();
  });

  it('错误气泡可以复制错误文本', async () => {
    aiChat.mockRejectedValue('boom');
    const { container } = render(createElement(AiDialog, { onClose: () => {} }));
    await waitFor(() => expect(container.querySelector('.ai-input')).toBeTruthy());
    fireEvent.change(container.querySelector('.ai-input')!, { target: { value: 'x' } });
    fireEvent.click(btn(container, '发送')!);
    await waitFor(() => expect(btn(container, '复制错误')).toBeTruthy());
    fireEvent.click(btn(container, '复制错误')!);
    await waitFor(() =>
      expect(useUi.getState().toasts.some((t) => t.kind === 'success')).toBe(true),
    );
  });
});
