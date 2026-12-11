import { useEffect, useRef, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';
import { useApp } from '../store/app';
import { toast } from '../lib/ui';
import { copyText } from '../lib/clipboard';
import {
  aiChat,
  aiConfigGet,
  aiConfigSave,
  aiProviderPresets,
  aiTest,
} from '../lib/api';
import type {
  AiChatMessage,
  AiConfig,
  AiContext,
  AiProviderPreset,
} from '../lib/types';

/** 快捷动作：一条按钮 = 一条固定指令 */
const QUICK: { id: string; label: string; icon: string; prompt: string }[] = [
  { id: 'explain', label: '解释 SQL', icon: 'search', prompt: '逐段解释上面这段 SQL 在做什么，指出可能的性能问题。' },
  { id: 'optimize', label: '优化', icon: 'chart', prompt: '给出这段 SQL 的优化版本，并说明为什么更快。只输出优化后的 SQL 和要点。' },
  { id: 'fix', label: '修复报错', icon: 'warning', prompt: '根据报错修复这段 SQL，只输出修复后的 SQL。' },
  { id: 'comment', label: '加注释', icon: 'align', prompt: '给这段 SQL 加行内注释，保持逻辑不变。' },
  { id: 'format', label: '重排格式', icon: 'columns', prompt: '把这段 SQL 重排成易读的格式，保持语义不变。' },
];

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  /** 出错时展示成错误气泡 */
  error?: boolean;
  meta?: string;
}

/**
 * AI 助手（对齐 Navicat 17 第 9 章）。
 *
 * 交互约定：
 * - 打开时自动带上当前 SQL / 报错 / 库结构作为上下文
 * - 没配 key 时直接落到「设置」页，而不是让用户点一次发送才报错
 * - 回复里的 SQL 代码块可以一键塞回编辑器
 */
