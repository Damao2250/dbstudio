/**
 * Redis 专用数据编辑器的前端命令层。
 *
 * 不新增 IPC：直接复用 query_execute 执行 Redis 命令，把结果页收集成表格。
 * 这样编辑器与查询编辑器走同一条执行 / 取消 / 历史记录路径。
 */

import { api } from './api';
import { cellText, type CellValue } from './types';

export type RedisKeyType =
  | 'string'
  | 'hash'
  | 'list'
  | 'set'
  | 'zset'
  | 'stream'
  | 'none'
  | 'unknown';

export interface RedisKeySnapshot {
  key: string;
  type: RedisKeyType;
  ttl: number;
  rows: CellValue[][];
}

export interface RedisHashEntry {
  field: string;
  value: string;
}

export interface RedisZSetEntry {
  member: string;
  score: string;
}

export interface RedisStreamEntry {
  id: string;
  value: string;
}

/** Redis 命令参数转义：双引号包裹，转义反斜杠 / 引号 / 控制字符。 */
export function redisQuote(value: string): string {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')}"`;
}

function normalizeType(raw: string): RedisKeyType {
  const t = raw.trim().toLowerCase();
  if (
    t === 'string' ||
    t === 'hash' ||
    t === 'list' ||
    t === 'set' ||
    t === 'zset' ||
    t === 'stream' ||
    t === 'none'
  ) {
    return t;
  }
  return 'unknown';
}

/** 执行一段 Redis 脚本，收集所有结果页。 */
export async function runRedisScript(
  sessionId: string,
  script: string,
  maxRows = 10_000,
): Promise<CellValue[][]> {
  const rows: CellValue[][] = [];
  let error: string | null = null;
  await api.queryExecute({
    sessionId,
    sql: script,
    maxRows,
    onEvent: (e) => {
      if (e.event === 'page') rows.push(...e.rows);
      if (e.event === 'error') error = e.message;
    },
  });
  if (error) throw new Error(error);
  return rows;
}

/** 读取键类型、TTL 和当前内容。 */
export async function loadRedisKey(
  sessionId: string,
  key: string,
): Promise<RedisKeySnapshot> {
  const typeRows = await runRedisScript(sessionId, `TYPE ${redisQuote(key)}`, 1);
  const type = normalizeType(cellText(typeRows[0]?.[0]));
  const ttlRows = await runRedisScript(sessionId, `TTL ${redisQuote(key)}`, 1);
  const ttlRaw = Number(cellText(ttlRows[0]?.[0]));
  const ttl = Number.isFinite(ttlRaw) ? ttlRaw : -1;

  if (type === 'none' || type === 'unknown') {
    return { key, type, ttl, rows: [] };
  }

  const command = {
    string: `GET ${redisQuote(key)}`,
    hash: `HGETALL ${redisQuote(key)}`,
    list: `LRANGE ${redisQuote(key)} 0 -1`,
    set: `SMEMBERS ${redisQuote(key)}`,
    zset: `ZRANGE ${redisQuote(key)} 0 -1 WITHSCORES`,
    stream: `XRANGE ${redisQuote(key)} - +`,
  }[type];

  const rows = await runRedisScript(sessionId, command);
  return { key, type, ttl, rows };
}

/** HGETALL 在 RESP2 下是扁平数组，在 RESP3 下可能是两列表；两种都兼容。 */
export function parseHashRows(rows: CellValue[][]): RedisHashEntry[] {
  if (rows.length > 0 && rows[0].length >= 2) {
    return rows.map((r) => ({ field: cellText(r[0]), value: cellText(r[1]) }));
  }
  const flat = rows.map((r) => cellText(r[0]));
  const out: RedisHashEntry[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    out.push({ field: flat[i], value: flat[i + 1] });
  }
  return out;
}

/** ZRANGE ... WITHSCORES 同样是扁平数组或两列表。 */
export function parseZSetRows(rows: CellValue[][]): RedisZSetEntry[] {
  if (rows.length > 0 && rows[0].length >= 2) {
    return rows.map((r) => ({ member: cellText(r[0]), score: cellText(r[1]) }));
  }
  const flat = rows.map((r) => cellText(r[0]));
  const out: RedisZSetEntry[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    out.push({ member: flat[i], score: flat[i + 1] });
  }
  return out;
}

export function parseListRows(rows: CellValue[][]): string[] {
  return rows.map((r) => cellText(r[0]));
}

