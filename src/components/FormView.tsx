import { useEffect, useMemo, useState } from 'react';
import { cellText } from '../lib/types';
import type { CellValue, ColumnMeta } from '../lib/types';
import { Icon } from './Icon';

/**
 * 表单视图（对齐 Navicat 的 Form View）。
 *
 * 宽表在网格里要横向拖很久，表单视图把**一条记录**竖排成卡片，
 * 长文本/JSON 能完整显示，适合逐条核对数据。
 *
 * 编辑模型与网格一致：双击字段进入编辑，Enter 提交，Esc 取消。
 */
export function FormView({
  columns,
  rows,
  rowIndex,
  onRowChange,
  editable,
  onCommit,
  onDeleteRow,
  pk,
}: {
  columns: ColumnMeta[];
  rows: CellValue[][];
  rowIndex: number;
  onRowChange: (i: number) => void;
  editable: boolean;
  onCommit?: (rowIdx: number, colIdx: number, text: string) => void;
  onDeleteRow?: (rowIdx: number) => void;
  /** 主键列名，用来在字段名旁边打钥匙图标 */
  pk?: string[];
}) {
  const [edit, setEdit] = useState<{ col: number; v: string } | null>(null);

  // 换行时退出编辑，避免把上一行的值提交到新行
  useEffect(() => {
    setEdit(null);
  }, [rowIndex]);

  const row = rows[rowIndex];
  const total = rows.length;

  const pkCols = useMemo(() => new Set(pk ?? []), [pk]);

  if (total === 0) {
    return <div className="grid-empty">没有记录</div>;
  }
  if (!row) {
    return <div className="grid-empty">记录不存在</div>;
  }

  const commit = (colIdx: number, text: string) => {
    const before = row[colIdx];
    const beforeText = !before || before.t === 'Null' ? '' : cellText(before);
    if (text !== beforeText) onCommit?.(rowIndex, colIdx, text);
    setEdit(null);
  };

  return (
    <div className="formview">
      <div className="formview-bar">
        <button
          className="nav-btn"
          disabled={rowIndex <= 0}
          onClick={() => onRowChange(0)}
          title="第一条"
        >
          <Icon name="first" size={12} />
        </button>
        <button
          className="nav-btn"
          disabled={rowIndex <= 0}
          onClick={() => onRowChange(rowIndex - 1)}
          title="上一条"
        >
          <Icon name="chevron-left" size={12} />
        </button>
        <span className="formview-pos">
          <b>{rowIndex + 1}</b> / {total}
        </span>
        <button
          className="nav-btn"
          disabled={rowIndex >= total - 1}
          onClick={() => onRowChange(rowIndex + 1)}
          title="下一条"
        >
          <Icon name="chevron-right" size={12} />
        </button>
        <button
          className="nav-btn"
          disabled={rowIndex >= total - 1}
          onClick={() => onRowChange(total - 1)}
          title="最后一条"
        >
          <Icon name="last" size={12} />
        </button>
        <div className="spacer" />
        {editable && onDeleteRow && (
          <button
            className="danger-btn"
            onClick={() => onDeleteRow(rowIndex)}
            title="删除当前记录"
          >
            删除本条
          </button>
        )}
      </div>

      <div className="formview-body">
        {columns.map((c, i) => {
          const v = row[i];
          const isNull = !v || v.t === 'Null';
          const text = isNull ? '' : cellText(v);
          const editing = edit?.col === i;
          const isPk = pkCols.has(c.name);
          const long = text.length > 80 || text.includes('\n');
          return (
            <div key={c.name} className={`fv-row ${long ? 'tall' : ''}`}>
              <div className="fv-label" title={`${c.name} : ${c.type_name}`}>
                {isPk && <Icon name="key" size={10} />}
                <span className="fv-name">{c.name}</span>
                <span className="fv-type">{c.type_name}</span>
                {!c.nullable && <span className="fv-req" title="NOT NULL">*</span>}
              </div>
              <div className="fv-value">
                {editing ? (
                  long ? (
                    <textarea
                      autoFocus
                      className="fv-editor"
                      value={edit.v}
                      onChange={(e) => setEdit({ col: i, v: e.target.value })}
                      onBlur={() => commit(i, edit.v)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                          commit(i, edit.v);
                        } else if (e.key === 'Escape') {
                          setEdit(null);
                        }
                      }}
                    />
                  ) : (
                    <input
                      autoFocus
                      className="fv-editor"
                      value={edit.v}
                      onChange={(e) => setEdit({ col: i, v: e.target.value })}
                      onBlur={() => commit(i, edit.v)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commit(i, edit.v);
                        else if (e.key === 'Escape') setEdit(null);
                      }}
                    />
                  )
                ) : (
                  <div
                    className={`fv-text ${isNull ? 'null' : ''} ${editable ? 'editable' : ''}`}
                    onDoubleClick={() => {
                      if (editable) setEdit({ col: i, v: text });
                    }}
                    title={editable ? '双击编辑' : text.slice(0, 200)}
                  >
                    {isNull ? 'NULL' : text || <span className="fv-empty">（空）</span>}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
