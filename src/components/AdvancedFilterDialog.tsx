import { useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import {
  MAX_DEPTH,
  addChild,
  cloneNode,
  compileAdv,
  countConds,
  depthOf,
  emptyCond,
  emptyGroup,
  removeNode,
  toggleJoin,
  updateCond,
} from '../lib/advFilter';
import type { AdvGroup, AdvNode } from '../lib/advFilter';
import { OP_GROUPS } from '../lib/colFilter';
import type { FilterOp } from '../lib/colFilter';
import type { ColumnMeta, DbKind } from '../lib/types';
import { Icon } from './Icon';

/**
 * 高级筛选对话框（对齐 Navicat）。
 *
 * 支持 AND / OR 任意嵌套，每层括号在 SQL 预览里可见，
 * 用户看到的括号结构就是实际执行的语义。
 */
export function AdvancedFilterDialog({
  columns,
  kind,
  initial,
  db,
  table,
  onApply,
  onClose,
}: {
  columns: ColumnMeta[];
  kind: DbKind | string;
  initial: AdvGroup | null;
  db: string;
  table: string;
  onApply: (g: AdvGroup | null) => void;
  onClose: () => void;
}) {
  const [root, setRoot] = useState<AdvGroup>(() =>
    initial ? cloneNode(initial) : emptyGroup('AND'),
  );
  const dialogRef = useDialogKeys(onClose);

  const sql = useMemo(() => compileAdv(root, columns, kind), [root, columns, kind]);
  const n = countConds(root);

  const apply = () => {
    onApply(n > 0 ? root : null);
    onClose();
  };

  const renderNode = (node: AdvNode, parent: AdvGroup, depth: number) => {
    if (node.type === 'cond') {
      return (
        <div key={node.id} className="af-cond">
          <select
            value={node.column}
            onChange={(e) =>
              setRoot((r) => updateCond(r, node.id, { column: e.target.value }))
            }
          >
            <option value="">— 列 —</option>
            {columns.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={node.op}
            onChange={(e) =>
              setRoot((r) => updateCond(r, node.id, { op: e.target.value as FilterOp }))
            }
          >
            {OP_GROUPS.flatMap((g) =>
              g.ops.map((o) => (
                <option key={o.op} value={o.op}>
                  {o.label}
                </option>
              )),
            )}
          </select>

          {node.op !== 'IS NULL' && node.op !== 'IS NOT NULL' && (
            <input
              value={node.value}
              placeholder={node.op === 'BETWEEN' ? '下界' : '值'}
              onChange={(e) =>
                setRoot((r) => updateCond(r, node.id, { value: e.target.value }))
              }
            />
          )}
          {node.op === 'BETWEEN' && (
            <input
              value={node.value2 ?? ''}
              placeholder="上界"
              onChange={(e) =>
                setRoot((r) => updateCond(r, node.id, { value2: e.target.value }))
              }
            />
          )}

          <button
            type="button"
            className="icon-btn af-del"
            title="删除条件"
            onClick={() => setRoot((r) => removeNode(r, node.id))}
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      );
    }

    // 嵌套分组
    const canNest = depth < MAX_DEPTH;
    return (
      <div key={node.id} className={`af-group af-depth-${depth}`}>
        <div className="af-group-head">
          <button
            type="button"
            className={`af-join ${node.join === 'OR' ? 'or' : ''}`}
            title="点击切换 AND / OR"
            onClick={() => setRoot((r) => toggleJoin(r, node.id))}
          >
            {node.join}
          </button>
          <span className="af-group-hint">
            {node.join === 'AND' ? '以下条件全部满足' : '以下条件满足任一'}
          </span>
          <span className="spacer" />
          {canNest && (
            <button
              type="button"
              className="af-mini"
              onClick={() => setRoot((r) => addChild(r, node.id, emptyGroup('OR')))}
            >
              + 分组
            </button>
          )}
          <button
            type="button"
            className="af-mini"
            onClick={() => setRoot((r) => addChild(r, node.id, emptyCond()))}
          >
            + 条件
          </button>
          {parent.id !== node.id && (
            <button
              type="button"
              className="icon-btn af-del"
              title="删除分组"
              onClick={() => setRoot((r) => removeNode(r, node.id))}
            >
              <Icon name="close" size={11} />
            </button>
          )}
        </div>
        <div className="af-group-body">
          {node.children.length === 0 && (
            <div className="af-empty">（空分组，不会参与筛选）</div>
          )}
          {node.children.map((c) => renderNode(c, node, depth + 1))}
        </div>
      </div>
    );
  };

  return (
    <div className="dialog-overlay" onMouseDown={onClose}>
      <div
        className="dialog af-modal"
        ref={dialogRef}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <span>
            高级筛选
            <span className="af-target">
              {db}.{table}
            </span>
          </span>
          <button className="icon-btn" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="af-body">{renderNode(root, root, 1)}</div>

        <div className="af-preview">
          <div className="af-preview-head">
            SQL 预览
            {n > 0 && <span className="af-count">{n} 个条件</span>}
          </div>
          <pre>{sql ? `WHERE ${sql}` : '-- 添加条件后这里会实时生成'}</pre>
        </div>

        <div className="dialog-footer">
          <button
            type="button"
            className="af-reset"
            onClick={() => setRoot(emptyGroup('AND'))}
          >
            重置
          </button>
          <span className="spacer" />
          <button onClick={onClose}>取消</button>
          <button className="primary" onClick={apply} disabled={n === 0}>
            应用筛选
          </button>
        </div>
      </div>
    </div>
  );
}

/** 判断某个分组是否为空（用于工具栏按钮的角标） */
export function advIsEmpty(g: AdvGroup | null | undefined): boolean {
  return countConds(g) === 0;
}

/** 供外部构造初始分组 */
export function makeRoot(): AdvGroup {
  return emptyGroup('AND');
}

/** 供外部判断嵌套深度 */
export { depthOf };
