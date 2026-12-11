import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useApp } from '../store/app';
import { api } from '../lib/api';
import { ConnectionDialog } from './ConnectionDialog';
import { TableDesigner } from './TableDesigner';
import { HistoryPanel } from './HistoryPanel';
import { Icon } from './Icon';
import { FavoritesPane } from './FavoritesPane';
import { buildTree, firstChildIndex, parentIndex } from '../lib/tree';
import { OBJECT_GROUPS as GROUPS } from '../lib/objectGroups';
import type { TreeNode } from '../lib/tree';
import { confirmDialog, toast } from '../lib/ui';
import { copyText } from '../lib/clipboard';
import { clampMenu } from '../lib/menu';
import type { ConnectionInput, ConnectionRow, DbKind } from '../lib/types';

interface Menu {
  x: number;
  y: number;
  db: string;
  table: string;
  kind: string;
}


const BADGE: Record<DbKind, { text: string; cls: string }> = {
  mysql: { text: 'My', cls: 'mysql' },
  mariadb: { text: 'Ma', cls: 'mariadb' },
  postgres: { text: 'Pg', cls: 'postgres' },
  sqlite: { text: 'SL', cls: 'sqlite' },
  sqlserver: { text: 'MS', cls: 'sqlserver' },
  redis: { text: 'Rd', cls: 'redis' },
  mongodb: { text: 'Mg', cls: 'mongodb' },
  gauss: { text: 'Gs', cls: 'gauss' },
  oracle: { text: 'Or', cls: 'oracle' },
  snowflake: { text: 'Sf', cls: 'snowflake' },
  dm: { text: 'DM', cls: 'dm' },
};

function DbBadge({ kind }: { kind: DbKind }) {
  const b = BADGE[kind] ?? BADGE.mysql;
  return <span className={`db-badge ${b.cls}`}>{b.text}</span>;
}

