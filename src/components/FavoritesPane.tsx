import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../store/app';
import type { Favorite } from '../lib/types';
import { promptDialog } from '../lib/ui';
import { Icon } from './Icon';

/** 收藏项类型 → 图标名 */
const KIND_ICON: Record<string, string> = {
  table: 'table',
  view: 'eye',
  query: 'terminal',
  snippet: 'file',
  database: 'database',
  function: 'function',
  procedure: 'procedure',
  trigger: 'trigger',
  event: 'event',
};

/** 空组名的显示文案（后端用空串表示「未分组」） */
const UNGROUPED = '未分组';

/** 把扁平收藏列表按虚拟组归并，组按名称排序、未分组永远排最后 */
export function groupFavorites(list: Favorite[]): { group: string; items: Favorite[] }[] {
  const map = new Map<string, Favorite[]>();
  for (const f of list) {
    const g = f.group_name.trim() || UNGROUPED;
    const arr = map.get(g);
    if (arr) arr.push(f);
    else map.set(g, [f]);
  }
  return [...map.entries()]
    .map(([group, items]) => ({
      group,
      items: items.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh')),
    }))
    .sort((a, b) => {
      if (a.group === UNGROUPED) return 1;
      if (b.group === UNGROUPED) return -1;
      return a.group.localeCompare(b.group, 'zh');
    });
}

/** 收藏项是否可打开（查询/代码段靠 SQL，其余靠 db+table） */
export function canOpen(f: Favorite): boolean {
  if (f.kind === 'query' || f.kind === 'snippet') return f.sql.trim() !== '';
  return f.table.trim() !== '';
}

export function FavoritesPane() {
  const favorites = useApp((s) => s.favorites);
  const loadFavorites = useApp((s) => s.loadFavorites);
  const removeFavorite = useApp((s) => s.removeFavorite);
  const updateFavorite = useApp((s) => s.updateFavorite);
  const openQueryTab = useApp((s) => s.openQueryTab);
  const openDataTab = useApp((s) => s.openDataTab);
  const connect = useApp((s) => s.connect);
  const activeConnId = useApp((s) => s.activeConnId);

  const [open, setOpen] = useState(true);
  const [closedGroups, setClosedGroups] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; fav: Favorite } | null>(null);

  useEffect(() => {
    void loadFavorites();
  }, [loadFavorites]);

  const groups = useMemo(() => groupFavorites(favorites), [favorites]);

  const openFav = async (f: Favorite) => {
    if (!canOpen(f)) return;
    // 收藏项可能来自别的连接：先切过去（connect 内部已连上就只切换，不重连）
    if (f.conn_id && f.conn_id !== activeConnId) {
      await connect(f.conn_id);
    }
    if (f.kind === 'query' || f.kind === 'snippet') {
      openQueryTab(f.sql, f.name);
    } else {
      await openDataTab(f.db, f.table);
    }
  };

  const rename = async (f: Favorite) => {
    const next = await promptDialog({
      title: '重命名收藏',
      value: f.name,
      placeholder: '收藏名称',
    });
    if (next === null) return;
    const name = next.trim();
    if (!name || name === f.name) return;
    await updateFavorite(f, { name });
  };

  const moveTo = async (f: Favorite) => {
    const next = await promptDialog({
      title: '移动到虚拟组',
      message: '留空表示移回「未分组」',
      value: f.group_name || '',
      placeholder: '虚拟组名称',
    });
    if (next === null) return;
    const groupName = next.trim();
    if (groupName === f.group_name) return;
    await updateFavorite(f, { groupName });
  };

  return (
    <div className="fav-pane">
      <div className="sidebar-head">
        <span
          className="fav-toggle"
          onClick={() => setOpen((v) => !v)}
          title={open ? '折叠收藏夹' : '展开收藏夹'}
        >
          <span className="caret">{open ? '\u25be' : '\u25b8'}</span>
          收藏夹
        </span>
        <span className="fav-count">{favorites.length}</span>
      </div>

      {open && (
        <div className="fav-list">
          {favorites.length === 0 && (
            <div className="fav-empty">
              在表 / 库上右键「加入收藏夹」，即可跨库固定常用对象
            </div>
          )}

          {groups.map(({ group, items }) => {
            const collapsed = closedGroups.includes(group);
            return (
              <div key={group}>
                <div
                  className="tree-row group"
                  style={{ paddingLeft: 6 }}
                  onClick={() =>
                    setClosedGroups((prev) =>
                      prev.includes(group) ? prev.filter((g) => g !== group) : [...prev, group],
                    )
                  }
                  title="点击折叠 / 展开该虚拟组"
                >
                  <span className="caret">{collapsed ? '\u25b8' : '\u25be'}</span>
                  <span className="ico">
                    <Icon name="folder" size={13} />
                  </span>
                  <span className="label">{group}</span>
                  <span className="tree-count">{items.length}</span>
                </div>

                {!collapsed &&
                  items.map((f) => (
                    <div
                      key={f.id}
                      className="tree-row table"
                      style={{ paddingLeft: 18 }}
                      onClick={() => void openFav(f)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ x: e.clientX, y: e.clientY, fav: f });
                      }}
                      title={
                        canOpen(f)
                          ? `${f.kind} · ${f.db ? `${f.db}.` : ''}${f.table || f.name}`
                          : '该项缺少打开所需的信息'
                      }
                    >
                      <span className="caret" />
                      <span className="ico">
                        <Icon name={KIND_ICON[f.kind] ?? 'file'} size={13} />
                      </span>
                      <span className="label">{f.name}</span>
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      )}

      {menu && (
        <>
          <div
            className="menu-mask"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />
          <div className="ctx-menu" style={{ left: menu.x, top: menu.y }}>
            <div
              onClick={() => {
                void openFav(menu.fav);
                setMenu(null);
              }}
            >
              打开
            </div>
            <div
              onClick={() => {
                void rename(menu.fav);
                setMenu(null);
              }}
            >
              重命名…
            </div>
            <div
              onClick={() => {
                void moveTo(menu.fav);
                setMenu(null);
              }}
            >
              移动到虚拟组…
            </div>
            <div className="sep" />
            <div
              className="danger"
              onClick={() => {
                void removeFavorite(menu.fav.id);
                setMenu(null);
              }}
            >
              从收藏夹移除
            </div>
          </div>
        </>
      )}
    </div>
  );
}
