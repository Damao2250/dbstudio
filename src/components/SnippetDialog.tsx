import { useEffect, useMemo, useState } from 'react';
import { useDialogKeys } from '../lib/useDialogKeys';
import { snippetDelete, snippetList, snippetSave } from '../lib/api';
import type { Snippet } from '../lib/types';
import { confirmDialog, toast } from '../lib/ui';
import { Icon } from './Icon';

/**
 * 代码段（对齐 Navicat 的 Code Snippet）。
 *
 * 常用 SQL 存起来，双击插入到当前查询编辑器。
 */
export function SnippetDialog({
  onClose,
  onInsert,
}: {
  onClose: () => void;
  onInsert: (sql: string) => void;
}) {
  const [list, setList] = useState<Snippet[]>([]);
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState<Snippet | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    sql: string;
    groupName: string;
    shortcut: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const dialogRef = useDialogKeys(onClose, busy);

  const reload = () => {
    void snippetList()
      .then((l) => {
        setList(l);
        setSel((cur) => l.find((x) => x.id === cur?.id) ?? l[0] ?? null);
      })
      .catch(() => setList([]));
  };

  useEffect(reload, []);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(f) ||
        s.sql.toLowerCase().includes(f) ||
        s.group_name.toLowerCase().includes(f) ||
        s.shortcut.toLowerCase().includes(f),
    );
  }, [list, filter]);

  const groups = useMemo(() => {
    const m = new Map<string, Snippet[]>();
    for (const s of shown) {
      const g = s.group_name || '';
      if (!m.has(g)) m.set(g, []);
      m.get(g)!.push(s);
    }
    return [...m.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0], 'zh')));
  }, [shown]);

  const startNew = () =>
    setEditing({ id: '', name: '', sql: '', groupName: '', shortcut: '' });

  const save = async () => {
    if (!editing) return;
    if (!editing.name.trim()) return toast('请填写名称');
    if (!editing.sql.trim()) return toast('请填写 SQL');
    setBusy(true);
    try {
      const saved = await snippetSave({
        id: editing.id || undefined,
        name: editing.name,
        sql: editing.sql,
        groupName: editing.groupName,
        shortcut: editing.shortcut,
      });
      setEditing(null);
      reload();
      setSel(saved);
      toast('已保存');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (s: Snippet) => {
    const ok = await confirmDialog({
      title: '删除代码段',
      message: `确定删除「${s.name}」？`,
      danger: true,
      okText: '删除',
    });
    if (!ok) return;
    try {
      await snippetDelete(s.id);
      if (sel?.id === s.id) setSel(null);
      reload();
    } catch (e) {
      toast(String(e), 'error');
    }
  };

  return (
    <div className="dialog-overlay" onMouseDown={() => !busy && onClose()}>
      <div className="dialog snippet-modal" ref={dialogRef} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>
            代码段
            <span className="viewer-type">{list.length} 条</span>
          </span>
          <button className="icon-btn" onClick={() => !busy && onClose()}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="snippet-split">
          <div className="snippet-side">
            <div className="snippet-side-head">
              <input
                className="snippet-filter"
                placeholder="过滤…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <button className="icon-btn" title="新建代码段" onClick={startNew}>
                <Icon name="plus" size={12} />
              </button>
            </div>
            <div className="snippet-list">
              {shown.length === 0 && (
                <div className="muted">{list.length === 0 ? '还没有代码段' : '没有匹配项'}</div>
              )}
              {groups.map(([g, items]) => (
                <div key={g || '__none__'}>
                  {g && <div className="snippet-group">{g}</div>}
                  {items.map((s) => (
                    <div
                      key={s.id}
                      className={`snippet-item ${sel?.id === s.id ? 'sel' : ''}`}
                      onClick={() => setSel(s)}
                      onDoubleClick={() => {
                        onInsert(s.sql);
                        onClose();
                      }}
                      title="双击插入到编辑器"
                    >
                      <span className="snippet-name">{s.name}</span>
                      {s.shortcut && <span className="snippet-sc">{s.shortcut}</span>}
                      <button
                        className="icon-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing({
                            id: s.id,
                            name: s.name,
                            sql: s.sql,
                            groupName: s.group_name,
                            shortcut: s.shortcut,
                          });
                        }}
                      >
                        <Icon name="design" size={10} />
                      </button>
                      <button
                        className="icon-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void remove(s);
                        }}
                      >
                        <Icon name="close" size={10} />
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <div className="snippet-main">
            {editing ? (
              <div className="snippet-form">
                <div className="form-row">
                  <label>名称</label>
                  <input
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    placeholder="查最近 10 条"
                    autoFocus
                  />
                </div>
                <div className="form-row">
                  <label>分组</label>
                  <input
                    value={editing.groupName}
                    onChange={(e) => setEditing({ ...editing, groupName: e.target.value })}
                    placeholder="留空表示不分组"
                  />
                </div>
                <div className="form-row">
                  <label>触发词</label>
                  <input
                    value={editing.shortcut}
                    onChange={(e) => setEditing({ ...editing, shortcut: e.target.value })}
                    placeholder="可选，如 sel10"
                  />
                </div>
                <div className="form-row tall">
                  <label>SQL</label>
                  <textarea
                    className="snippet-sql"
                    value={editing.sql}
                    onChange={(e) => setEditing({ ...editing, sql: e.target.value })}
                    spellCheck={false}
                    placeholder="SELECT * FROM t ORDER BY id DESC LIMIT 10"
                  />
                </div>
                <div className="dialog-footer">
                  <span className="spacer" />
                  <button onClick={() => setEditing(null)} disabled={busy}>
                    取消
                  </button>
                  <button className="primary" onClick={save} disabled={busy}>
                    保存
                  </button>
                </div>
              </div>
            ) : !sel ? (
              <div className="empty-hint">左侧选择或新建一个代码段</div>
            ) : (
              <>
                <div className="snippet-detail-head">
                  <span className="snippet-detail-name">{sel.name}</span>
                  {sel.group_name && <span className="snippet-group-tag">{sel.group_name}</span>}
                  {sel.shortcut && <span className="snippet-sc-tag">{sel.shortcut}</span>}
                </div>
                <pre className="snippet-preview">{sel.sql}</pre>
                <div className="snippet-actions">
                  <button
                    className="primary"
                    onClick={() => {
                      onInsert(sel.sql);
                      onClose();
                    }}
                  >
                    插入到编辑器
                  </button>
                  <span className="hint">双击左侧条目也可以插入</span>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="dialog-footer">
          <span className="hint">代码段存在本地，不随连接走</span>
          <span className="spacer" />
          <button onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