export function Sidebar({ width }: { width: number }) {
  const connections = useApp((s) => s.connections);
  const session = useApp((s) => s.session);
  /** Redis 的对象树只有「库」，没有表 / 视图 / 函数这些分组 */
  const isRedis = session?.kind === 'redis';
  const sessions = useApp((s) => s.sessions);
  const activeConnId = useApp((s) => s.activeConnId);
  const connectingIds = useApp((s) => s.connectingIds);
  const connect = useApp((s) => s.connect);
  const disconnect = useApp((s) => s.disconnect);
  const setActiveConn = useApp((s) => s.setActiveConn);
  const collapseAll = useApp((s) => s.collapseAll);
  const setInfoTarget = useApp((s) => s.setInfoTarget);
  const loadConnections = useApp((s) => s.loadConnections);
  const databases = useApp((s) => s.databases);
  const tablesByDb = useApp((s) => s.tablesByDb);
  const columnsByTable = useApp((s) => s.columnsByTable);
  const expandedDbs = useApp((s) => s.expandedDbs);
  const expandedTables = useApp((s) => s.expandedTables);
  const toggleDb = useApp((s) => s.toggleDb);
  const expandDb = useApp((s) => s.expandDb);
  const toggleTable = useApp((s) => s.toggleTable);
  const openQueryTab = useApp((s) => s.openQueryTab);
  const openDataTab = useApp((s) => s.openDataTab);
  const openDdlTab = useApp((s) => s.openDdlTab);
  const openObjectDdlTab = useApp((s) => s.openObjectDdlTab);
  const openErTab = useApp((s) => s.openErTab);
  const openRedisTab = useApp((s) => s.openRedisTab);
  const loadDatabases = useApp((s) => s.loadDatabases);
  const refreshTables = useApp((s) => s.refreshTables);
  const loadTablespaces = useApp((s) => s.loadTablespaces);
  const newConnectionOpen = useApp((s) => s.newConnectionOpen);
  const setNewConnectionOpen = useApp((s) => s.setNewConnectionOpen);
  const connDraft = useApp((s) => s.connDraft);
  const setConnDraft = useApp((s) => s.setConnDraft);
  const historyOpen = useApp((s) => s.historyOpen);
  const setHistoryOpen = useApp((s) => s.setHistoryOpen);
  const setTransferOpen = useApp((s) => s.setTransferOpen);
  const setImportOpen = useApp((s) => s.setImportOpen);
  const setDatagenTarget = useApp((s) => s.setDatagenTarget);
  const setProfileTarget = useApp((s) => s.setProfileTarget);
  const setAnalyzeDb = useApp((s) => s.setAnalyzeDb);
  const setDictOpen = useApp((s) => s.setDictOpen);
  const setDebugDb = useApp((s) => s.setDebugDb);
  const addFavorite = useApp((s) => s.addFavorite);

  const [editConn, setEditConn] = useState<ConnectionInput | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  /** 单击选中的连接（纯 UI 状态，不触发连接） */
  const [selectedConnId, setSelectedConnId] = useState<string | null>(null);
  /** 连接行的右键菜单 */
  const [connMenu, setConnMenu] = useState<{
    x: number;
    y: number;
    conn: ConnectionRow;
  } | null>(null);
  const [designer, setDesigner] = useState<{ db: string; table?: string } | null>(null);
  const [navTab, setNavTab] = useState<'connections' | 'favorites'>('connections');
  const [connFilter, setConnFilter] = useState('');
  const [filter, setFilter] = useState('');
  /** 对象树类型筛选：只显示选中的分组（空 = 全部）。默认值来自「选项 → 对象树」 */
  const defaultObjectFilter = useApp((s) => s.settings.objectFilter);
  const defaultObjectFilterKey = defaultObjectFilter.join(',');
  const [kindFilter, setKindFilter] = useState<string[]>(defaultObjectFilter);
  const [closedGroups, setClosedGroups] = useState<string[]>([]);
  const [closedConnGroups, setClosedConnGroups] = useState<string[]>([]);
  /** 键盘导航焦点（扁平树下标） */
  const [focusIdx, setFocusIdx] = useState(-1);
  const treeRef = useRef<HTMLDivElement | null>(null);
  /**
   * 单击表节点会展开列，双击表节点会打开数据标签。
   *
   * 浏览器在 dblclick 之前会先发两次 click，如果 click 里直接 toggleTable，
   * 双击就变成「展开 → 折叠」：树内容先变高再变矮，浏览器把 scrollTop
   * 夹到新的最大值（也就是底部），刚双击的那张表直接被顶出视野。
   *
   * 所以单击的展开动作延后到双击判定窗口之后再执行，dblclick 时取消。
   */
  // 选项里改了默认类型筛选，立即按新配置走
  useEffect(() => {
    setKindFilter(defaultObjectFilterKey ? defaultObjectFilterKey.split(',') : []);
  }, [defaultObjectFilterKey]);

  const clickTimer = useRef<number | null>(null);
  const cancelPendingClick = () => {
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
  };
  useEffect(() => cancelPendingClick, []);

  const activeKind = connections.find((c) => c.id === session?.session_id)?.kind ?? 'mysql';

  const remove = async (id: string) => {
    if (!(await confirmDialog({
      title: '删除连接',
      message: '确定删除该连接？已保存的密码也会从系统密钥库中移除。',
      danger: true,
      okText: '删除',
    }))) return;
    try {
      await api.connectionDelete(id);
      if (session?.session_id === id) await disconnect();
      await loadConnections();
    } catch (e) {
      toast(`删除连接失败：${String(e)}`, 'error');
    }
  };

  const dropTable = async (db: string, table: string) => {
    if (!session) return;
    if (!(await confirmDialog({
      title: '删除表',
      message: `确定删除表 ${db}.${table}？此操作不可恢复。`,
      danger: true,
      okText: '删除',
    }))) return;
    try {
      await api.tableDrop(session.session_id, db, table);
      await refreshTables(db);
    } catch (e) {
      toast(String(e), 'error');
    }
  };

  const truncateTable = async (db: string, table: string) => {
    if (!session) return;
    if (!(await confirmDialog({
      title: '截断表',
      message:
        `确定截断表 ${db}.${table}？\n\n` +
        '所有数据将被删除，自增计数器会重置为 1。此操作不可恢复。',
      danger: true,
      okText: '截断',
    }))) return;
    try {
      await api.tableTruncate(session.session_id, db, table);
      await refreshTables(db);
      toast(`已截断 ${db}.${table}`);
    } catch (e) {
      toast(String(e), 'error');
    }
  };

  const dropObject = async (db: string, name: string, kind: string) => {
    if (!session) return;
    const label =
      kind === 'function'
        ? '函数'
        : kind === 'procedure'
          ? '存储过程'
          : kind === 'trigger'
            ? '触发器'
            : kind === 'event'
              ? '事件'
              : kind === 'sequence'
                ? '序列'
                : kind === 'package'
                  ? '包'
                  : kind === 'type'
                    ? '类型'
                    : kind === 'tablespace'
                      ? '表空间'
                      : kind === 'extension'
                        ? '扩展'
                        : kind === 'recyclebin'
                          ? '回收站对象'
                          : '视图';
    if (
      !(await confirmDialog({
        title: `删除${label}`,
        message: `确定删除${label} ${db}.${name}？此操作不可恢复。`,
        danger: true,
        okText: '删除',
      }))
    )
      return;
    try {
      await api.objectDrop(session.session_id, db, name, kind);
      await refreshTables(db);
    } catch (e) {
      toast(String(e), 'error');
    }
  };

  // 连接按分组归并（无分组的排最后），并支持按名称/主机搜索
  const connGroups = useMemo(() => {
    const q = connFilter.trim().toLowerCase();
    const list = q
      ? connections.filter((c) =>
          [c.name, c.host, c.kind, c.group_name ?? '']
            .join(' ')
            .toLowerCase()
            .includes(q),
        )
      : connections;
    const map = new Map<string, typeof connections>();
    for (const c of list) {
      const g = (c.group_name ?? '').trim();
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(c);
    }
    return [...map.entries()]
      .sort((a, b) => {
        if (!a[0]) return 1;
        if (!b[0]) return -1;
        return a[0].localeCompare(b[0], 'zh');
      })
      .map(([name, items]) => ({ name, items }));
  }, [connections, connFilter]);

  /** 展开 / 折叠任意节点 */
  const activateNode = (node: TreeNode, expand: boolean) => {
    if (node.type === 'db') {
      // Redis 的「库」不是模式容器，展开没有意义：直接开键浏览器
      if (isRedis) {
        openRedisTab(node.db);
        return;
      }
      if (expand !== expandedDbs.includes(node.db)) void toggleDb(node.db);
    } else if (node.type === 'group') {
      const gKey = `${node.db}:${node.kind}`;
      setClosedGroups((prev) =>
        expand ? prev.filter((x) => x !== gKey) : prev.includes(gKey) ? prev : [...prev, gKey],
      );
    } else if (node.type === 'table') {
      const tKey = `${node.db}.${node.table}`;
      if (expand !== expandedTables.includes(tKey)) void toggleTable(node.db, node.table);
    }
  };

  const treeNodes = useMemo(
    () =>
      buildTree(
        {
          databases,
          tablesByDb,
          columnsByTable,
          expandedDbs,
          closedGroups,
          expandedTables,
          filter,
        },
        // Redis 没有表 / 视图 / 函数这些分组，键列表在 Redis 工作台里浏览
        isRedis
          ? []
          : kindFilter.length
            ? GROUPS.filter((g) => kindFilter.includes(g.kind))
            : GROUPS,
      ),
    [
      databases,
      tablesByDb,
      columnsByTable,
      expandedDbs,
      closedGroups,
      expandedTables,
      filter,
      kindFilter,
      isRedis,
    ],
  );

  /**
   * 对象树虚拟滚动。
   * 大库（1000+ 表）展开后如果全量渲染，DOM 节点过多会卡顿。
   * 行高固定 24px（.tree-row），用虚拟滚动只渲染可见区域。
   */
  const virtualizer = useVirtualizer({
    count: treeNodes.length,
    getScrollElement: () => treeRef.current,
    estimateSize: () => 24,
    overscan: 20,
  });

  return (
    <aside className="sidebar" style={{ width, flex: `0 0 ${width}px` }}>
      <div className="sidebar-nav" role="tablist" aria-label="导航">
        <button
          role="tab"
          aria-selected={navTab === 'connections'}
          className={navTab === 'connections' ? 'active' : ''}
          onClick={() => setNavTab('connections')}
        >
          <Icon name="database" size={12} />
          连接
        </button>
        <button
          role="tab"
          aria-selected={navTab === 'favorites'}
          className={navTab === 'favorites' ? 'active' : ''}
          onClick={() => setNavTab('favorites')}
        >
          <Icon name="folder" size={12} />
          收藏
        </button>
      </div>

      {navTab === 'connections' ? (
        <>
      <div className="sidebar-head">
        <span>连接</span>
        <span>
          <button
            className="icon-btn"
            title="全部展开"
            onClick={() => {
              setClosedGroups([]);
              setClosedConnGroups([]);
              // 用幂等的 expandDb：它会顺带把表清单拉下来。
              // 不能先 setState 再 toggleDb —— toggleDb 看到已展开会直接折叠回去。
              for (const db of databases) void expandDb(db);
            }}
          >
            <Icon name="expand" size={12} />
          </button>
          <button
            className="icon-btn"
            title="全部折叠"
            onClick={() => {
              setClosedGroups(databases.flatMap((db) => GROUPS.map((g) => `${db}:${g.kind}`)));
              setClosedConnGroups(['*']);
              // 必须走 store 的 collapseAll，直接 setState 会让 treeByConn 不同步，
              // 切到别的连接再切回来，展开状态又「复活」了
              collapseAll();
            }}
          >
            <Icon name="collapse" size={12} />
          </button>
          <button className="icon-btn" title="查询历史" onClick={() => setHistoryOpen(true)}>
            <Icon name="clock" size={12} />
          </button>
          <button className="icon-btn" title="新建连接" onClick={() => setNewConnectionOpen(true)}>
            <Icon name="plus" size={12} />
          </button>
        </span>
      </div>

      <div className="conn-search">
        <input
          value={connFilter}
          onChange={(e) => setConnFilter(e.target.value)}
          placeholder="搜索连接…"
          aria-label="搜索连接"
        />
      </div>

      <div className="conn-list">
        {connections.length === 0 && <div className="hint">还没有连接，点右上角 ＋ 新建</div>}
        {connections.length > 0 && connGroups.length === 0 && (
          <div className="hint">没有匹配的连接</div>
        )}
        {connGroups.map((g) => {
          const gOpen =
            !closedConnGroups.includes('*') && !closedConnGroups.includes(g.name);
          return (
            <div key={g.name || '__ungrouped__'}>
              {g.name && (
                <div
                  className="conn-group"
                  onClick={() =>
                    setClosedConnGroups((prev) =>
                      prev.includes(g.name)
                        ? prev.filter((x) => x !== g.name)
                        : [...prev, g.name],
                    )
                  }
                >
                  <span className="caret">{gOpen ? '\u25be' : '\u25b8'}</span>
                  <Icon name="folder" size={11} />
                  <span className="label">{g.name}</span>
                  <span className="tree-count">{g.items.length}</span>
                </div>
              )}
              {gOpen &&
                g.items.map((c) => {
                  const connected = !!sessions[c.id];
                  const active = activeConnId === c.id;
                  const busy = connectingIds.includes(c.id);
                  return (
                    <div
                      key={c.id}
                      className={`conn-item ${active ? 'active' : ''} ${connected ? 'connected' : ''} ${selectedConnId === c.id ? 'selected' : ''} ${g.name ? 'nested' : ''}`}
                      style={
                        c.color
                          ? ({ ['--conn-color' as string]: c.color } as CSSProperties)
                          : undefined
                      }
                    >
                      <div
                        className="conn-main"
                        title={
                          busy
                            ? '连接中…'
                            : connected
                              ? active
                                ? '当前连接（双击刷新对象树）'
                                : '单击切换到此连接 · 双击重新加载'
                              : '双击连接（或选中后按 Enter）'
                        }
                        onClick={() => {
                          // 单击只做选中，绝不发起连接 —— 误点一下就连库很烦。
                          // 已经连上的才顺带切过去（这是「切换」，不是「连接」）。
                          setSelectedConnId(c.id);
                          if (connected) setActiveConn(c.id);
                        }}
                        onDoubleClick={() => {
                          // 双击才是连接动作
                          setSelectedConnId(c.id);
                          if (connected) {
                            setActiveConn(c.id);
                            void loadDatabases();
                          } else {
                            void connect(c.id);
                          }
                        }}
                        onKeyDown={(e) => {
                          // 键盘可达：选中后 Enter 连接 / 切换
                          if (e.key !== 'Enter') return;
                          e.preventDefault();
                          if (connected) setActiveConn(c.id);
                          else void connect(c.id);
                        }}
                        tabIndex={0}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedConnId(c.id);
                          setConnMenu({ x: e.clientX, y: e.clientY, conn: c });
                        }}
                      >
                        <span
                          className={`dot ${connected ? 'on' : ''} ${busy ? 'busy' : ''}`}
                          style={c.color ? { background: c.color } : undefined}
                        />
                        <DbBadge kind={c.kind} />
                        <span className="conn-name">{c.name}</span>
                        <span className="conn-sub">
                          {busy ? '连接中…' : c.kind === 'sqlite' ? 'file' : `${c.host}:${c.port}`}
                        </span>
                      </div>
                      <div className="conn-actions">
                        <button
                          className="icon-btn"
                          title="编辑连接"
                          onClick={() =>
                            setEditConn({
                              id: c.id,
                              name: c.name,
                              kind: c.kind,
                              host: c.host,
                              port: c.port,
                              username: c.username,
                              password: '',
                              database: c.database ?? '',
                              ssl: c.ssl,
                              ssl_mode: c.ssl_mode,
                              ssl_ca: c.ssl_ca ?? '',
                              ssl_cert: c.ssl_cert ?? '',
                              ssl_key: c.ssl_key ?? '',
                              charset: c.charset ?? '',
                              connect_timeout_secs: c.connect_timeout_secs ?? 10,
                              color: c.color,
                              group_name: c.group_name,
                              file: c.file ?? '',
                              legacy_syntax: c.legacy_syntax,
                              ssh: c.ssh
                                ? {
                                    host: c.ssh.host,
                                    port: c.ssh.port,
                                    username: c.ssh.username,
                                    auth_type: c.ssh.auth_type === 'key' ? 'key' : 'password',
                                    password: '',
                                    key_path: c.ssh.key_path ?? '',
                                    passphrase: '',
                                    has_secret: c.ssh.has_secret,
                                  }
                                : null,
                              proxy: c.proxy
                                ? {
                                    kind: c.proxy.kind,
                                    host: c.proxy.host,
                                    port: c.proxy.port,
                                    username: c.proxy.username ?? '',
                                    password: '',
                                  }
                                : null,
                            })
                          }
                        >
                          <Icon name="design" size={11} />
                        </button>
                        <button className="icon-btn" title="删除连接" onClick={() => remove(c.id)}>
                          <Icon name="close" size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          );
        })}
      </div>

      {session && (
        <>
          <div className="sidebar-head">
            <span>对象</span>
            <span className="ver">{session.version}</span>
          </div>
          <div className="tree-filter">
            <input
              placeholder={isRedis ? '过滤数据库…' : '过滤数据库 / 表…'}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {!isRedis && (
              <div className="tree-kind-chips" role="group" aria-label="对象类型筛选">
                <button
                  className={kindFilter.length === 0 ? 'active' : ''}
                  onClick={() => setKindFilter([])}
                >
                  全部
                </button>
                {GROUPS.map((g) => (
                  <button
                    key={g.kind}
                    className={kindFilter.includes(g.kind) ? 'active' : ''}
                    onClick={() => {
                      const turningOn = !kindFilter.includes(g.kind);
                      setKindFilter((prev) =>
                        prev.includes(g.kind)
                          ? prev.filter((x) => x !== g.kind)
                          : [...prev, g.kind],
                      );
                      // 表空间懒加载：MySQL 的 INNODB_TABLESPACES 在大库上要十几秒，
                      // 不能随对象树首屏一起查，只在用户主动筛选时才拉。
                      if (turningOn && g.kind === 'tablespace') {
                        for (const db of databases) void loadTablespaces(db);
                      }
                    }}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div
            className="tree"
            ref={treeRef}
            tabIndex={0}
            onKeyDown={(e) => {
              if (!treeNodes.length) return;
              const cur = focusIdx >= 0 && focusIdx < treeNodes.length ? focusIdx : 0;
              const node = treeNodes[cur];
              const expanded = 'expanded' in node ? node.expanded : false;
              const focusAt = (i: number) => {
                if (i < 0 || i >= treeNodes.length) return;
                setFocusIdx(i);
                // 虚拟滚动下目标行可能未渲染，先滚动到可见区再聚焦
                virtualizer.scrollToIndex(i, { align: 'auto' });
                requestAnimationFrame(() => {
                  const el = treeRef.current?.querySelector<HTMLElement>(`[data-tn="${i}"]`);
                  el?.focus();
                });
              };
              switch (e.key) {
                case 'ArrowDown':
                  e.preventDefault();
                  focusAt(Math.min(treeNodes.length - 1, cur + 1));
                  break;
                case 'ArrowUp':
                  e.preventDefault();
                  focusAt(Math.max(0, cur - 1));
                  break;
                case 'ArrowRight': {
                  e.preventDefault();
                  if (!expanded) {
                    activateNode(node, true);
                  } else {
                    const c = firstChildIndex(treeNodes, cur);
                    if (c >= 0) focusAt(c);
                  }
                  break;
                }
                case 'ArrowLeft': {
                  e.preventDefault();
                  if (expanded) {
                    activateNode(node, false);
                  } else {
                    const pi = parentIndex(treeNodes, cur);
                    if (pi >= 0) focusAt(pi);
                  }
                  break;
                }
                case 'Enter':
                  e.preventDefault();
                  if (node.type === 'table') {
                    if (node.tableLike) void openDataTab(node.db, node.table);
                    else void openObjectDdlTab(node.db, node.table, node.kind);
                  } else if (node.type === 'column') {
                    void copyText(node.column);
                  } else {
                    activateNode(node, !expanded);
                  }
                  break;
                case ' ': {
                  e.preventDefault();
                  if (node.type === 'table' && !node.tableLike) return;
                  activateNode(node, !expanded);
                  break;
                }
                case 'Home':
                  e.preventDefault();
                  focusAt(0);
                  break;
                case 'End':
                  e.preventDefault();
                  focusAt(treeNodes.length - 1);
                  break;
              }
            }}
          >
            {treeNodes.length > 0 && (
              <div
                style={{
                  height: virtualizer.getTotalSize(),
                  position: 'relative',
                  width: '100%',
                }}
              >
                {virtualizer.getVirtualItems().map((vi) => {
                  const i = vi.index;
                  const node = treeNodes[i];
                  if (!node) return null;
                  const focused = focusIdx === i;
                  const cls = `tree-row ${node.type === 'db' ? 'db' : node.type === 'group' ? 'group' : node.type === 'table' ? 'table' : 'column'}${focused ? ' focused' : ''}`;
                  const indent = {
                    paddingLeft: 6 + node.depth * 12,
                    position: 'absolute' as const,
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${vi.start}px)`,
                  };

              if (node.type === 'db') {
                if (isRedis) {
                  return (
                    <div
                      key={node.key}
                      data-tn={i}
                      tabIndex={-1}
                      className={cls}
                      style={indent}
                      onClick={() => {
                        setFocusIdx(i);
                        openRedisTab(node.db);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({
                          x: e.clientX,
                          y: e.clientY,
                          db: node.db,
                          table: '',
                          kind: 'database',
                        });
                      }}
                      title="打开 Redis 工作台（键列表 + 键内容）"
                    >
                      <span className="ico ico-db">
                        <Icon name="database" size={13} />
                      </span>
                      <span className="label">db{node.db}</span>
                    </div>
                  );
                }
                return (
                  <div
                    key={node.key}
                    data-tn={i}
                    tabIndex={-1}
                    className={cls}
                    style={indent}
                    onClick={() => {
                      setFocusIdx(i);
                      void toggleDb(node.db);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({
                        x: e.clientX,
                        y: e.clientY,
                        db: node.db,
                        table: '',
                        kind: 'database',
                      });
                    }}
                    title="右键：ER 图 / 模式分析 / 数据字典"
                  >
                    <span className="caret">{node.expanded ? '\u25be' : '\u25b8'}</span>
                    <span className="ico ico-db">
                      <Icon name="database" size={13} />
                    </span>
                    <span className="label">{node.db}</span>
                    {node.count > 0 && <span className="tree-count">{node.count}</span>}
                    <span
                      className="row-add"
                      title="新建表"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDesigner({ db: node.db });
                      }}
                    >
                      <Icon name="plus" size={11} />
                    </span>
                  </div>
                );
              }

              if (node.type === 'group') {
                return (
                  <div
                    key={node.key}
                    data-tn={i}
                    tabIndex={-1}
                    className={cls}
                    style={indent}
                    onClick={() => {
                      setFocusIdx(i);
                      activateNode(node, !node.expanded);
                    }}
                  >
                    <span className="caret">{node.expanded ? '\u25be' : '\u25b8'}</span>
                    <span className={`ico ico-${node.kind}`}>
                      <Icon name={node.icon as never} size={13} />
                    </span>
                    <span className="label">{node.label}</span>
                    <span className="tree-count">{node.count}</span>
                  </div>
                );
              }

              if (node.type === 'table') {
                return (
                  <div
                    key={node.key}
                    data-tn={i}
                    tabIndex={-1}
                    className={cls}
                    style={indent}
                    onClick={(e) => {
                      setFocusIdx(i);
                      // 同步右侧信息窗格（对齐 Navicat 的对象/信息窗格联动）。
                      // 这个不改树高度，可以立即执行。
                      if (node.tableLike) setInfoTarget({ db: node.db, table: node.table });
                      if (!node.tableLike) return;
                      // 双击的第二下（detail >= 2）不再切换展开状态
                      if (e.detail >= 2) return;
                      cancelPendingClick();
                      clickTimer.current = window.setTimeout(() => {
                        clickTimer.current = null;
                        void toggleTable(node.db, node.table);
                      }, 250);
                    }}
                    onDoubleClick={() => {
                      // 双击 = 打开，不展开/折叠（否则滚动条会被顶到底部）
                      cancelPendingClick();
                      if (node.tableLike) void openDataTab(node.db, node.table);
                      else void openObjectDdlTab(node.db, node.table, node.kind);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({
                        x: e.clientX,
                        y: e.clientY,
                        db: node.db,
                        table: node.table,
                        kind: node.kind,
                      });
                    }}
                    title={
                      node.comment
                        ? `${node.table} — ${node.comment}`
                        : '双击打开 / 右键更多操作'
                    }
                  >
                    <span className="caret">
                      {node.tableLike ? (node.expanded ? '\u25be' : '\u25b8') : ''}
                    </span>
                    <span className={`ico ico-${node.kind}`}>
                      <Icon name={node.icon as never} size={13} />
                    </span>
                    <span className="label">{node.table}</span>
                    {node.engine && (
                      <span className="engine" title="存储引擎">
                        {node.engine}
                      </span>
                    )}
                    {node.rows != null && <span className="rows">{node.rows}</span>}
                  </div>
                );
              }

              return (
                <div
                  key={node.key}
                  data-tn={i}
                  tabIndex={-1}
                  className={cls}
                  style={indent}
                  onClick={() => setFocusIdx(i)}
                  onDoubleClick={() => void copyText(node.column)}
                  title={`${node.column} ${node.typeName}（双击复制列名）`}
                >
                  <span className={`ico ${node.isPk ? 'ico-pk' : 'ico-column'}`}>
                    <Icon name={node.isPk ? 'key' : 'dot'} size={11} />
                  </span>
                  <span className="label">{node.column}</span>
                  <span className="type">{node.typeName}</span>
                </div>
              );
                })}
              </div>
            )}
            {treeNodes.length === 0 && <div className="hint">没有匹配的对象</div>}
          </div>
        </>
      )}
        </>
      ) : (
        <FavoritesPane />
      )}

      {connMenu && (
        <>
          <div
            className="menu-mask"
            onClick={() => setConnMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setConnMenu(null);
            }}
          />
          <div className="ctx-menu" style={clampMenu(connMenu.x, connMenu.y, 190, 240)}>
            {sessions[connMenu.conn.id] ? (
              <>
                <div
                  onClick={() => {
                    setActiveConn(connMenu.conn.id);
                    setConnMenu(null);
                  }}
                >
                  切换到此连接
                </div>
                <div
                  onClick={() => {
                    setActiveConn(connMenu.conn.id);
                    void loadDatabases();
                    setConnMenu(null);
                  }}
                >
                  刷新对象树
                </div>
                <div className="sep" />
                <div
                  onClick={() => {
                    void disconnect(connMenu.conn.id);
                    setConnMenu(null);
                  }}
                >
                  断开连接
                </div>
              </>
            ) : (
              <div
                onClick={() => {
                  void connect(connMenu.conn.id);
                  setConnMenu(null);
                }}
              >
                连接
              </div>
            )}
            <div className="sep" />
            <div
              onClick={() => {
                const c = connMenu.conn;
                setEditConn({
                  id: c.id,
                  name: c.name,
                  kind: c.kind,
                  host: c.host,
                  port: c.port,
                  username: c.username,
                  password: '',
                  database: c.database ?? '',
                  ssl: c.ssl,
                  ssl_mode: c.ssl_mode,
                  ssl_ca: c.ssl_ca ?? '',
                  ssl_cert: c.ssl_cert ?? '',
                  ssl_key: c.ssl_key ?? '',
                  charset: c.charset ?? '',
                  connect_timeout_secs: c.connect_timeout_secs ?? 10,
                  color: c.color,
                  group_name: c.group_name,
                  file: c.file ?? '',
                  legacy_syntax: c.legacy_syntax,
                  ssh: c.ssh
                    ? {
                        host: c.ssh.host,
                        port: c.ssh.port,
                        username: c.ssh.username,
                        auth_type: c.ssh.auth_type === 'key' ? 'key' : 'password',
                        password: '',
                        key_path: c.ssh.key_path ?? '',
                        passphrase: '',
                        has_secret: c.ssh.has_secret,
                      }
                    : null,
                  proxy: c.proxy
                    ? {
                        kind: c.proxy.kind,
                        host: c.proxy.host,
                        port: c.proxy.port,
                        username: c.proxy.username ?? '',
                        password: '',
                      }
                    : null,
                });
                setConnMenu(null);
              }}
            >
              编辑连接…
            </div>
            <div
              className="danger"
              onClick={() => {
                void remove(connMenu.conn.id);
                setConnMenu(null);
              }}
            >
              删除连接
            </div>
          </div>
        </>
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
            {menu.kind === 'database' ? (
              isRedis ? (
                <>
                  <div
                    onClick={() => {
                      openRedisTab(menu.db);
                      setMenu(null);
                    }}
                  >
                    打开 Redis 工作台
                  </div>
                  <div
                    onClick={() => {
                      void loadDatabases();
                      setMenu(null);
                    }}
                  >
                    刷新库列表
                  </div>
                  <div className="sep" />
                  <div
                    onClick={() => {
                      void addFavorite({
                        name: `db${menu.db}`,
                        kind: 'database',
                        connId: activeConnId ?? '',
                        db: menu.db,
                      });
                      setMenu(null);
                    }}
                  >
                    加入收藏夹
                  </div>
                  <div
                    onClick={() => {
                      void copyText(menu.db);
                      setMenu(null);
                    }}
                  >
                    复制库号
                  </div>
                </>
              ) : (
              <>
                <div
                  onClick={() => {
                    void openErTab(menu.db);
                    setMenu(null);
                  }}
                >
                  查看 ER 图
                </div>
                <div
                  onClick={() => {
                    setAnalyzeDb(menu.db);
                    setMenu(null);
                  }}
                >
                  模式分析…
                </div>
                <div
                  onClick={() => {
                    setDictOpen(true);
                    setMenu(null);
                  }}
                >
                  数据字典…
                </div>
                <div
                  onClick={() => {
                    setDebugDb(menu.db);
                    setMenu(null);
                  }}
                >
                  调试器…
                </div>
                <div className="sep" />
                <div
                  onClick={() => {
                    void addFavorite({
                      name: menu.db,
                      kind: 'database',
                      connId: activeConnId ?? '',
                      db: menu.db,
                    });
                    setMenu(null);
                  }}
                >
                  加入收藏夹
                </div>
                <div
                  onClick={() => {
                    void copyText(menu.db);
                    setMenu(null);
                  }}
                >
                  复制库名
                </div>
              </>
              )
            ) : menu.kind !== 'table' && menu.kind !== 'view' ? (
              <>
                <div
                  onClick={() => {
                    void openObjectDdlTab(menu.db, menu.table, menu.kind);
                    setMenu(null);
                  }}
                >
                  查看定义
                </div>
                <div
                  onClick={() => {
                    void copyText(menu.table);
                    setMenu(null);
                  }}
                >
                  复制名称
                </div>
                <div className="sep" />
                <div
                  className="danger"
                  onClick={() => {
                    void dropObject(menu.db, menu.table, menu.kind);
                    setMenu(null);
                  }}
                >
                  删除
                </div>
              </>
            ) : (
              <>
            <div
              onClick={() => {
                void openDataTab(menu.db, menu.table);
                setMenu(null);
              }}
            >
              打开数据
            </div>
            <div
              onClick={() => {
                setDesigner({ db: menu.db, table: menu.table });
                setMenu(null);
              }}
            >
              设计表
            </div>
            <div
              onClick={() => {
                void openDdlTab(menu.db, menu.table);
                setMenu(null);
              }}
            >
              查看 DDL
            </div>
            <div
              onClick={() => {
                openQueryTab(
                  `SELECT * FROM ${menu.db}.${menu.table} LIMIT 100;`,
                  `查询 · ${menu.table}`,
                );
                setMenu(null);
              }}
            >
              生成 SELECT
            </div>
            <div
              onClick={() => {
                void addFavorite({
                  name: menu.table,
                  kind: menu.kind,
                  connId: activeConnId ?? '',
                  db: menu.db,
                  table: menu.table,
                });
                setMenu(null);
              }}
            >
              加入收藏夹
            </div>
            <div
              onClick={() => {
                void copyText(menu.table);
                setMenu(null);
              }}
            >
              复制表名
            </div>
            <div
              onClick={() => {
                setImportOpen(true, { db: menu.db, table: menu.table });
                setMenu(null);
              }}
            >
              导入数据…
            </div>
            <div
              onClick={() => {
                setTransferOpen(true, { db: menu.db, table: menu.table });
                setMenu(null);
              }}
            >
              数据传输到…
            </div>
            <div
              onClick={() => {
                setDatagenTarget({ db: menu.db, table: menu.table });
                setMenu(null);
              }}
            >
              数据生成器…
            </div>
            <div
              onClick={() => {
                setProfileTarget({ db: menu.db, table: menu.table });
                setMenu(null);
              }}
            >
              数据分析…
            </div>
            <div className="sep" />
            <div
              onClick={() => {
                void truncateTable(menu.db, menu.table);
                setMenu(null);
              }}
            >
              截断表
            </div>
            <div
              className="danger"
              onClick={() => {
                void dropTable(menu.db, menu.table);
                setMenu(null);
              }}
            >
              删除表
            </div>
              </>
            )}
          </div>
        </>
      )}

      {(newConnectionOpen || editConn || connDraft) && (
        <ConnectionDialog
          initial={editConn ?? connDraft}
          onClose={() => {
            setNewConnectionOpen(false);
            setEditConn(null);
            setConnDraft(null);
          }}
        />
      )}
      {designer && (
        <TableDesigner
          db={designer.db}
          table={designer.table}
          onClose={() => {
            setDesigner(null);
            void loadDatabases();
          }}
        />
      )}
      {historyOpen && <HistoryPanel onClose={() => setHistoryOpen(false)} />}
      {activeKind && <span style={{ display: 'none' }}>{activeKind}</span>}
    </aside>
  );
}