export function parseSetRows(rows: CellValue[][]): string[] {
  return rows.map((r) => cellText(r[0]));
}

export function parseStreamRows(rows: CellValue[][]): RedisStreamEntry[] {
  return rows.map((r) => ({
    id: cellText(r[0]),
    value: r
      .slice(1)
      .map((c) => cellText(c))
      .filter((s) => s !== '')
      .join('  |  '),
  }));
}

export function parseStringRows(rows: CellValue[][]): string {
  return cellText(rows[0]?.[0]);
}

export interface RedisSaveDraft {
  key: string;
  type: RedisKeyType;
  ttl: number;
  stringValue: string;
  hash: RedisHashEntry[];
  list: string[];
  set: string[];
  zset: RedisZSetEntry[];
  removedHashFields: string[];
}

/** 生成保存脚本；返回空字符串表示没有需要执行的命令。 */
export function buildRedisSaveScript(draft: RedisSaveDraft): string {
  const key = redisQuote(draft.key);
  const cmds: string[] = [];

  switch (draft.type) {
    case 'string':
      cmds.push(`SET ${key} ${redisQuote(draft.stringValue)}`);
      break;
    case 'hash':
      for (const field of draft.removedHashFields) {
        cmds.push(`HDEL ${key} ${redisQuote(field)}`);
      }
      for (const e of draft.hash) {
        cmds.push(`HSET ${key} ${redisQuote(e.field)} ${redisQuote(e.value)}`);
      }
      break;
    case 'list':
      cmds.push(`DEL ${key}`);
      for (const v of draft.list) cmds.push(`RPUSH ${key} ${redisQuote(v)}`);
      break;
    case 'set':
      cmds.push(`DEL ${key}`);
      for (const v of draft.set) cmds.push(`SADD ${key} ${redisQuote(v)}`);
      break;
    case 'zset':
      cmds.push(`DEL ${key}`);
      for (const e of draft.zset) {
        const score = Number(e.score);
        if (e.score.trim() === '' || !Number.isFinite(score)) {
          throw new Error(`ZSet 分数不是数字：${e.score}`);
        }
        cmds.push(`ZADD ${key} ${score} ${redisQuote(e.member)}`);
      }
      break;
    case 'stream':
    case 'none':
    case 'unknown':
      return '';
  }

  if (draft.ttl > 0 && cmds.length > 0) {
    cmds.push(`EXPIRE ${key} ${draft.ttl}`);
  }
  if (cmds.length === 0) return '';
  // 用 MULTI / EXEC 包起来：List / Set / ZSet 的 DEL + 重建、Hash 的
  // HDEL + HSET 必须原子完成，否则中途失败会把原键删掉一半。
  return ['MULTI', ...cmds, 'EXEC'].join('\n');
}

// ---------------------------------------------------------------- 键浏览器展示层

/** 左侧类型筛选条 */
export const REDIS_KINDS: { kind: RedisKeyType | 'all'; label: string }[] = [
  { kind: 'all', label: '全部' },
  { kind: 'string', label: 'string' },
  { kind: 'hash', label: 'hash' },
  { kind: 'list', label: 'list' },
  { kind: 'set', label: 'set' },
  { kind: 'zset', label: 'zset' },
  { kind: 'stream', label: 'stream' },
];

/** 类型徽标：短标签 + 配色 class */
export const KIND_META: Record<string, { label: string; cls: string }> = {
  string: { label: 'S', cls: 'string' },
  hash: { label: 'H', cls: 'hash' },
  list: { label: 'L', cls: 'list' },
  set: { label: 'Set', cls: 'set' },
  zset: { label: 'Z', cls: 'zset' },
  stream: { label: 'X', cls: 'stream' },
  none: { label: '?', cls: 'unknown' },
  unknown: { label: '?', cls: 'unknown' },
};

export function kindMeta(kind: string) {
  return KIND_META[kind] ?? KIND_META.unknown;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

export function formatTtl(ttl: number): string {
  if (ttl === -1) return '永久';
  if (ttl === -2) return '已过期';
  if (ttl < 0) return '-';
  const d = Math.floor(ttl / 86400);
  const h = Math.floor((ttl % 86400) / 3600);
  const m = Math.floor((ttl % 3600) / 60);
  const s = ttl % 60;
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  if (m) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

/** 把用户输入的 TTL 文本解析成秒；返回 null 表示非法 */
export function parseTtl(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}
