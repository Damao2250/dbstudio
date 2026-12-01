import { describe, expect, it } from 'vitest';

import {
  addChild,
  cloneNode,
  compileAdv,
  countConds,
  depthOf,
  emptyCond,
  emptyGroup,
  findParent,
  removeNode,
  toggleJoin,
  updateCond,
} from './advFilter';
import type { AdvCond, AdvGroup } from './advFilter';
import type { ColumnMeta } from './types';

const COLS: ColumnMeta[] = [
  { name: 'id', type_name: 'int', nullable: false },
  { name: 'name', type_name: 'varchar(50)', nullable: true },
  { name: 'amount', type_name: 'decimal(10,2)', nullable: true },
  { name: 'memo', type_name: 'text', nullable: true },
];

/** 构造条件节点（固定 id，方便断言） */
const cond = (
  id: string,
  column: string,
  op: AdvCond['op'],
  value = '',
  value2?: string,
): AdvCond => ({ type: 'cond', id, column, op, value, value2 });

const group = (id: string, join: 'AND' | 'OR', children: AdvGroup['children']): AdvGroup => ({
  type: 'group',
  id,
  join,
  children,
});

describe('compileAdv - 单条件', () => {
  it('空节点返回空串', () => {
    expect(compileAdv(null, COLS, 'mysql')).toBe('');
    expect(compileAdv(undefined, COLS, 'mysql')).toBe('');
  });

  it('单个条件不加多余括号', () => {
    const g = group('g', 'AND', [cond('c1', 'name', '=', 'abc')]);
    expect(compileAdv(g, COLS, 'mysql')).toBe("`name` = 'abc'");
  });

  it('没选列的条件被跳过', () => {
    const g = group('g', 'AND', [cond('c1', '', '=', 'x'), cond('c2', 'name', '=', 'a')]);
    expect(compileAdv(g, COLS, 'mysql')).toBe("`name` = 'a'");
  });

  it('没填值的条件被跳过', () => {
    const g = group('g', 'AND', [cond('c1', 'name', '=', ''), cond('c2', 'id', '>', '5')]);
    expect(compileAdv(g, COLS, 'mysql')).toBe('`id` > 5');
  });

  it('IS NULL 不需要值', () => {
    const g = group('g', 'AND', [cond('c1', 'memo', 'IS NULL')]);
    expect(compileAdv(g, COLS, 'mysql')).toBe('`memo` IS NULL');
  });
});

describe('compileAdv - AND / OR 组合', () => {
  it('两个条件 AND', () => {
    const g = group('g', 'AND', [
      cond('c1', 'name', '=', 'a'),
      cond('c2', 'id', '>', '5'),
    ]);
    expect(compileAdv(g, COLS, 'mysql')).toBe("(`name` = 'a' AND `id` > 5)");
  });

  it('两个条件 OR', () => {
    const g = group('g', 'OR', [
      cond('c1', 'name', '=', 'a'),
      cond('c2', 'id', '>', '5'),
    ]);
    expect(compileAdv(g, COLS, 'mysql')).toBe("(`name` = 'a' OR `id` > 5)");
  });

  it('嵌套组各自加括号，优先级不依赖 SQL 默认规则', () => {
    // (name = 'a' OR id > 5) AND (amount > 100)
    const g = group('root', 'AND', [
      group('g1', 'OR', [cond('c1', 'name', '=', 'a'), cond('c2', 'id', '>', '5')]),
      cond('c3', 'amount', '>', '100'),
    ]);
    expect(compileAdv(g, COLS, 'mysql')).toBe(
      "((`name` = 'a' OR `id` > 5) AND `amount` > 100)",
    );
  });

  it('三层嵌套', () => {
    const g = group('root', 'OR', [
      group('g1', 'AND', [
        cond('c1', 'id', '>', '1'),
        group('g2', 'OR', [cond('c2', 'name', '=', 'x'), cond('c3', 'name', '=', 'y')]),
      ]),
      cond('c4', 'memo', 'IS NULL'),
    ]);
    expect(compileAdv(g, COLS, 'mysql')).toBe(
      "((`id` > 1 AND (`name` = 'x' OR `name` = 'y')) OR `memo` IS NULL)",
    );
  });

  it('空组被整组跳过', () => {
    const g = group('root', 'AND', [
      group('g1', 'OR', [cond('c1', '', '=', '')]),
      cond('c2', 'id', '>', '5'),
    ]);
    expect(compileAdv(g, COLS, 'mysql')).toBe('`id` > 5');
  });

  it('全空返回空串', () => {
    expect(compileAdv(group('g', 'AND', [cond('c1', '', '=', '')]), COLS, 'mysql')).toBe('');
  });

  it('只有一个有效条件时不加括号', () => {
    const g = group('root', 'AND', [
      group('g1', 'OR', [cond('c1', '', '=', ''), cond('c2', 'id', '>', '5')]),
    ]);
    expect(compileAdv(g, COLS, 'mysql')).toBe('`id` > 5');
  });

  it('方言影响标识符引用', () => {
    const g = group('g', 'AND', [cond('c1', 'name', '=', 'a')]);
    expect(compileAdv(g, COLS, 'postgres')).toBe(`"name" = 'a'`);
  });
});

