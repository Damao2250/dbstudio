import { describe, expect, it } from 'vitest';
import { formatBytes, formatTtl, kindMeta, parseTtl } from './redis';

import {
  buildRedisSaveScript,
  parseHashRows,
  parseZSetRows,
  redisQuote,
  type RedisSaveDraft,
} from './redis';
import type { CellValue } from './types';

const text = (v: string): CellValue => ({ t: 'Text', v });

function draft(patch: Partial<RedisSaveDraft>): RedisSaveDraft {
  return {
    key: 'k',
    type: 'string',
    ttl: -1,
    stringValue: '',
    hash: [],
    list: [],
    set: [],
    zset: [],
    removedHashFields: [],
    ...patch,
  };
}

describe('redisQuote', () => {
  it('转义引号、反斜杠和控制字符', () => {
    expect(redisQuote('a"b\\c\nd\te')).toBe('"a\\"b\\\\c\\nd\\te"');
  });
});

describe('Redis 结果解析', () => {
  it('兼容扁平 HGETALL 和两列表', () => {
    expect(parseHashRows([[text('f1')], [text('v1')], [text('f2')], [text('v2')]])).toEqual([
      { field: 'f1', value: 'v1' },
      { field: 'f2', value: 'v2' },
    ]);
    expect(parseHashRows([[text('f1'), text('v1')]])).toEqual([{ field: 'f1', value: 'v1' }]);
  });

  it('兼容扁平 ZRANGE WITHSCORES 和两列表', () => {
    expect(parseZSetRows([[text('a')], [text('1')], [text('b')], [text('2')]])).toEqual([
      { member: 'a', score: '1' },
      { member: 'b', score: '2' },
    ]);
    expect(parseZSetRows([[text('a'), text('1')]])).toEqual([{ member: 'a', score: '1' }]);
  });
});

describe('buildRedisSaveScript', () => {
  it('String 保存并保留 TTL', () => {
    expect(
      buildRedisSaveScript(draft({ key: 'k', type: 'string', stringValue: 'v', ttl: 60 })),
    ).toBe('MULTI\nSET "k" "v"\nEXPIRE "k" 60\nEXEC');
  });

  it('Hash 删除旧字段并写入新值', () => {
    expect(
      buildRedisSaveScript(
        draft({
          type: 'hash',
          hash: [{ field: 'name', value: 'damao' }],
          removedHashFields: ['old'],
        }),
      ),
    ).toBe('MULTI\nHDEL "k" "old"\nHSET "k" "name" "damao"\nEXEC');
  });

  it('List 重建内容', () => {
    expect(buildRedisSaveScript(draft({ type: 'list', list: ['a', 'b'] }))).toBe(
      'MULTI\nDEL "k"\nRPUSH "k" "a"\nRPUSH "k" "b"\nEXEC',
    );
  });

  it('ZSet 分数必须是数字', () => {
    expect(() =>
      buildRedisSaveScript(draft({ type: 'zset', zset: [{ member: 'a', score: 'x' }] })),
    ).toThrow(/分数/);
    expect(() =>
      buildRedisSaveScript(draft({ type: 'zset', zset: [{ member: 'a', score: ' ' }] })),
    ).toThrow(/分数/);
  });

  it('Stream 只读，不生成命令', () => {
    expect(buildRedisSaveScript(draft({ type: 'stream' }))).toBe('');
  });
});

describe('键浏览器展示层', () => {
  it('formatTtl 覆盖永久 / 过期 / 天-时-分-秒', () => {
    expect(formatTtl(-1)).toBe('永久');
    expect(formatTtl(-2)).toBe('已过期');
    expect(formatTtl(45)).toBe('45 秒');
    expect(formatTtl(125)).toBe('2 分 5 秒');
    expect(formatTtl(3 * 3600 + 600)).toBe('3 小时 10 分');
    expect(formatTtl(2 * 86400 + 3600)).toBe('2 天 1 小时');
  });

  it('formatBytes 按 1024 进位', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024 * 3)).toBe('3.0 MB');
  });

  it('parseTtl 只接受非负整数', () => {
    expect(parseTtl('60')).toBe(60);
    expect(parseTtl(' 0 ')).toBe(0);
    expect(parseTtl('')).toBeNull();
    expect(parseTtl('-1')).toBeNull();
    expect(parseTtl('1.5')).toBeNull();
    expect(parseTtl('abc')).toBeNull();
  });

  it('kindMeta 对未知类型兜底', () => {
    expect(kindMeta('hash')).toEqual({ label: 'H', cls: 'hash' });
    expect(kindMeta('whatever')).toEqual({ label: '?', cls: 'unknown' });
  });
});
