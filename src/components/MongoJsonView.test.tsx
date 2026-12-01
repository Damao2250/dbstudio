import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MongoJsonView } from './MongoJsonView';
import type { CellValue, ColumnMeta } from '../lib/types';

const columns: ColumnMeta[] = [
  { name: '_id', type_name: 'objectId', nullable: false },
  { name: 'name', type_name: 'string', nullable: true },
  { name: 'nested', type_name: 'object', nullable: true },
];

const rows: CellValue[][] = [
  [
    { t: 'Text', v: 'abc123' },
    { t: 'Text', v: 'damao' },
    { t: 'Text', v: '{"score":42,"tags":["a","b"]}' },
  ],
  [
    { t: 'Text', v: 'def456' },
    { t: 'Text', v: 'dbstudio' },
    { t: 'Null' },
  ],
];

describe('MongoJsonView', () => {
  it('渲染格式化 JSON 与可展开字段树', () => {
    const { container } = render(
      createElement(MongoJsonView, {
        columns,
        rows,
        rowIndex: 0,
        onRowChange: vi.fn(),
      }),
    );
    expect(container.querySelector('.mongo-json-pre')?.textContent).toContain('"name": "damao"');
    expect(container.querySelectorAll('.json-node').length).toBeGreaterThan(0);
    expect(container.textContent).toContain('score');
  });

  it('上一行 / 下一行切换', () => {
    const onRowChange = vi.fn();
    const { container } = render(
      createElement(MongoJsonView, {
        columns,
        rows,
        rowIndex: 1,
        onRowChange,
      }),
    );
    const buttons = [...container.querySelectorAll('.mongo-json-nav button')];
    fireEvent.click(buttons[0]);
    expect(onRowChange).toHaveBeenCalledWith(0);
  });

  it('下一行按钮', () => {
    const onRowChange = vi.fn();
    const { container } = render(
      createElement(MongoJsonView, {
        columns,
        rows,
        rowIndex: 0,
        onRowChange,
      }),
    );
    const buttons = [...container.querySelectorAll('.mongo-json-nav button')];
    fireEvent.click(buttons[1]);
    expect(onRowChange).toHaveBeenCalledWith(1);
  });

  it('空行显示 0 / 0', () => {
    const { container } = render(
      createElement(MongoJsonView, {
        columns,
        rows: [],
        rowIndex: 0,
        onRowChange: vi.fn(),
      }),
    );
    expect(container.textContent).toContain('0 / 0');
  });
});
