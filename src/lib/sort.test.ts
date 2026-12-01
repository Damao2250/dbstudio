import { describe, expect, it } from 'vitest';

import { parseOrderBy, toggleSort, unquoteIdent } from './sort';

const q = (s: string) => `\`${s}\``;

describe('unquoteIdent', () => {
  it('去掉反引号 / 双引号 / 方括号', () => {
    expect(unquoteIdent('`a`')).toBe('a');
    expect(unquoteIdent('"a"')).toBe('a');
    expect(unquoteIdent('[a]')).toBe('a');
  });

  it('还原转义的引号', () => {
    expect(unquoteIdent('`a``b`')).toBe('a`b');
    expect(unquoteIdent('"a""b"')).toBe('a"b');
  });

  it('无引号原样返回', () => {
    expect(unquoteIdent('a')).toBe('a');
    expect(unquoteIdent('')).toBe('');
    expect(unquoteIdent('a`')).toBe('a`');
  });
});

describe('parseOrderBy', () => {
  it('空值返回空 Map', () => {
    expect(parseOrderBy('').size).toBe(0);
    expect(parseOrderBy(undefined).size).toBe(0);
    expect(parseOrderBy(null).size).toBe(0);
  });

  it('单列', () => {
    const m = parseOrderBy('`a` ASC');
    expect(m.get('a')).toBe('ASC');
  });

  it('多列各自方向正确', () => {
    const m = parseOrderBy('`a` ASC, `b` DESC');
    expect(m.get('a')).toBe('ASC');
    expect(m.get('b')).toBe('DESC');
  });

  it('不会把 id 误判成 order_id（子串匹配 bug）', () => {
    const m = parseOrderBy('`order_id` DESC');
    expect(m.has('id')).toBe(false);
    expect(m.get('order_id')).toBe('DESC');
  });

  it('多列时不会所有列都变成升序', () => {
    const m = parseOrderBy('`a` ASC, `b` DESC');
    // 旧实现 /ASC/i.test(整个字符串) 会让 b 也显示成升序
    expect(m.get('b')).not.toBe('ASC');
  });

  it('支持双引号与无引号', () => {
    expect(parseOrderBy('"a" DESC').get('a')).toBe('DESC');
    expect(parseOrderBy('a DESC').get('a')).toBe('DESC');
  });

  it('大小写不敏感', () => {
    expect(parseOrderBy('`a` asc').get('a')).toBe('ASC');
    expect(parseOrderBy('`a` Desc').get('a')).toBe('DESC');
  });

  it('忽略格式不对的片段', () => {
    const m = parseOrderBy('`a` ASC, garbage, `b` DESC');
    expect(m.size).toBe(2);
    expect(m.get('b')).toBe('DESC');
  });

  it('忽略多余空白', () => {
    expect(parseOrderBy('  `a`   ASC  ,  `b`  DESC  ').get('b')).toBe('DESC');
  });
});

describe('toggleSort', () => {
  it('空排序时点击升序', () => {
    expect(toggleSort('', 'a', q, false)).toBe('`a` ASC');
  });

  it('再次点击同一列切降序', () => {
    expect(toggleSort('`a` ASC', 'a', q, false)).toBe('`a` DESC');
  });

  it('降序再点击回到升序', () => {
    expect(toggleSort('`a` DESC', 'a', q, false)).toBe('`a` ASC');
  });

  it('普通点击会替换掉其他列', () => {
    expect(toggleSort('`a` ASC, `b` DESC', 'c', q, false)).toBe('`c` ASC');
  });

  it('Ctrl 点击追加新列', () => {
    expect(toggleSort('`a` ASC', 'b', q, true)).toBe('`a` ASC, `b` ASC');
  });

  it('Ctrl 点击已升序列切降序，位置不变', () => {
    expect(toggleSort('`a` ASC, `b` ASC', 'a', q, true)).toBe('`a` DESC, `b` ASC');
  });

  it('Ctrl 点击已降序列则移除', () => {
    expect(toggleSort('`a` ASC, `b` DESC', 'b', q, true)).toBe('`a` ASC');
  });

  it('移除最后一列后返回空串', () => {
    expect(toggleSort('`a` DESC', 'a', q, true)).toBe('');
  });

  it('多列追加顺序保持', () => {
    let s = toggleSort('', 'a', q, true);
    s = toggleSort(s, 'b', q, true);
    s = toggleSort(s, 'c', q, true);
    expect(s).toBe('`a` ASC, `b` ASC, `c` ASC');
  });
});
