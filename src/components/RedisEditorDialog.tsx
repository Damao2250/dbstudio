import { useEffect, useState } from 'react';

import {
  buildRedisSaveScript,
  loadRedisKey,
  parseHashRows,
  parseListRows,
  parseSetRows,
  parseStreamRows,
  parseStringRows,
  parseZSetRows,
  runRedisScript,
  type RedisHashEntry,
  type RedisKeySnapshot,
  type RedisStreamEntry,
  type RedisZSetEntry,
} from '../lib/redis';
import { toast } from '../lib/ui';
import { useDialogKeys } from '../lib/useDialogKeys';
import { Icon } from './Icon';

interface Props {
  open: boolean;
  sessionId: string;
  redisKey: string;
  onClose: () => void;
  onSaved?: () => void;
}

const TYPE_LABEL: Record<string, string> = {
  string: 'String',
  hash: 'Hash',
  list: 'List',
  set: 'Set',
  zset: 'ZSet',
  stream: 'Stream',
  none: '不存在',
  unknown: '未知',
};

/**
 * Redis 专用数据编辑器（Navicat 第 6 章）。
 *
 * 读取 / 保存都复用 query_execute 执行 Redis 命令，因此和查询编辑器共享
 * 取消、超时、历史记录与命令监控。
 */
