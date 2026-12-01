import { describe, expect, it } from 'vitest';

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
