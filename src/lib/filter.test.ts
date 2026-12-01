import { describe, expect, it } from 'vitest';

import { buildColumnFilter, mergeFilter, quoteIdent } from './filter';
import type { ColumnMeta } from './types';

const COLS: ColumnMeta[] = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
  { name: 'amount', type_name: 'decimal(10,2)', nullable: true },
  { name: 'note', type_name: 'text', nullable: true },
];

describe('quoteIdent', () => {
  it('MySQL 用反引号并转义', () => {
    expect(quoteIdent('a`b', 'mysql')).toBe('`a``b`');
    expect(quoteIdent('t', 'mariadb')).toBe('`t`');
  });

  it('PG / SQLite 用双引号并转义', () => {
    expect(quoteIdent('a"b', 'postgres')).toBe('"a""b"');
    expect(quoteIdent('t', 'sqlite')).toBe('"t"');
  });
});

describe('buildColumnFilter', () => {
  it('空输入不产生条件', () => {
    expect(buildColumnFilter({}, COLS, 'mysql')).toBe('');
    expect(buildColumnFilter({ id: '   ' }, COLS, 'mysql')).toBe('');
  });

  it('文本列默认 LIKE 包含', () => {
    expect(buildColumnFilter({ name: 'abc' }, COLS, 'mysql')).toBe(
      "`name` LIKE '%abc%'",
    );
  });

  it('数字列默认等值', () => {
    expect(buildColumnFilter({ id: '42' }, COLS, 'mysql')).toBe('`id` = 42');
  });

  it('比较运算符', () => {
    expect(buildColumnFilter({ id: '>100' }, COLS, 'mysql')).toBe('`id` > 100');
    expect(buildColumnFilter({ id: '<=9' }, COLS, 'mysql')).toBe('`id` <= 9');
    expect(buildColumnFilter({ amount: '>=1.5' }, COLS, 'mysql')).toBe(
      '`amount` >= 1.5',
    );
  });

  it('!= 归一化成 <>', () => {
    expect(buildColumnFilter({ id: '!=3' }, COLS, 'mysql')).toBe('`id` <> 3');
    expect(buildColumnFilter({ id: '<>3' }, COLS, 'mysql')).toBe('`id` <> 3');
  });

  it('NULL / !NULL', () => {
    expect(buildColumnFilter({ note: 'NULL' }, COLS, 'mysql')).toBe(
      '`note` IS NULL',
    );
    expect(buildColumnFilter({ note: '!NULL' }, COLS, 'mysql')).toBe(
      '`note` IS NOT NULL',
    );
    expect(buildColumnFilter({ note: 'null' }, COLS, 'mysql')).toBe(
      '`note` IS NULL',
    );
  });

  it('单引号被转义，不能注入', () => {
    expect(buildColumnFilter({ name: "a'b" }, COLS, 'mysql')).toBe(
      "`name` LIKE '%a''b%'",
    );
    expect(buildColumnFilter({ name: "x'; DROP TABLE t; --" }, COLS, 'mysql')).toBe(
      "`name` LIKE '%x''; DROP TABLE t; --%'",
    );
  });

  it('数字列输入非数字时按字符串处理', () => {
    expect(buildColumnFilter({ id: 'abc' }, COLS, 'mysql')).toBe("`id` = 'abc'");
  });

  it('多个条件用 AND 连接', () => {
    const out = buildColumnFilter({ id: '>1', name: 'x' }, COLS, 'mysql');
    expect(out).toBe("`id` > 1 AND `name` LIKE '%x%'");
  });

  it('未知列按文本处理', () => {
    expect(buildColumnFilter({ ghost: 'v' }, COLS, 'mysql')).toBe(
      "`ghost` LIKE '%v%'",
    );
  });
});

describe('mergeFilter', () => {
  it('两边都空返回空', () => {
    expect(mergeFilter('', {}, COLS, 'mysql')).toBe('');
    expect(mergeFilter('   ', {}, COLS, 'mysql')).toBe('');
  });

  it('只有原始 WHERE', () => {
    expect(mergeFilter('id > 1', {}, COLS, 'mysql')).toBe('(id > 1)');
  });

  it('只有列筛选', () => {
    expect(mergeFilter('', { id: '5' }, COLS, 'mysql')).toBe('(`id` = 5)');
  });

  it('两边都有时各自加括号，避免 OR 优先级错乱', () => {
    const out = mergeFilter('a = 1 OR b = 2', { id: '5' }, COLS, 'mysql');
    // 关键：必须是 (a = 1 OR b = 2) AND (`id` = 5)
    // 不能是 a = 1 OR b = 2 AND `id` = 5
    expect(out).toBe('(a = 1 OR b = 2) AND (`id` = 5)');
  });

  it('原始 WHERE 首尾空白被裁掉', () => {
    expect(mergeFilter('  id > 1  ', {}, COLS, 'mysql')).toBe('(id > 1)');
  });
});
