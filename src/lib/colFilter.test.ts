import { describe, expect, it } from 'vitest';

import {
  compileFilter,
  compileFilters,
  describeFilter,
  fromLegacy,
  isNumericType,
} from './colFilter';
import type { ColFilter } from './colFilter';
import type { ColumnMeta } from './types';

const COLS: ColumnMeta[] = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
  { name: 'amount', type_name: 'decimal(10,2)', nullable: true },
  { name: 'note', type_name: 'text', nullable: true },
];

const f = (over: Partial<ColFilter>): ColFilter => ({
  column: 'name',
  op: '=',
  value: '',
  ...over,
});

describe('isNumericType', () => {
  it('识别数字类型', () => {
    expect(isNumericType('int')).toBe(true);
    expect(isNumericType('bigint unsigned')).toBe(true);
    expect(isNumericType('decimal(10,2)')).toBe(true);
    expect(isNumericType('double')).toBe(true);
  });

  it('文本类型不算数字', () => {
    expect(isNumericType('varchar(50)')).toBe(false);
    expect(isNumericType('text')).toBe(false);
    expect(isNumericType('datetime')).toBe(false);
  });
});

describe('compileFilter - 文本操作符', () => {
  it('等于', () => {
    expect(compileFilter(f({ op: '=', value: 'abc' }), COLS, 'mysql')).toBe(
      "`name` = 'abc'",
    );
  });

  it('不等于', () => {
    expect(compileFilter(f({ op: '<>', value: 'abc' }), COLS, 'mysql')).toBe(
      "`name` <> 'abc'",
    );
  });

  it('包含 → LIKE %x%', () => {
    expect(compileFilter(f({ op: 'LIKE', value: 'ab' }), COLS, 'mysql')).toBe(
      "`name` LIKE '%ab%' ESCAPE '\\\\'",
    );
  });

  it('PG / SQLite 的 ESCAPE 只写一个反斜杠（MySQL 要写两个）', () => {
    expect(compileFilter(f({ op: 'LIKE', value: 'ab' }), COLS, 'postgres')).toBe(
      `"name" LIKE '%ab%' ESCAPE '\\'`,
    );
    expect(compileFilter(f({ op: 'LIKE', value: 'ab' }), COLS, 'sqlite')).toBe(
      `"name" LIKE '%ab%' ESCAPE '\\'`,
    );
    expect(compileFilter(f({ op: 'LIKE', value: 'ab' }), COLS, 'mysql')).toBe(
      "`name` LIKE '%ab%' ESCAPE '\\\\'",
    );
  });

  it('不包含 → NOT LIKE', () => {
    expect(compileFilter(f({ op: 'NOT LIKE', value: 'ab' }), COLS, 'mysql')).toBe(
      "`name` NOT LIKE '%ab%' ESCAPE '\\\\'",
    );
  });

  it('开头是', () => {
    expect(compileFilter(f({ op: 'BEGINS', value: 'ab' }), COLS, 'mysql')).toBe(
      "`name` LIKE 'ab%' ESCAPE '\\\\'",
    );
  });

  it('结尾是', () => {
    expect(compileFilter(f({ op: 'ENDS', value: 'ab' }), COLS, 'mysql')).toBe(
      "`name` LIKE '%ab' ESCAPE '\\\\'",
    );
  });

  it('LIKE 里的 % 和 _ 被转义，不会变成通配符', () => {
    expect(compileFilter(f({ op: 'LIKE', value: '50%' }), COLS, 'mysql')).toBe(
      "`name` LIKE '%50\\%%' ESCAPE '\\\\'",
    );
    expect(compileFilter(f({ op: 'LIKE', value: 'a_b' }), COLS, 'mysql')).toBe(
      "`name` LIKE '%a\\_b%' ESCAPE '\\\\'",
    );
  });

  it('单引号被转义', () => {
    expect(compileFilter(f({ op: '=', value: "a'b" }), COLS, 'mysql')).toBe(
      "`name` = 'a''b'",
    );
  });

  it('空值返回 null（不生成条件）', () => {
    expect(compileFilter(f({ op: '=', value: '  ' }), COLS, 'mysql')).toBeNull();
    expect(compileFilter(f({ op: 'LIKE', value: '' }), COLS, 'mysql')).toBeNull();
  });
});

describe('compileFilter - 比较操作符', () => {
  it('数字列不加引号', () => {
    expect(compileFilter(f({ column: 'id', op: '>', value: '100' }), COLS, 'mysql')).toBe(
      '`id` > 100',
    );
    expect(
      compileFilter(f({ column: 'amount', op: '<=', value: '9.5' }), COLS, 'mysql'),
    ).toBe('`amount` <= 9.5');
  });

  it('数字列输入非数字时按字符串处理', () => {
    expect(compileFilter(f({ column: 'id', op: '=', value: 'abc' }), COLS, 'mysql')).toBe(
      "`id` = 'abc'",
    );
  });

  it('介于', () => {
    expect(
      compileFilter(f({ column: 'amount', op: 'BETWEEN', value: '1', value2: '9' }), COLS, 'mysql'),
    ).toBe('`amount` BETWEEN 1 AND 9');
  });

  it('介于缺一端返回 null', () => {
    expect(
      compileFilter(f({ column: 'amount', op: 'BETWEEN', value: '1' }), COLS, 'mysql'),
    ).toBeNull();
  });
});

