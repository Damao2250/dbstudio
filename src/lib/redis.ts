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
