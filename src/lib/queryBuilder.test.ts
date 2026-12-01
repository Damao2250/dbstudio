import { describe, expect, it } from 'vitest';

import { buildSql, literal, suggestJoins, tableRef } from './queryBuilder';
import type { QbSpec } from './queryBuilder';

const q = (s: string) => `\`${s}\``;
const qs = (s: string) => `'${s.replace(/'/g, "''")}'`;

const base = (over: Partial<QbSpec> = {}): QbSpec => ({
  tables: [{ name: 'users', columns: [] }],
  joins: [],
  where: [],
  order: [],
  limit: null,
  distinct: false,
  ...over,
});

describe('literal', () => {
  it('数字不加引号', () => {
    expect(literal('42', qs)).toBe('42');
    expect(literal('-3.14', qs)).toBe('-3.14');
  });
  it('NULL 用关键字', () => {
    expect(literal('null', qs)).toBe('NULL');
    expect(literal('NULL', qs)).toBe('NULL');
  });
  it('字符串转义', () => {
    expect(literal("O'Brien", qs)).toBe("'O''Brien'");
  });
  it('空值给空串', () => {
    expect(literal('', qs)).toBe("''");
    expect(literal('   ', qs)).toBe("''");
  });
  it('像数字但不是的走字符串', () => {
    expect(literal('12abc', qs)).toBe("'12abc'");
    expect(literal('1.2.3', qs)).toBe("'1.2.3'");
  });
});

describe('tableRef', () => {
  it('无库无别名', () => {
    expect(tableRef({ name: 't', columns: [] }, q)).toBe('`t`');
  });
  it('带库', () => {
    expect(tableRef({ db: 'd', name: 't', columns: [] }, q)).toBe('`d`.`t`');
  });
  it('带别名', () => {
    expect(tableRef({ name: 't', alias: 'x', columns: [] }, q)).toBe('`t` `x`');
  });
  it('别名与表名相同则省略', () => {
    expect(tableRef({ name: 't', alias: 't', columns: [] }, q)).toBe('`t`');
  });
});

describe('buildSql', () => {
  it('空表返回空串', () => {
    expect(buildSql(base({ tables: [] }), q, qs)).toBe('');
  });

  it('单表全列', () => {
    expect(buildSql(base(), q, qs)).toBe('SELECT `users`.*\nFROM `users`;');
  });

  it('选指定列', () => {
    const sql = buildSql(base({ tables: [{ name: 'users', columns: ['id', 'name'] }] }), q, qs);
    expect(sql).toContain('SELECT `users`.`id`,\n       `users`.`name`');
  });

  it('DISTINCT', () => {
    expect(buildSql(base({ distinct: true }), q, qs)).toContain('SELECT DISTINCT');
  });

  it('JOIN + ON', () => {
    const sql = buildSql(
      base({
        tables: [
          { name: 'orders', columns: [] },
          { name: 'users', columns: [] },
        ],
        joins: [
          {
            leftTable: 'orders',
            leftCol: 'user_id',
            rightTable: 'users',
            rightCol: 'id',
            type: 'LEFT',
          },
        ],
      }),
      q,
      qs,
    );
    expect(sql).toContain('LEFT JOIN `users` ON `orders`.`user_id` = `users`.`id`');
  });

  it('无连接条件时用 CROSS JOIN', () => {
    const sql = buildSql(
      base({ tables: [{ name: 'a', columns: [] }, { name: 'b', columns: [] }] }),
      q,
      qs,
    );
    expect(sql).toContain('CROSS JOIN `b`');
  });

  it('WHERE 多条件用 AND 连接', () => {
    const sql = buildSql(
      base({
        where: [
          { table: 'users', column: 'age', op: '>=', value: '18' },
          { table: 'users', column: 'name', op: 'LIKE', value: 'a%' },
        ],
      }),
      q,
      qs,
    );
    expect(sql).toContain('WHERE `users`.`age` >= 18');
    expect(sql).toContain("AND `users`.`name` LIKE 'a%'");
  });

  it('IS NULL 不带值', () => {
    const sql = buildSql(
      base({ where: [{ table: 'users', column: 'email', op: 'IS NULL', value: '' }] }),
      q,
      qs,
    );
    expect(sql).toContain('`users`.`email` IS NULL');
  });

  it('IN 拆成列表', () => {
    const sql = buildSql(
      base({ where: [{ table: 'users', column: 'id', op: 'IN', value: '1, 2, 3' }] }),
      q,
      qs,
    );
    expect(sql).toContain('`users`.`id` IN (1, 2, 3)');
  });

  it('IN 里的字符串会转义', () => {
    const sql = buildSql(
      base({ where: [{ table: 'users', column: 'name', op: 'IN', value: "a,b'c" }] }),
      q,
      qs,
    );
    expect(sql).toContain("IN ('a', 'b''c')");
  });

  it('ORDER BY + LIMIT', () => {
    const sql = buildSql(
      base({
        order: [{ table: 'users', column: 'id', dir: 'DESC' }],
        limit: 100,
      }),
      q,
      qs,
    );
    expect(sql).toContain('ORDER BY `users`.`id` DESC');
    expect(sql).toContain('LIMIT 100');
  });

  it('LIMIT 取整', () => {
    const sql = buildSql(base({ limit: 10.9 }), q, qs);
    expect(sql).toContain('LIMIT 10');
  });

  it('LIMIT 为 0 或 null 时不输出', () => {
    expect(buildSql(base({ limit: 0 }), q, qs)).not.toContain('LIMIT');
    expect(buildSql(base({ limit: null }), q, qs)).not.toContain('LIMIT');
  });

  it('别名参与列引用', () => {
    const sql = buildSql(
      base({
        tables: [{ name: 'users', alias: 'u', columns: ['id'] }],
        where: [{ table: 'users', column: 'id', op: '=', value: '1' }],
      }),
      q,
      qs,
    );
    expect(sql).toContain('SELECT `u`.`id`');
    expect(sql).toContain('WHERE `u`.`id` = 1');
  });

  it('空条件被忽略', () => {
    const sql = buildSql(
      base({ where: [{ table: 'users', column: '', op: '=', value: '1' }] }),
      q,
      qs,
    );
    expect(sql).not.toContain('WHERE');
  });

  it('结尾有分号', () => {
    expect(buildSql(base(), q, qs).endsWith(';')).toBe(true);
  });
});

describe('suggestJoins', () => {
  it('orders.user_id → users.id', () => {
    const js = suggestJoins(
      [
        { name: 'orders', columns: [] },
        { name: 'users', columns: [] },
      ],
      { orders: ['id', 'user_id', 'amount'], users: ['id', 'name'] },
    );
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({
      leftTable: 'orders',
      leftCol: 'user_id',
      rightTable: 'users',
      rightCol: 'id',
    });
  });

  it('反向也能推断', () => {
    const js = suggestJoins(
      [
        { name: 'users', columns: [] },
        { name: 'orders', columns: [] },
      ],
      { users: ['id'], orders: ['id', 'user_id'] },
    );
    expect(js.some((j) => j.leftCol === 'user_id' && j.rightCol === 'id')).toBe(true);
  });

  it('没有匹配列时返回空', () => {
    const js = suggestJoins(
      [
        { name: 'a', columns: [] },
        { name: 'b', columns: [] },
      ],
      { a: ['x'], b: ['y'] },
    );
    expect(js).toEqual([]);
  });
});