describe('compileFilter - 空值', () => {
  it('为空 / 不为空', () => {
    expect(compileFilter(f({ column: 'note', op: 'IS NULL' }), COLS, 'mysql')).toBe(
      '`note` IS NULL',
    );
    expect(compileFilter(f({ column: 'note', op: 'IS NOT NULL' }), COLS, 'mysql')).toBe(
      '`note` IS NOT NULL',
    );
  });
});

describe('compileFilter - 值列表（IN）', () => {
  it('单个值', () => {
    expect(
      compileFilter(f({ op: 'IN', values: ['a'] }), COLS, 'mysql'),
    ).toBe("`name` IN ('a')");
  });

  it('多个值', () => {
    expect(
      compileFilter(f({ op: 'IN', values: ['a', 'b', 'c'] }), COLS, 'mysql'),
    ).toBe("`name` IN ('a', 'b', 'c')");
  });

  it('数字列的值不加引号', () => {
    expect(
      compileFilter(f({ column: 'id', op: 'IN', values: ['1', '2'] }), COLS, 'mysql'),
    ).toBe('`id` IN (1, 2)');
  });

  it('勾选「空」时追加 IS NULL 并用括号包住', () => {
    expect(
      compileFilter(f({ op: 'IN', values: ['a'], includeNull: true }), COLS, 'mysql'),
    ).toBe("(`name` IN ('a') OR `name` IS NULL)");
  });

  it('只勾「空」', () => {
    expect(compileFilter(f({ op: 'IN', values: [], includeNull: true }), COLS, 'mysql')).toBe(
      '`name` IS NULL',
    );
  });

  it('什么都没勾返回 null', () => {
    expect(compileFilter(f({ op: 'IN', values: [] }), COLS, 'mysql')).toBeNull();
  });

  it('值里的单引号被转义', () => {
    expect(
      compileFilter(f({ op: 'IN', values: ["a'b"] }), COLS, 'mysql'),
    ).toBe("`name` IN ('a''b')");
  });
});

describe('compileFilters', () => {
  it('多个条件用 AND 连接', () => {
    const out = compileFilters(
      [
        { column: 'id', op: '>', value: '1' },
        { column: 'name', op: 'LIKE', value: 'x' },
      ],
      COLS,
      'mysql',
    );
    expect(out).toBe("`id` > 1 AND `name` LIKE '%x%' ESCAPE '\\\\'");
  });

  it('无效条件被跳过', () => {
    const out = compileFilters(
      [
        { column: 'id', op: '>', value: '' },
        { column: 'name', op: '=', value: 'a' },
      ],
      COLS,
      'mysql',
    );
    expect(out).toBe("`name` = 'a'");
  });

  it('全空返回空串', () => {
    expect(compileFilters([], COLS, 'mysql')).toBe('');
  });
});

describe('describeFilter', () => {
  it('文本条件', () => {
    expect(describeFilter({ column: 'name', op: 'LIKE', value: 'ab' })).toBe(
      'name 包含 ab',
    );
  });

  it('空值条件', () => {
    expect(describeFilter({ column: 'note', op: 'IS NULL', value: '' })).toBe(
      'note 为空',
    );
  });

  it('值列表条件', () => {
    expect(
      describeFilter({ column: 'name', op: 'IN', value: '', values: ['a', 'b'] }),
    ).toBe('name 属于 2 个值');
    expect(
      describeFilter({
        column: 'name',
        op: 'IN',
        value: '',
        values: ['a'],
        includeNull: true,
      }),
    ).toBe('name 属于 1 个值 + 空');
  });

  it('介于条件', () => {
    expect(
      describeFilter({ column: 'amount', op: 'BETWEEN', value: '1', value2: '9' }),
    ).toBe('amount 介于 1 ~ 9');
  });
});

describe('fromLegacy（旧格式迁移）', () => {
  it('空输入返回空', () => {
    expect(fromLegacy({}, COLS)).toEqual([]);
    expect(fromLegacy({ name: '  ' }, COLS)).toEqual([]);
  });

  it('NULL / !NULL', () => {
    expect(fromLegacy({ note: 'NULL' }, COLS)).toEqual([
      { column: 'note', op: 'IS NULL', value: '' },
    ]);
    expect(fromLegacy({ note: '!NULL' }, COLS)).toEqual([
      { column: 'note', op: 'IS NOT NULL', value: '' },
    ]);
  });

  it('比较运算符', () => {
    expect(fromLegacy({ id: '>100' }, COLS)).toEqual([
      { column: 'id', op: '>', value: '100' },
    ]);
    expect(fromLegacy({ id: '!=3' }, COLS)).toEqual([
      { column: 'id', op: '<>', value: '3' },
    ]);
  });

  it('裸文本：数字列等值、文本列包含', () => {
    expect(fromLegacy({ id: '42' }, COLS)).toEqual([
      { column: 'id', op: '=', value: '42' },
    ]);
    expect(fromLegacy({ name: 'abc' }, COLS)).toEqual([
      { column: 'name', op: 'LIKE', value: 'abc' },
    ]);
  });

  it('迁移后编译结果与旧实现一致', () => {
    const legacy = { id: '>100', name: 'abc', note: 'NULL' };
    const compiled = compileFilters(fromLegacy(legacy, COLS), COLS, 'mysql');
    expect(compiled).toBe(
      "`id` > 100 AND `name` LIKE '%abc%' ESCAPE '\\\\' AND `note` IS NULL",
    );
  });
});