export function AiDialog({ onClose }: { onClose: () => void }) {
  const ctx = useApp((s) => s.aiContext);
  const setTabSql = useApp((s) => s.setTabSql);
  const activeTabId = useApp((s) => s.activeTabId);

  const [tab, setTab] = useState<'chat' | 'settings'>('chat');
  const [cfg, setCfg] = useState<AiConfig | null>(null);
  const [presets, setPresets] = useState<AiProviderPreset[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // busy 时 Esc 不关闭：请求还在飞，关掉会让用户以为没发出去
  const ref = useDialogKeys(onClose, busy);

  // 设置页草稿
  const [draft, setDraft] = useState({
    provider: 'openai',
    base_url: '',
    model: '',
    api_key: '',
    max_tokens: 2048,
    temperature: 0.2,
  });

  useEffect(() => {
    void aiProviderPresets()
      .then(setPresets)
      .catch(() => setPresets([]));
    void aiConfigGet()
      .then((c) => {
        setCfg(c);
        setDraft({
          provider: c.provider,
          base_url: c.base_url,
          model: c.model,
          api_key: '',
          max_tokens: c.max_tokens,
          temperature: c.temperature,
        });
        // 没配 key 且不是本地 Ollama，直接进设置页
        if (!c.has_key && c.provider !== 'ollama') setTab('settings');
      })
      .catch((e) => toast(String(e), 'error'));
  }, []);

  // 新消息滚到底
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, busy]);

  const send = async (text: string, history: Turn[] = turns) => {
    const content = text.trim();
    if (!content || busy) return;
    const next: Turn[] = [...history, { role: 'user', content }];
    setTurns(next);
    setInput('');
    setBusy(true);
    try {
      const messages: AiChatMessage[] = next.map((t) => ({
        role: t.role,
        content: t.content,
      }));
      const r = await aiChat(messages, (ctx ?? {}) as AiContext);
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: r.text,
          meta: `${r.model} · ${r.elapsed_ms} ms${
            r.usage ? ` · ${r.usage[0]}+${r.usage[1]} tokens` : ''
          }`,
        },
      ]);
    } catch (e) {
      setTurns((prev) => [...prev, { role: 'assistant', content: String(e), error: true }]);
    } finally {
      setBusy(false);
    }
  };

  /** 重试某条失败的回复：回退到对应的用户消息之前，重新发一次 */
  const retry = (errIdx: number) => {
    let ui = -1;
    for (let k = errIdx - 1; k >= 0; k--) {
      if (turns[k].role === 'user') {
        ui = k;
        break;
      }
    }
    if (ui < 0) return;
    const kept = turns.slice(0, ui);
    setTurns(kept);
    void send(turns[ui].content, kept);
  };

  const save = async () => {
    setSaving(true);
    try {
      const c = await aiConfigSave({
        provider: draft.provider,
        base_url: draft.base_url,
        model: draft.model,
        api_key: draft.api_key,
        max_tokens: draft.max_tokens,
        temperature: draft.temperature,
      });
      setCfg(c);
      setDraft((d) => ({ ...d, api_key: '' }));
      toast('AI 设置已保存', 'success');
      setTab('chat');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    try {
      // 测当前表单，不是已保存的配置
      toast(
        await aiTest({
          provider: draft.provider,
          base_url: draft.base_url,
          model: draft.model,
          api_key: draft.api_key,
          max_tokens: draft.max_tokens,
          temperature: draft.temperature,
        }),
        'success',
      );
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setTesting(false);
    }
  };

  /** 从回复里抠出第一段 SQL，塞回当前查询标签 */
  const insertSql = (text: string) => {
    const fenced = text.match(/```(?:sql)?\s*([\s\S]*?)```/i);
    const sql = (fenced ? fenced[1] : text).trim();
    if (!sql) return;
    const target = activeTabId
      ? useApp.getState().tabs.find((t) => t.id === activeTabId)
      : null;
    if (!target || target.kind !== 'query') {
      toast('请先切到一个查询标签，AI 生成的 SQL 会写进去', 'error');
      return;
    }
    setTabSql(target.id, sql);
    toast('已写入当前查询标签', 'success');
  };

  const onPickProvider = (id: string) => {
    const p = presets.find((x) => x[0] === id);
    setDraft((d) => ({
      ...d,
      provider: id,
      base_url: p ? p[2] : d.base_url,
    }));
  };

  const needKey = cfg && !cfg.has_key && cfg.provider !== 'ollama';

  return (
    <div className="dialog-overlay" onMouseDown={onClose}>
      <div className="dialog ai-modal" ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            <Icon name="sparkles" size={13} /> AI 助手
            {cfg && <span className="ai-model-badge">{cfg.model}</span>}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="conn-tabs">
          <button
            className={`conn-tab ${tab === 'chat' ? 'active' : ''}`}
            onClick={() => setTab('chat')}
          >
            对话
          </button>
          <button
            className={`conn-tab ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            设置
            {needKey && <span className="tab-dot" />}
          </button>
        </div>

        {tab === 'chat' && (
          <>
            <div className="ai-quick">
              {QUICK.map((q) => (
                <button
                  key={q.id}
                  className="ai-chip"
                  disabled={busy || !ctx?.sql}
                  title={ctx?.sql ? q.label : '先打开一个带 SQL 的查询标签'}
                  onClick={() => void send(q.prompt)}
                >
                  <Icon name={q.icon as never} size={11} /> {q.label}
                </button>
              ))}
              {ctx?.error && (
                <span className="ai-ctx-hint" title={ctx.error}>
                  已带上报错上下文
                </span>
              )}
            </div>

            <div className="ai-body" ref={bodyRef}>
              {turns.length === 0 && (
                <div className="ai-empty">
                  <p>问点什么，或者点上面的快捷按钮。</p>
                  <ul>
                    <li>「给 orders 表加一个按月份统计金额的查询」</li>
                    <li>「这段 SQL 为什么走全表扫描」</li>
                    <li>「把这段 SQL 改成 PostgreSQL 语法」</li>
                  </ul>
                  {needKey && (
                    <p className="ai-warn">
                      还没配置 API Key，先去「设置」页填一个（本地 Ollama 不需要）。
                    </p>
                  )}
                </div>
              )}
              {turns.map((t, i) => (
                <div key={i} className={`ai-turn ${t.role} ${t.error ? 'err' : ''}`}>
                  <div className="ai-role">{t.role === 'user' ? '我' : 'AI'}</div>
                  <div className="ai-text">{t.content}</div>
                  {t.error && (
                    <div className="ai-actions">
                      <button className="ai-mini" onClick={() => retry(i)} disabled={busy}>
                        重试
                      </button>
                      <button
                        className="ai-mini"
                        onClick={() => {
                          void copyText(t.content).then((ok) =>
                            toast(ok ? '已复制' : '复制失败', ok ? 'success' : 'error'),
                          );
                        }}
                      >
                        复制错误
                      </button>
                    </div>
                  )}
                  {t.role === 'assistant' && !t.error && (
                    <div className="ai-actions">
                      {t.meta && <span className="ai-meta">{t.meta}</span>}
                      <button className="ai-mini" onClick={() => insertSql(t.content)}>
                        写入编辑器
                      </button>
                      <button
                        className="ai-mini"
                        onClick={() => {
                          void copyText(t.content).then((ok) =>
                            toast(ok ? '已复制' : '复制失败', ok ? 'success' : 'error'),
                          );
                        }}
                      >
                        复制
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {busy && <div className="ai-turn assistant"><div className="ai-role">AI</div><div className="ai-text ai-thinking">思考中…</div></div>}
            </div>

            <div className="ai-input-row">
              <textarea
                className="ai-input"
                value={input}
                placeholder="描述你想做什么，Enter 发送 / Shift+Enter 换行"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send(input);
                  }
                }}
              />
              <button
                className="primary ai-send"
                disabled={busy || !input.trim()}
                onClick={() => void send(input)}
              >
                发送
              </button>
            </div>
          </>
        )}

        {tab === 'settings' && (
          <div className="ai-settings">
            <label className="opt-row">
              <span className="opt-label">
                服务商
                <span className="opt-hint">除 Anthropic / Ollama 外都走 OpenAI 兼容协议</span>
              </span>
              <select
                className="opt-select"
                value={draft.provider}
                onChange={(e) => onPickProvider(e.target.value)}
              >
                {presets.length === 0 && <option value={draft.provider}>{draft.provider}</option>}
                {presets.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="opt-row">
              <span className="opt-label">接口地址</span>
              <input
                className="ai-wide"
                value={draft.base_url}
                onChange={(e) => setDraft((d) => ({ ...d, base_url: e.target.value }))}
                placeholder="https://api.openai.com/v1"
              />
            </label>

            <label className="opt-row">
              <span className="opt-label">模型</span>
              <input
                className="ai-wide"
                value={draft.model}
                onChange={(e) => setDraft((d) => ({ ...d, model: e.target.value }))}
                placeholder="gpt-4o-mini"
              />
            </label>

            <label className="opt-row">
              <span className="opt-label">
                API Key
                <span className="opt-hint">
                  {cfg?.has_key ? '已保存（留空则保持不变）' : '存在系统密钥库，不写进数据库'}
                </span>
              </span>
              <input
                className="ai-wide"
                type="password"
                value={draft.api_key}
                onChange={(e) => setDraft((d) => ({ ...d, api_key: e.target.value }))}
                placeholder={cfg?.has_key ? '••••••••' : 'sk-…'}
              />
            </label>

            <label className="opt-row">
              <span className="opt-label">最大输出 token</span>
              <input
                className="opt-number"
                type="number"
                min={64}
                max={32000}
                value={draft.max_tokens}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, max_tokens: Number(e.target.value) || 2048 }))
                }
              />
            </label>

            <label className="opt-row">
              <span className="opt-label">
                温度
                <span className="opt-hint">0 = 稳定，1 = 发散。写 SQL 建议 0.2 以下</span>
              </span>
              <input
                className="opt-number"
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={draft.temperature}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, temperature: Number(e.target.value) || 0 }))
                }
              />
            </label>

            <div className="opt-note">
              只发送表名和列名，不发送表里的数据。API Key 存在系统密钥库
              （Windows 凭据管理器 / macOS 钥匙串 / Linux Secret Service）。
            </div>
          </div>
        )}

        <div className="dialog-footer">
          {tab === 'settings' ? (
            <>
              <button
                onClick={() => void runTest()}
                disabled={
                  testing ||
                  (draft.provider !== 'ollama' && !draft.api_key.trim() && !cfg?.has_key)
                }
              >
                {testing ? '测试中…' : '测试连接'}
              </button>
              <div style={{ flex: 1 }} />
              <button onClick={onClose}>取消</button>
              <button className="primary" onClick={() => void save()} disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </>
          ) : (
            <>
              <button onClick={() => setTab('settings')}>设置</button>
              <div style={{ flex: 1 }} />
              <button onClick={() => setTurns([])} disabled={!turns.length}>
                清空对话
              </button>
              <button onClick={onClose}>关闭</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
