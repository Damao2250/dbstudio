import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { useApp } from '../store/app';
import { Icon } from './Icon';

interface Msg {
  id: number;
  time: string;
  channel: string;
  payload: string;
}

/**
 * Redis Pub/Sub 订阅面板（Navicat 第 12 章）。
 *
 * 订阅走独立连接，不占用查询会话；关闭面板时自动退订。
 */
export function PubSubDialog() {
  const open = useApp((s) => s.pubsubOpen);
  const setOpen = useApp((s) => s.setPubsubOpen);
  const session = useApp((s) => s.session);
  const ref = useDialogKeys(() => setOpen(false));
  const [channel, setChannel] = useState('news');
  const [message, setMessage] = useState('hello');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [subId, setSubId] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const subRef = useRef<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    subRef.current = subId;
  }, [subId]);

  useEffect(() => {
    if (!open) return;
    return () => {
      const id = subRef.current;
      if (id) void api.redisUnsubscribe(id).catch(() => {});
    };
  }, [open]);

  if (!open) return null;

  const isRedis = session?.kind === 'redis';

  const subscribe = async () => {
    if (!session || !isRedis || !channel.trim()) return;
    setBusy(true);
    setError('');
    try {
      const id = await api.redisSubscribe({
        sessionId: session.session_id,
        channel: channel.trim(),
        onEvent: (e) => {
          if (e.event === 'subscribed') {
            setStatus(`已订阅 ${e.channel ?? channel}`);
          } else if (e.event === 'message') {
            seq.current += 1;
            setMsgs((prev) => [
              {
                id: seq.current,
                time: new Date().toLocaleTimeString(),
                channel: e.channel ?? channel,
                payload: e.payload ?? '',
              },
              ...prev,
            ].slice(0, 500));
          } else if (e.event === 'error') {
            setError(e.message ?? '订阅失败');
            setStatus('');
          } else if (e.event === 'closed') {
            setStatus('订阅已关闭');
          }
        },
      });
      setSubId(id);
      setStatus(`已订阅 ${channel.trim()}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const unsubscribe = async () => {
    if (!subId) return;
    setBusy(true);
    try {
      await api.redisUnsubscribe(subId);
      setSubId(null);
      setStatus('已退订');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    if (!session || !isRedis || !channel.trim()) return;
    setBusy(true);
    setError('');
    try {
      const n = await api.redisPublish(session.session_id, channel.trim(), message);
      toast(`已发布到 ${channel.trim()}，${n} 个订阅者`, 'success');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-overlay" onMouseDown={() => setOpen(false)}>
      <div
        className="dialog pubsub-modal"
        ref={ref}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <span>
            Pub/Sub 订阅
            <span className="viewer-type">{session?.kind ?? ''}</span>
          </span>
          <button className="icon-btn" onClick={() => setOpen(false)} title="关闭 (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="dialog-body pubsub-body">
          {!isRedis ? (
            <div className="empty-hint">Pub/Sub 只适用于 Redis 连接。</div>
          ) : (
            <>
              <div className="pubsub-toolbar">
                <label>
                  频道
                  <input
                    value={channel}
                    onChange={(e) => setChannel(e.target.value)}
                    placeholder="news"
                    disabled={!!subId}
                  />
                </label>
                {subId ? (
                  <button onClick={() => void unsubscribe()} disabled={busy}>
                    <Icon name="close" size={12} /> 退订
                  </button>
                ) : (
                  <button
                    className="primary"
                    onClick={() => void subscribe()}
                    disabled={busy || !channel.trim()}
                  >
                    <Icon name="plus" size={12} /> 订阅
                  </button>
                )}
                <div className="spacer" />
                <span className={`pubsub-status ${subId ? 'on' : ''}`}>
                  <span className="dot" />
                  {status || '未订阅'}
                </span>
              </div>

              {error && <div className="error-bar">{error}</div>}

              <div className="pubsub-publish">
                <input
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="要发布的消息"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void publish();
                  }}
                />
                <button onClick={() => void publish()} disabled={busy || !message}>
                  <Icon name="terminal" size={12} /> 发布
                </button>
              </div>

              <div className="pubsub-list">
                {msgs.length === 0 ? (
                  <div className="empty-hint">
                    订阅频道后，收到的消息会实时显示在这里。
                  </div>
                ) : (
                  msgs.map((m) => (
                    <div key={m.id} className="pubsub-msg">
                      <span className="pubsub-time">{m.time}</span>
                      <span className="pubsub-channel">{m.channel}</span>
                      <span className="pubsub-payload">{m.payload}</span>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>

        <div className="dialog-footer">
          <span className="dim">最多保留最近 500 条消息</span>
          <span className="spacer" />
          <button onClick={() => setMsgs([])} disabled={msgs.length === 0}>
            清空
          </button>
          <button className="primary" onClick={() => setOpen(false)}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