describe('countConds', () => {
  it('空节点为 0', () => {
    expect(countConds(null)).toBe(0);
  });

  it('统计有效条件（没选列的不算）', () => {
    const g = group('root', 'AND', [
      cond('c1', 'name', '=', 'a'),
      group('g1', 'OR', [cond('c2', 'id', '>', '1'), cond('c3', '', '=', '')]),
    ]);
    expect(countConds(g)).toBe(2);
  });
});

describe('cloneNode', () => {
  it('深拷贝，改副本不影响原对象', () => {
    const g = group('root', 'AND', [cond('c1', 'name', '=', 'a')]);
    const copy = cloneNode(g);
    (copy.children[0] as AdvCond).value = 'b';
    expect((g.children[0] as AdvCond).value).toBe('a');
  });

  it('嵌套组也深拷贝', () => {
    const g = group('root', 'AND', [group('g1', 'OR', [cond('c1', 'id', '>', '1')])]);
    const copy = cloneNode(g);
    ((copy.children[0] as AdvGroup).children[0] as AdvCond).value = '9';
    expect(((g.children[0] as AdvGroup).children[0] as AdvCond).value).toBe('1');
  });
});

describe('findParent / removeNode', () => {
  const tree = group('root', 'AND', [
    cond('c1', 'name', '=', 'a'),
    group('g1', 'OR', [cond('c2', 'id', '>', '1'), cond('c3', 'memo', 'IS NULL')]),
  ]);

  it('找到顶层节点的父组', () => {
    const r = findParent(tree, 'c1');
    expect(r?.parent.id).toBe('root');
    expect(r?.index).toBe(0);
  });

  it('找到嵌套节点的父组', () => {
    const r = findParent(tree, 'c3');
    expect(r?.parent.id).toBe('g1');
    expect(r?.index).toBe(1);
  });

  it('找不到返回 null', () => {
    expect(findParent(tree, 'nope')).toBeNull();
  });

  it('删除顶层节点', () => {
    const r = removeNode(tree, 'c1');
    expect(r.children).toHaveLength(1);
    expect((r.children[0] as AdvGroup).id).toBe('g1');
  });

  it('删除嵌套节点', () => {
    const r = removeNode(tree, 'c2');
    const g1 = r.children[1] as AdvGroup;
    expect(g1.children).toHaveLength(1);
    expect((g1.children[0] as AdvCond).id).toBe('c3');
  });

  it('删除不存在的 id 不改变结构', () => {
    const r = removeNode(tree, 'nope');
    expect(r.children).toHaveLength(2);
  });
});

describe('updateCond', () => {
  it('更新嵌套条件', () => {
    const tree = group('root', 'AND', [group('g1', 'OR', [cond('c1', 'id', '>', '1')])]);
    const r = updateCond(tree, 'c1', { value: '99', op: '<' });
    const c = (r.children[0] as AdvGroup).children[0] as AdvCond;
    expect(c.value).toBe('99');
    expect(c.op).toBe('<');
  });

  it('不改原对象', () => {
    const tree = group('root', 'AND', [cond('c1', 'id', '>', '1')]);
    updateCond(tree, 'c1', { value: '99' });
    expect((tree.children[0] as AdvCond).value).toBe('1');
  });
});

describe('toggleJoin', () => {
  it('AND ↔ OR', () => {
    const tree = group('root', 'AND', [group('g1', 'OR', [])]);
    expect(toggleJoin(tree, 'root').join).toBe('OR');
    expect(toggleJoin(tree, 'g1').join).toBe('AND');
  });

  it('切换嵌套组不影响根', () => {
    const tree = group('root', 'AND', [group('g1', 'OR', [])]);
    const r = toggleJoin(tree, 'g1');
    expect(r.join).toBe('AND');
    expect((r.children[0] as AdvGroup).join).toBe('AND');
  });
});

describe('addChild', () => {
  it('往根组追加', () => {
    const tree = group('root', 'AND', [cond('c1', 'id', '>', '1')]);
    const r = addChild(tree, 'root', emptyCond('name'));
    expect(r.children).toHaveLength(2);
  });

  it('往嵌套组追加', () => {
    const tree = group('root', 'AND', [group('g1', 'OR', [])]);
    const r = addChild(tree, 'g1', emptyCond('name'));
    expect((r.children[0] as AdvGroup).children).toHaveLength(1);
  });
});

describe('depthOf', () => {
  it('根是 1，嵌套递增', () => {
    const tree = group('root', 'AND', [group('g1', 'OR', [group('g2', 'AND', [])])]);
    expect(depthOf(tree, 'root')).toBe(1);
    expect(depthOf(tree, 'g1')).toBe(2);
    expect(depthOf(tree, 'g2')).toBe(3);
  });

  it('找不到返回 0', () => {
    expect(depthOf(group('root', 'AND', []), 'nope')).toBe(0);
  });
});

describe('emptyGroup / emptyCond', () => {
  it('新分组自带一个空条件', () => {
    const g = emptyGroup();
    expect(g.join).toBe('AND');
    expect(g.children).toHaveLength(1);
    expect(g.children[0].type).toBe('cond');
  });

  it('id 唯一', () => {
    const a = emptyCond();
    const b = emptyCond();
    expect(a.id).not.toBe(b.id);
  });
});
