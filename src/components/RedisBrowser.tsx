import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { api } from '../lib/api';
import {
  REDIS_KINDS,
  formatBytes,
  formatTtl,
  kindMeta,
  parseTtl,
  redisQuote,
} from '../lib/redis';
import { confirmDialog, promptDialog, toast } from '../lib/ui';
import type { RedisKeyDetail, RedisKeyMeta } from '../lib/types';
import { useApp, type Tab } from '../store/app';
import { Icon } from './Icon';

/** 一次 SCAN 拉多少个 key */
const PAGE = 500;
/** 自动翻页的上限：小库一次拉完，大库剩下的交给「加载更多」 */
const AUTO_MAX = 2000;

/**
 * 按 `:` 把 key 拆成多级命名空间树（和 Tiny RDM / RedisInsight 一致）。
 *
 * 例：`c:Type:MetaSync:user:9771:workflows` 会拆成
 * `c` → `Type` → `MetaSync` → `user` → `9771` → `workflows`，
 * 最后一级挂真正的 key。节点上的 count 是子树里的 key 总数。
 */
export interface KeyNode {
  /** 这一段的名字（空段显示为「(空)」） */
  name: string;
  /** 完整前缀，用作折叠状态的 key */
  path: string;
  children: KeyNode[];
  /** 正好结束在这个节点的 key（通常是 0 或 1 个） */
  keys: RedisKeyMeta[];
  /** 子树里的 key 总数 */
  count: number;
}

function buildKeyTree(keys: RedisKeyMeta[]): { nodes: KeyNode[]; loose: RedisKeyMeta[] } {
  const root: KeyNode = { name: '', path: '', children: [], keys: [], count: 0 };
  const byPath = new Map<string, KeyNode>();
  const loose: RedisKeyMeta[] = [];
  for (const k of keys) {
    // 没有冒号的 key 直接挂在根上，不要包一层同名文件夹
    if (!k.name.includes(':')) {
      loose.push(k);
      continue;
    }
    const parts = k.name.split(':');
    // 末尾冒号（`a:b:`）不单独建空节点，key 挂到上一级
    while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
    let parent = root;
    let path = '';
    for (const seg of parts) {
      path = path ? `${path}:${seg}` : seg;
      let node = byPath.get(path);
      if (!node) {
        node = { name: seg, path, children: [], keys: [], count: 0 };
        byPath.set(path, node);
        parent.children.push(node);
      }
      node.count += 1;
      parent = node;
    }
    parent.keys.push(k);
  }
  const sortNode = (n: KeyNode) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name));
    n.children.forEach(sortNode);
  };
  root.children.forEach(sortNode);
  loose.sort((a, b) => a.name.localeCompare(b.name));
  return { nodes: root.children, loose };
}

/** key 在树里的显示名：最后一段（完整名字放 tooltip） */
function leafLabel(name: string): string {
  const i = name.lastIndexOf(':');
  return i < 0 ? name : name.slice(i + 1) || '(空)';
}

interface EditorProps {
  detail: RedisKeyDetail;
  run: (cmd: string, ok?: string) => Promise<void>;
}

/**
 * Redis 工作台：左侧键列表（SCAN + 类型筛选 + 搜索），右侧键内容编辑器。
 *
 * 和关系型的数据浏览器分开：Redis 没有表 / 列 / 外键，用表格网格展示
 * 只会得到「4 张表 · 0 条外键」这种看不懂的东西。
 */
