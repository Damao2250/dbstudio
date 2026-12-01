import type { CellValue, ColumnMeta } from '../lib/types';
import { cellText } from '../lib/types';
import { Icon } from './Icon';

function parseCell(c: CellValue | undefined): unknown {
  const t = cellText(c);
  if (t === 'NULL') return null;
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      return JSON.parse(t);
    } catch {
      return t;
    }
  }
  return t;
}

function JsonNode({ name, value, depth }: { name: string; value: unknown; depth: number }) {
  if (value !== null && typeof value === 'object') {
    const entries: [string, unknown][] = Array.isArray(value)
      ? value.map((v, i) => [String(i), v])
      : Object.entries(value as Record<string, unknown>);
    const isArray = Array.isArray(value);
    return (
      <details className="json-node" open={depth < 2}>
        <summary>
          <span className="json-key">{name}</span>
          <span className="json-type">
            {isArray ? `[${entries.length}]` : `{${entries.length}}`}
          </span>
        </summary>
        <div className="json-children">
          {entries.map(([k, v]) => (
            <JsonNode key={k} name={k} value={v} depth={depth + 1} />
          ))}
        </div>
      </details>
    );
  }
  const type =
    value === null
      ? 'null'
      : typeof value === 'number'
        ? 'number'
        : typeof value === 'boolean'
          ? 'bool'
          : 'string';
  return (
    <div className="json-leaf">
      <span className="json-key">{name}:</span>
      <span className={`json-val ${type}`}>
        {value === null ? 'null' : String(value)}
      </span>
    </div>
  );
}

/**
 * MongoDB 文档的 JSON / 树视图（Navicat 第 6 章）。
 *
 * 左侧是格式化 JSON，右侧是可折叠的字段树；嵌套对象和数组都能展开。
 */
export function MongoJsonView({
  columns,
  rows,
  rowIndex,
  onRowChange,
}: {
  columns: ColumnMeta[];
  rows: CellValue[][];
  rowIndex: number;
  onRowChange: (i: number) => void;
}) {
  const row = rows[Math.min(rowIndex, Math.max(0, rows.length - 1))] ?? [];
  const doc: Record<string, unknown> = {};
  columns.forEach((c, i) => {
    doc[c.name] = parseCell(row[i]);
  });

  return (
    <div className="mongo-json-view">
      <div className="mongo-json-nav">
        <button
          onClick={() => onRowChange(Math.max(0, rowIndex - 1))}
          disabled={rowIndex <= 0}
        >
          <Icon name="chevron-left" size={12} /> 上一行
        </button>
        <span className="dim">
          {rows.length === 0 ? '0 / 0' : `${rowIndex + 1} / ${rows.length}`}
        </span>
        <button
          onClick={() => onRowChange(Math.min(rows.length - 1, rowIndex + 1))}
          disabled={rowIndex >= rows.length - 1}
        >
          下一行 <Icon name="chevron-right" size={12} />
        </button>
      </div>
      <div className="mongo-json-body">
        <pre className="mongo-json-pre">{JSON.stringify(doc, null, 2)}</pre>
        <div className="mongo-json-tree">
          <JsonNode name="document" value={doc} depth={0} />
        </div>
      </div>
    </div>
  );
}