export function RedisEditorDialog({ open, sessionId, redisKey, onClose, onSaved }: Props) {
  const ref = useDialogKeys(onClose);
  const [snap, setSnap] = useState<RedisKeySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [stringValue, setStringValue] = useState('');
  const [hash, setHash] = useState<RedisHashEntry[]>([]);
  const [list, setList] = useState<string[]>([]);
  const [set, setSet] = useState<string[]>([]);
  const [zset, setZset] = useState<RedisZSetEntry[]>([]);
  const [stream, setStream] = useState<RedisStreamEntry[]>([]);
  const [removedHashFields, setRemovedHashFields] = useState<string[]>([]);

  useEffect(() => {
    if (!open || !sessionId || !redisKey) return;
    let alive = true;
    setLoading(true);
    setError('');
    setSnap(null);
    loadRedisKey(sessionId, redisKey)
      .then((s) => {
        if (!alive) return;
        setSnap(s);
        setStringValue(parseStringRows(s.rows));
        setHash(parseHashRows(s.rows));
        setList(parseListRows(s.rows));
        setSet(parseSetRows(s.rows));
        setZset(parseZSetRows(s.rows));
        setStream(parseStreamRows(s.rows));
        setRemovedHashFields([]);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, sessionId, redisKey]);

  if (!open) return null;

  const editable =
    snap != null && snap.type !== 'stream' && snap.type !== 'none' && snap.type !== 'unknown';

  const save = async () => {
    if (!snap || !editable) return;
    setSaving(true);
    setError('');
    try {
      // 字段改名时旧字段也必须删掉：把「原始字段 - 当前字段」并入删除列表。
      const originalFields = parseHashRows(snap.rows).map((e) => e.field);
      const currentFields = new Set(hash.map((e) => e.field));
      const removed = [
        ...new Set([
          ...removedHashFields,
          ...originalFields.filter((f) => f && !currentFields.has(f)),
        ]),
      ];
      const script = buildRedisSaveScript({
        key: snap.key,
        type: snap.type,
        ttl: snap.ttl,
        stringValue,
        hash,
        list,
        set,
        zset,
        removedHashFields: removed,
      });
      if (script) await runRedisScript(sessionId, script);
      toast('Redis 键已保存', 'success');
      onSaved?.();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const ttlText =
    snap == null
      ? ''
      : snap.ttl > 0
        ? `${snap.ttl} 秒`
        : snap.ttl === -1
          ? '永久'
          : '无';

  return (
    <div className="dialog-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide" ref={ref} role="dialog" aria-label="Redis 键编辑器">
        <div className="dialog-header">
          <span>
            <Icon name="key" /> Redis 键编辑器 · {redisKey}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <Icon name="close" />
          </button>
        </div>

        <div className="dialog-body redis-editor-bd">
          {loading && <div className="empty-hint">加载中…</div>}
          {!loading && error && <div className="error-bar">{error}</div>}
          {!loading && snap && (
            <>
              <div className="redis-editor-meta">
                <span className={`redis-editor-badge type-${snap.type}`}>
                  {TYPE_LABEL[snap.type] ?? snap.type}
                </span>
                <span className="dim">TTL：{ttlText}</span>
                <span className="dim">键：{snap.key}</span>
              </div>

              {snap.type === 'none' && (
                <div className="empty-hint">键不存在或已过期，没有可编辑的内容。</div>
              )}
              {snap.type === 'unknown' && (
                <div className="empty-hint">暂不支持编辑该 Redis 类型。</div>
              )}

              {snap.type === 'string' && (
                <textarea
                  className="redis-editor-textarea"
                  value={stringValue}
                  onChange={(e) => setStringValue(e.target.value)}
                  spellCheck={false}
                  placeholder="String 值"
                />
              )}

              {snap.type === 'hash' && (
                <div className="redis-editor-scroll">
                  <table className="redis-editor-table">
                    <thead>
                      <tr>
                        <th>Field</th>
                        <th>Value</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {hash.map((e, i) => (
                        <tr key={`${e.field}-${i}`}>
                          <td>
                            <input
                              value={e.field}
                              onChange={(ev) =>
                                setHash((prev) =>
                                  prev.map((x, idx) =>
                                    idx === i ? { ...x, field: ev.target.value } : x,
                                  ),
                                )
                              }
                            />
                          </td>
                          <td>
                            <input
                              value={e.value}
                              onChange={(ev) =>
                                setHash((prev) =>
                                  prev.map((x, idx) =>
                                    idx === i ? { ...x, value: ev.target.value } : x,
                                  ),
                                )
                              }
                            />
                          </td>
                          <td>
                            <button
                              className="icon-btn"
                              title="删除字段"
                              onClick={() => {
                                if (e.field) setRemovedHashFields((prev) => [...prev, e.field]);
                                setHash((prev) => prev.filter((_, idx) => idx !== i));
                              }}
                            >
                              <Icon name="trash" size={12} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <button
                    className="btn"
                    onClick={() => setHash((prev) => [...prev, { field: '', value: '' }])}
                  >
                    <Icon name="plus" size={12} /> 新增字段
                  </button>
                </div>
              )}

              {(snap.type === 'list' || snap.type === 'set') && (
                <div className="redis-editor-scroll">
                  {(snap.type === 'list' ? list : set).map((v, i) => (
                    <div className="redis-editor-row" key={i}>
                      <span className="redis-editor-index">{i + 1}</span>
                      <input
                        value={v}
                        onChange={(e) => {
                          const next = e.target.value;
                          if (snap.type === 'list') {
                            setList((prev) => prev.map((x, idx) => (idx === i ? next : x)));
                          } else {
                            setSet((prev) => prev.map((x, idx) => (idx === i ? next : x)));
                          }
                        }}
                      />
                      <button
                        className="icon-btn"
                        title="删除元素"
                        onClick={() => {
                          if (snap.type === 'list') {
                            setList((prev) => prev.filter((_, idx) => idx !== i));
                          } else {
                            setSet((prev) => prev.filter((_, idx) => idx !== i));
                          }
                        }}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                  ))}
                  <button
                    className="btn"
                    onClick={() => {
                      if (snap.type === 'list') setList((prev) => [...prev, '']);
                      else setSet((prev) => [...prev, '']);
                    }}
                  >
                    <Icon name="plus" size={12} /> 新增元素
                  </button>
                </div>
              )}

              {snap.type === 'zset' && (
                <div className="redis-editor-scroll">
                  {zset.map((e, i) => (
                    <div className="redis-editor-row" key={`${e.member}-${i}`}>
                      <input
                        value={e.member}
                        placeholder="member"
                        onChange={(ev) =>
                          setZset((prev) =>
                            prev.map((x, idx) =>
                              idx === i ? { ...x, member: ev.target.value } : x,
                            ),
                          )
                        }
                      />
                      <input
                        className="redis-editor-score"
                        value={e.score}
                        placeholder="score"
                        onChange={(ev) =>
                          setZset((prev) =>
                            prev.map((x, idx) =>
                              idx === i ? { ...x, score: ev.target.value } : x,
                            ),
                          )
                        }
                      />
                      <button
                        className="icon-btn"
                        title="删除成员"
                        onClick={() => setZset((prev) => prev.filter((_, idx) => idx !== i))}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                  ))}
                  <button
                    className="btn"
                    onClick={() => setZset((prev) => [...prev, { member: '', score: '0' }])}
                  >
                    <Icon name="plus" size={12} /> 新增成员
                  </button>
                </div>
              )}

              {snap.type === 'stream' && (
                <div className="redis-editor-scroll">
                  <div className="empty-hint">Stream 条目不可修改，仅支持查看。</div>
                  <table className="redis-editor-table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Fields</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stream.map((e) => (
                        <tr key={e.id}>
                          <td className="mono">{e.id}</td>
                          <td className="mono">{e.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>

        <div className="dialog-footer">
          <span className="dim">
            {snap?.type === 'hash' ||
            snap?.type === 'list' ||
            snap?.type === 'set' ||
            snap?.type === 'zset'
              ? '保存会重建 List / Set / ZSet 内容，并保留原 TTL。'
              : ''}
          </span>
          <div className="grow" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={!editable || saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