export function RedisBrowser({ tab }: { tab: Tab }) {
  const sessions = useApp((s) => s.sessions);
  const activeSession = useApp((s) => s.session);
  // 标签可能属于非活动连接：会话必须按标签自己的连接取
  const tabSession = tab.connId ? (sessions[tab.connId] ?? activeSession) : activeSession;
  const sessionId = tabSession?.session_id ?? '';
  const patchTab = useApp((s) => s.patchTab);

  const db = tab.db ?? '0';
  const selected = tab.table ?? null;

  const [keys, setKeys] = useState<RedisKeyMeta[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [pattern, setPattern] = useState('');
  const [kind, setKind] = useState<string>('all');
  const [loading, setLoading] = useState(false);
  const [listErr, setListErr] = useState<string | null>(null);
  /** 已折叠的命名空间 */
  const [closedGroups, setClosedGroups] = useState<string[]>([]);

  const [detail, setDetail] = useState<RedisKeyDetail | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const cursorRef = useRef('0');
  const totalRef = useRef(0);
  const keysRef = useRef<RedisKeyMeta[]>([]);
  /** 防止快速输入时旧请求覆盖新结果 */
  const seqRef = useRef(0);

  useEffect(() => {
    keysRef.current = keys;
  }, [keys]);

  const loadKeys = useCallback(
    async (reset: boolean) => {
      if (!sessionId) return;
      const seq = ++seqRef.current;
      setLoading(true);
      setListErr(null);
      let acc = reset ? [] : keysRef.current;
      let cursor = reset ? '0' : cursorRef.current;
      let total = reset ? 0 : totalRef.current;
      try {
        // 小库一次拉完（最多 AUTO_MAX 条），避免用户以为「数据不全」
        for (let page = 0; page < 10; page += 1) {
          const res = await api.redisScan({
            sessionId,
            database: db,
            pattern: pattern.trim() || '*',
            cursor,
            count: PAGE,
            kind: kind === 'all' ? null : kind,
          });
          if (seq !== seqRef.current) return;
          if (res.total) total = res.total;
          const seen = new Set(acc.map((k) => k.name));
          acc = [...acc, ...res.keys.filter((k) => !seen.has(k.name))];
          cursor = res.cursor;
          cursorRef.current = cursor;
          totalRef.current = total;
          if (cursor === '0' || acc.length >= AUTO_MAX) break;
        }
        setKeys(acc);
        setTotal(total);
        setHasMore(cursor !== '0');
      } catch (e) {
        if (seq === seqRef.current) setListErr(String(e));
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [sessionId, db, pattern, kind],
  );

  // 搜索 / 类型变化时防抖重扫
  useEffect(() => {
    const t = window.setTimeout(() => void loadKeys(true), 250);
    return () => window.clearTimeout(t);
  }, [loadKeys]);

  const loadDetail = useCallback(async () => {
    if (!sessionId || !selected) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    setDetailErr(null);
    try {
      setDetail(await api.redisKeyDetail(sessionId, db, selected));
    } catch (e) {
      setDetail(null);
      setDetailErr(String(e));
    } finally {
      setDetailLoading(false);
    }
  }, [sessionId, db, selected]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  /** 执行写命令：先切库，再执行，然后刷新详情和列表 */
  const run = useCallback(
    async (cmd: string, ok?: string) => {
      if (!sessionId) return;
      try {
        const script = db && db !== '0' ? `SELECT ${db}\n${cmd}` : cmd;
        await api.sqlExec(sessionId, script);
        if (ok) toast(ok, 'success');
        await loadDetail();
        void loadKeys(true);
      } catch (e) {
        toast(String(e), 'error');
      }
    },
    [sessionId, db, loadDetail, loadKeys],
  );

  const selectKey = (name: string) => patchTab(tab.id, { table: name });

  const renameKey = async () => {
    if (!detail) return;
    const next = await promptDialog({ title: '重命名 key', value: detail.key });
    if (next === null || !next.trim() || next === detail.key) return;
    await run(`RENAME ${redisQuote(detail.key)} ${redisQuote(next)}`, '已重命名');
    patchTab(tab.id, { table: next });
  };

  const deleteKey = async () => {
    if (!detail) return;
    const ok = await confirmDialog({
      title: '删除 key',
      message: `确定删除 ${detail.key}？此操作不可撤销。`,
      danger: true,
      okText: '删除',
    });
    if (!ok) return;
    await run(`DEL ${redisQuote(detail.key)}`, '已删除');
    patchTab(tab.id, { table: undefined });
  };

  const editTtl = async () => {
    if (!detail) return;
    const v = await promptDialog({
      title: '设置过期时间',
      message: '单位：秒。留空或 -1 表示永久。',
      value: detail.ttl > 0 ? String(detail.ttl) : '',
    });
    if (v === null) return;
    if (!v.trim() || v.trim() === '-1') {
      await run(`PERSIST ${redisQuote(detail.key)}`, '已设为永久');
      return;
    }
    const n = parseTtl(v);
    if (n === null) {
      toast('请输入非负整数秒数', 'error');
      return;
    }
    await run(`EXPIRE ${redisQuote(detail.key)} ${n}`, '已设置过期时间');
  };

  const meta = detail ? kindMeta(detail.kind) : null;
  const tree = buildKeyTree(keys);
  // 根层：散键和命名空间按名字混排（对齐 Tiny RDM）
  const rootEntries: { name: string; key?: RedisKeyMeta; node?: KeyNode }[] = [
    ...tree.loose.map((k) => ({ name: k.name, key: k })),
    ...tree.nodes.map((n) => ({ name: n.name, node: n })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const renderKey = (k: RedisKeyMeta, depth: number) => {
    const m = kindMeta(k.kind);
    return (
      <div
        key={`k:${k.name}`}
        className={`redis-key ${selected === k.name ? 'active' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => selectKey(k.name)}
        title={`${k.name}（${k.kind}）`}
      >
        <span className={`rk-badge ${m.cls}`}>{m.label}</span>
        <span className="rk-name">{leafLabel(k.name)}</span>
      </div>
    );
  };

  const renderNode = (node: KeyNode, depth: number): ReactNode => {
    // 没有子命名空间 = 这一层就是 key 本身，不要再套一层同名文件夹
    if (node.children.length === 0) {
      return (
        <Fragment key={`n:${node.path}`}>
          {node.keys.map((k) => renderKey(k, depth))}
        </Fragment>
      );
    }
    const closed = closedGroups.includes(node.path);
    return (
      <div key={`g:${node.path}`}>
        <div
          className="redis-key-group"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() =>
            setClosedGroups((prev) =>
              closed ? prev.filter((x) => x !== node.path) : [...prev, node.path],
            )
          }
          title={`${node.path}: 前缀下 ${node.count} 个 key`}
        >
          <span className="caret">{closed ? '\u25b8' : '\u25be'}</span>
          <Icon name="folder" size={12} />
          <span className="rk-name">{node.name || '(空)'}</span>
          <span className="tree-count">{node.count}</span>
        </div>
        {!closed && (
          <>
            {node.keys.map((k) => renderKey(k, depth + 1))}
            {node.children.map((c) => renderNode(c, depth + 1))}
          </>
        )}
      </div>
    );
  };

  return (
    <div className="redis-browser">
      <aside className="redis-keys">
        <div className="redis-keys-head">
          <div className="redis-search">
            <Icon name="search" size={13} />
            <input
              placeholder="搜索 key（支持 * ? 通配）"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
            />
            {pattern && (
              <button className="icon-btn" title="清空" onClick={() => setPattern('')}>
                <Icon name="close" size={11} />
              </button>
            )}
          </div>
          <button
            className="icon-btn"
            title="刷新键列表"
            onClick={() => void loadKeys(true)}
            disabled={loading}
          >
            <Icon name="refresh" size={13} />
          </button>
        </div>

        <div className="redis-kind-chips" role="group" aria-label="键类型筛选">
          {REDIS_KINDS.map((k) => (
            <button
              key={k.kind}
              className={kind === k.kind ? 'active' : ''}
              onClick={() => setKind(k.kind)}
            >
              {k.label}
            </button>
          ))}
        </div>

        <div className="redis-key-list">
          {rootEntries.map((e) =>
            e.key ? renderKey(e.key, 0) : renderNode(e.node as KeyNode, 0),
          )}
          {hasMore && (
            <button className="redis-more" disabled={loading} onClick={() => void loadKeys(false)}>
              {loading ? '加载中…' : '加载更多…'}
            </button>
          )}
          {!keys.length && !loading && (
            <div className="hint">{listErr ? `扫描失败：${listErr}` : '没有匹配的 key'}</div>
          )}
        </div>

        <div className="redis-keys-foot">
          <span>
            db{db} · {keys.length}
            {hasMore ? '+' : ''}
            {kind === 'all' && !pattern.trim() && total > 0 ? ` / ${total}` : ''} 个 key
          </span>
        </div>
      </aside>

      <section className="redis-detail">
        {!selected && (
          <div className="redis-empty">
            <Icon name="database" size={28} />
            <p>从左侧选择一个 key 查看 / 编辑</p>
          </div>
        )}

        {selected && detailLoading && !detail && <div className="redis-empty">加载中…</div>}

        {selected && detailErr && (
          <div className="redis-empty">
            <p className="err">{detailErr}</p>
            <button onClick={() => void loadDetail()}>重试</button>
          </div>
        )}

        {detail && meta && (
          <>
            <header className="redis-detail-head">
              <span className={`rk-badge ${meta.cls}`}>{meta.label}</span>
              <span className="redis-key-name" title={detail.key}>
                {detail.key}
              </span>
              <span className="redis-meta">TTL {formatTtl(detail.ttl)}</span>
              <span className="redis-meta">{detail.encoding || detail.kind}</span>
              <span className="redis-meta">
                {detail.kind === 'string' ? formatBytes(detail.size) : `${detail.size} 项`}
              </span>
              <span className="spacer" />
              <button onClick={() => void loadDetail()} title="重新读取">
                刷新
              </button>
              <button onClick={() => void renameKey()}>重命名</button>
              <button onClick={() => void editTtl()}>TTL</button>
              <button className="danger" onClick={() => void deleteKey()}>
                删除
              </button>
            </header>

            {detail.truncated && (
              <div className="redis-truncated">
                元素过多，只显示前 {detail.entries.length} 项
              </div>
            )}

            <RedisValueEditor detail={detail} run={run} />
          </>
        )}
      </section>
    </div>
  );
}

function RedisValueEditor({ detail, run }: EditorProps) {
  switch (detail.kind) {
    case 'string':
      return <StringEditor detail={detail} run={run} />;
    case 'hash':
      return <HashEditor detail={detail} run={run} />;
    case 'list':
      return <ListEditor detail={detail} run={run} />;
    case 'set':
      return <SetEditor detail={detail} run={run} />;
    case 'zset':
      return <ZSetEditor detail={detail} run={run} />;
    case 'stream':
      return <StreamViewer detail={detail} />;
    default:
      return <div className="redis-empty">暂不支持的类型：{detail.kind}</div>;
  }
}

function StringEditor({ detail, run }: EditorProps) {
  const [value, setValue] = useState(detail.entries[0]?.[1] ?? '');
  useEffect(() => setValue(detail.entries[0]?.[1] ?? ''), [detail]);

  const dirty = value !== (detail.entries[0]?.[1] ?? '');
  const key = redisQuote(detail.key);
  // 有 TTL 时用 KEEPTTL，避免保存内容顺手把过期时间清掉
  const keep = detail.ttl > 0 ? ' KEEPTTL' : '';

  return (
    <div className="redis-string">
      <textarea
        className="redis-textarea"
        value={value}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="redis-actions">
        <span className="hint">{formatBytes(new Blob([value]).size)}</span>
        <span className="spacer" />
        <button disabled={!dirty} onClick={() => setValue(detail.entries[0]?.[1] ?? '')}>
          还原
        </button>
        <button
          className="primary"
          disabled={!dirty}
          onClick={() => void run(`SET ${key} ${redisQuote(value)}${keep}`, '已保存')}
        >
          保存
        </button>
      </div>
    </div>
  );
}

function HashEditor({ detail, run }: EditorProps) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [newField, setNewField] = useState('');
  const [newValue, setNewValue] = useState('');
  useEffect(() => {
    setDraft({});
    setNewField('');
    setNewValue('');
  }, [detail]);

  const key = redisQuote(detail.key);

  return (
    <div className="redis-table-wrap">
      <table className="redis-table">
        <thead>
          <tr>
            <th>字段</th>
            <th>值</th>
            <th className="ops">操作</th>
          </tr>
        </thead>
        <tbody>
          {detail.entries.map(([field, value]) => {
            const cur = draft[field] ?? value;
            return (
              <tr key={field}>
                <td className="mono" title={field}>
                  {field}
                </td>
                <td>
                  <input
                    value={cur}
                    spellCheck={false}
                    onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
                  />
                </td>
                <td className="ops">
                  <button
                    disabled={cur === value}
                    onClick={() =>
                      void run(`HSET ${key} ${redisQuote(field)} ${redisQuote(cur)}`, '已保存')
                    }
                  >
                    保存
                  </button>
                  <button onClick={() => void run(`HDEL ${key} ${redisQuote(field)}`, '已删除')}>
                    删除
                  </button>
                </td>
              </tr>
            );
          })}
          <tr className="redis-add-row">
            <td>
              <input
                placeholder="新字段"
                value={newField}
                onChange={(e) => setNewField(e.target.value)}
              />
            </td>
            <td>
              <input
                placeholder="值"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
              />
            </td>
            <td className="ops">
              <button
                disabled={!newField}
                onClick={() => {
                  void run(
                    `HSET ${key} ${redisQuote(newField)} ${redisQuote(newValue)}`,
                    '已添加',
                  );
                  setNewField('');
                  setNewValue('');
                }}
              >
                添加
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function ListEditor({ detail, run }: EditorProps) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [newValue, setNewValue] = useState('');
  useEffect(() => {
    setDraft({});
    setNewValue('');
  }, [detail]);

  const key = redisQuote(detail.key);

  return (
    <div className="redis-table-wrap">
      <table className="redis-table">
        <thead>
          <tr>
            <th className="idx">#</th>
            <th>值</th>
            <th className="ops">操作</th>
          </tr>
        </thead>
        <tbody>
          {detail.entries.map(([idx, value]) => {
            const cur = draft[idx] ?? value;
            return (
              <tr key={idx}>
                <td className="idx mono">{idx}</td>
                <td>
                  <input
                    value={cur}
                    spellCheck={false}
                    onChange={(e) => setDraft((d) => ({ ...d, [idx]: e.target.value }))}
                  />
                </td>
                <td className="ops">
                  <button
                    disabled={cur === value}
                    onClick={() => void run(`LSET ${key} ${idx} ${redisQuote(cur)}`, '已保存')}
                  >
                    保存
                  </button>
                  <button onClick={() => void run(`LREM ${key} 1 ${redisQuote(value)}`, '已删除')}>
                    删除
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="redis-actions">
        <input
          placeholder="追加到列表尾部"
          value={newValue}
          onChange={(e) => setNewValue(e.target.value)}
        />
        <button
          disabled={!newValue}
          onClick={() => {
            void run(`RPUSH ${key} ${redisQuote(newValue)}`, '已追加');
            setNewValue('');
          }}
        >
          追加
        </button>
      </div>
    </div>
  );
}

function SetEditor({ detail, run }: EditorProps) {
  const [newValue, setNewValue] = useState('');
  useEffect(() => setNewValue(''), [detail]);
  const key = redisQuote(detail.key);

  return (
    <div className="redis-table-wrap">
      <table className="redis-table">
        <thead>
          <tr>
            <th>成员</th>
            <th className="ops">操作</th>
          </tr>
        </thead>
        <tbody>
          {detail.entries.map(([member]) => (
            <tr key={member}>
              <td className="mono" title={member}>
                {member}
              </td>
              <td className="ops">
                <button onClick={() => void run(`SREM ${key} ${redisQuote(member)}`, '已删除')}>
                  删除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="redis-actions">
        <input
          placeholder="新成员"
          value={newValue}
          onChange={(e) => setNewValue(e.target.value)}
        />
        <button
          disabled={!newValue}
          onClick={() => {
            void run(`SADD ${key} ${redisQuote(newValue)}`, '已添加');
            setNewValue('');
          }}
        >
          添加
        </button>
      </div>
    </div>
  );
}

function ZSetEditor({ detail, run }: EditorProps) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [newMember, setNewMember] = useState('');
  const [newScore, setNewScore] = useState('0');
  useEffect(() => {
    setDraft({});
    setNewMember('');
    setNewScore('0');
  }, [detail]);

  const key = redisQuote(detail.key);

  const save = (member: string, score: string) => {
    const n = Number(score);
    if (score.trim() === '' || !Number.isFinite(n)) {
      toast('分数必须是数字', 'error');
      return;
    }
    void run(`ZADD ${key} ${n} ${redisQuote(member)}`, '已保存');
  };

  return (
    <div className="redis-table-wrap">
      <table className="redis-table">
        <thead>
          <tr>
            <th>成员</th>
            <th className="score">分数</th>
            <th className="ops">操作</th>
          </tr>
        </thead>
        <tbody>
          {detail.entries.map(([member, score]) => {
            const cur = draft[member] ?? score;
            return (
              <tr key={member}>
                <td className="mono" title={member}>
                  {member}
                </td>
                <td className="score">
                  <input
                    value={cur}
                    spellCheck={false}
                    onChange={(e) => setDraft((d) => ({ ...d, [member]: e.target.value }))}
                  />
                </td>
                <td className="ops">
                  <button disabled={cur === score} onClick={() => save(member, cur)}>
                    保存
                  </button>
                  <button onClick={() => void run(`ZREM ${key} ${redisQuote(member)}`, '已删除')}>
                    删除
                  </button>
                </td>
              </tr>
            );
          })}
          <tr className="redis-add-row">
            <td>
              <input
                placeholder="新成员"
                value={newMember}
                onChange={(e) => setNewMember(e.target.value)}
              />
            </td>
            <td className="score">
              <input value={newScore} onChange={(e) => setNewScore(e.target.value)} />
            </td>
            <td className="ops">
              <button
                disabled={!newMember}
                onClick={() => {
                  save(newMember, newScore);
                  setNewMember('');
                  setNewScore('0');
                }}
              >
                添加
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function StreamViewer({ detail }: { detail: RedisKeyDetail }) {
  return (
    <div className="redis-table-wrap">
      <table className="redis-table">
        <thead>
          <tr>
            <th className="idx">消息 ID</th>
            <th>字段</th>
          </tr>
        </thead>
        <tbody>
          {detail.entries.map(([id, fields]) => (
            <tr key={id}>
              <td className="idx mono">{id}</td>
              <td className="mono">{fields}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="redis-actions">
        <span className="hint">Stream 目前只读，写入请用查询编辑器执行 XADD。</span>
      </div>
    </div>
  );
}
