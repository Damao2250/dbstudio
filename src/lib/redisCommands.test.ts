import { describe, expect, it } from 'vitest';

import { REDIS_COMMANDS, REDIS_TEMPLATES } from './redisCommands';

describe('Redis 命令补全 / 模板', () => {
  it('命令清单覆盖常用类型且没有重复', () => {
    const labels = REDIS_COMMANDS.map((c) => c.label);
    expect(labels.length).toBeGreaterThan(80);
    expect(new Set(labels).size).toBe(labels.length);
    for (const cmd of ['GET', 'SET', 'HSET', 'LRANGE', 'SMEMBERS', 'ZADD', 'XRANGE', 'INFO']) {
      expect(labels).toContain(cmd);
    }
  });

  it('每条命令都有说明和插入文本', () => {
    for (const c of REDIS_COMMANDS) {
      expect(c.detail.length).toBeGreaterThan(0);
      expect(c.apply.length).toBeGreaterThan(0);
    }
  });

  it('模板非空且不重复', () => {
    const labels = REDIS_TEMPLATES.map((t) => t.label);
    expect(labels.length).toBeGreaterThan(10);
    expect(new Set(labels).size).toBe(labels.length);
    for (const t of REDIS_TEMPLATES) expect(t.text.length).toBeGreaterThan(0);
  });
});
