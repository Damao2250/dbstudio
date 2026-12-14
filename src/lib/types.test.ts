import { describe, expect, it } from 'vitest';

/**
 * types.ts 里的两个纯函数：cellText（显示）和 textToCell（编辑回写）。
 *
 * 这两个函数直接决定「界面上看到什么」和「UPDATE 发出去什么」，
 * 一旦出错就是数据损坏级别的问题，所以逐分支覆盖。
 */

import { cellText, textToCell } from './types';
import type { CellValue } from './types';

describe('cellText', () => {
  it('undefined 返回空串', () => {
    expect(cellText(undefined)).toBe('');
  });

  it('Null 显示 NULL', () => {
    expect(cellText({ t: 'Null' })).toBe('NULL');
  });

  it('Int 转字符串', () => {
    expect(cellText({ t: 'Int', v: 42 })).toBe('42');
  });

  it('UInt 转字符串', () => {
    expect(cellText({ t: 'UInt', v: 7 })).toBe('7');
  });

  it('Float 保留小数', () => {
    expect(cellText({ t: 'Float', v: 1.5 })).toBe('1.5');
  });

  it('Float 整数不补 .0', () => {
    expect(cellText({ t: 'Float', v: 100 })).toBe('100');
  });

  it('Text 原样返回', () => {
    expect(cellText({ t: 'Text', v: 'hello' })).toBe('hello');
  });

  it('Text 空串返回空串', () => {
    expect(cellText({ t: 'Text', v: '' })).toBe('');
  });

  it('Date 原样返回', () => {
    expect(cellText({ t: 'Date', v: '2024-01-01' })).toBe('2024-01-01');
  });

  it('Time 原样返回', () => {
    expect(cellText({ t: 'Time', v: '12:00:00' })).toBe('12:00:00');
  });

  it('Bytes 显示长度而不是内容', () => {
    expect(
      cellText({ t: 'Bytes', v: { len: 1024, preview: '0xdeadbeef' } } as unknown as CellValue),
    ).toBe('<BLOB 1024 B>');
  });

  it('Bytes 长度为 0', () => {
    expect(
      cellText({ t: 'Bytes', v: { len: 0, preview: '' } } as unknown as CellValue),
    ).toBe('<BLOB 0 B>');
  });
});

describe('textToCell', () => {
  it('输入 NULL 得到 Null', () => {
    expect(textToCell('NULL', undefined)).toEqual({ t: 'Null' });
  });

  it('输入 NULL 即使原来是数字也得到 Null', () => {
    expect(textToCell('NULL', { t: 'Int', v: 1 })).toEqual({ t: 'Null' });
  });

  it('输入空串得到 Null（非文本列）', () => {
    expect(textToCell('', { t: 'Int', v: 1 })).toEqual({ t: 'Null' });
  });

  it('输入空串且原值是文本时保留空串', () => {
    // 文本列的空串和 NULL 语义不同，不能一律当 NULL
    expect(textToCell('', { t: 'Text', v: 'abc' })).toEqual({ t: 'Text', v: '' });
  });

  it('输入空串且无原值时得到 Null', () => {
    expect(textToCell('', undefined)).toEqual({ t: 'Null' });
  });

  it('原值是 Int 时按数字解析', () => {
    expect(textToCell('42', { t: 'Int', v: 1 })).toEqual({ t: 'Int', v: 42 });
  });

  it('整数列不静默截断小数', () => {
    expect(textToCell('42.9', { t: 'Int', v: 1 })).toEqual({ t: 'Text', v: '42.9' });
  });

  it('超过安全范围的整数保留全部十进制位和类型', () => {
    const v = '18446744073709551615';
    expect(textToCell(v, { t: 'UInt', v: 1 })).toEqual({ t: 'UInt', v });
    expect(textToCell('-9223372036854775808', { t: 'Int', v: 1 })).toEqual({
      t: 'Int', v: '-9223372036854775808',
    });
  });

  it('原值是 Int 但输入负数', () => {
    expect(textToCell('-7', { t: 'Int', v: 1 })).toEqual({ t: 'Int', v: -7 });
  });

  it('原值是 UInt 时按数字解析', () => {
    expect(textToCell('9', { t: 'UInt', v: 1 })).toEqual({ t: 'Int', v: 9 });
  });

  it('原值是 Float 时保留小数', () => {
    expect(textToCell('1.25', { t: 'Float', v: 0 })).toEqual({ t: 'Float', v: 1.25 });
  });

  it('原值是 Float 但输入非数字时退化为文本', () => {
    expect(textToCell('abc', { t: 'Float', v: 0 })).toEqual({ t: 'Text', v: 'abc' });
  });

  it('原值是 Int 但输入非数字时退化为文本', () => {
    expect(textToCell('12abc', { t: 'Int', v: 0 })).toEqual({ t: 'Text', v: '12abc' });
  });

  it('原值是文本时保持文本', () => {
    expect(textToCell('hello', { t: 'Text', v: 'x' })).toEqual({ t: 'Text', v: 'hello' });
  });

  it('原值是日期时保持文本', () => {
    expect(textToCell('2024-12-31', { t: 'Date', v: '2024-01-01' })).toEqual({
      t: 'Text',
      v: '2024-12-31',
    });
  });

  it('原值是 Null 时按文本处理', () => {
    expect(textToCell('abc', { t: 'Null' })).toEqual({ t: 'Text', v: 'abc' });
  });

  it('原值是 Bytes 时按文本处理', () => {
    expect(
      textToCell('0xff', { t: 'Bytes', v: { len: 1, preview: '0x00' } } as unknown as CellValue),
    ).toEqual({ t: 'Text', v: '0xff' });
  });

  it('文本里含单引号原样保留（转义由方言层负责）', () => {
    expect(textToCell("O'Brien", { t: 'Text', v: '' })).toEqual({
      t: 'Text',
      v: "O'Brien",
    });
  });

  it('文本里含反斜杠原样保留', () => {
    expect(textToCell('a\\b', { t: 'Text', v: '' })).toEqual({ t: 'Text', v: 'a\\b' });
  });

  it('字符串 "NULL" 会被当成 NULL（已知取舍）', () => {
    // 想存字面量 NULL 需要走 SQL 编辑器；这里保持与 Navicat 一致的行为
    expect(textToCell('NULL', { t: 'Text', v: 'x' })).toEqual({ t: 'Null' });
  });

  it('前后空格保留', () => {
    expect(textToCell('  x  ', { t: 'Text', v: '' })).toEqual({ t: 'Text', v: '  x  ' });
  });

  it('纯空格不被当成空串', () => {
    expect(textToCell('   ', { t: 'Int', v: 1 })).toEqual({ t: 'Text', v: '   ' });
  });
});
