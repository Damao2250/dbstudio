import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { useApp } from '../store/app';
import { useUi } from '../lib/ui';
import { copyText, pasteText } from '../lib/clipboard';
import { buildConnectionUri, parseConnectionUri } from '../lib/uri';
import { Icon } from './Icon';
import {
  exportConnectionsToFile,
  importConnectionsFromFile,
  summarizeImport,
} from '../lib/connProfile';

interface Item {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  icon?: string;
  onClick?: () => void;
}

/** 按菜单文案推断图标，避免给 50 多个菜单项逐个手写 */
function menuIcon(label: string): string | null {
  if (label.includes('连接')) return 'database';
  if (label.includes('查询') || label.includes('SQL')) return 'terminal';
  if (label.includes('表')) return 'table';
  if (label.includes('主题')) return 'eye';
  if (label.includes('备份')) return 'save';
  if (label.includes('还原')) return 'upload';
  if (label.includes('导入')) return 'import';
  if (label.includes('导出')) return 'download';
  if (label.includes('同步')) return 'link';
  if (label.includes('用户') || label.includes('角色')) return 'users';
  if (label.includes('监控')) return 'server';
  if (label.includes('AI')) return 'sparkles';
  if (label.includes('选项') || label.includes('设置')) return 'settings';
  if (label.includes('退出') || label.includes('关闭')) return 'close';
  if (label.includes('窗口')) return 'grid';
  if (label.includes('历史')) return 'clock';
  if (label.includes('收藏')) return 'folder';
  if (label.includes('代码段')) return 'file';
  if (label.includes('格式化')) return 'align';
  if (label.includes('刷新')) return 'refresh';
  if (label.includes('信息窗格')) return 'eye';
  if (label.includes('专注')) return 'focus';
  return null;
}

interface Menu {
  title: string;
  /** Alt 快捷键字母 */
  mnemonic?: string;
  items: (Item | 'sep')[];
}

export function MenuBar() {
  const [open, setOpen] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  const session = useApp((s) => s.session);
  const activeTabId = useApp((s) => s.activeTabId);
  const tabs = useApp((s) => s.tabs);
  const openQueryTab = useApp((s) => s.openQueryTab);
  const closeTab = useApp((s) => s.closeTab);
  const loadDatabases = useApp((s) => s.loadDatabases);
  const setNewConnectionOpen = useApp((s) => s.setNewConnectionOpen);
  const loadConnections = useApp((s) => s.loadConnections);
  const setHistoryOpen = useApp((s) => s.setHistoryOpen);
  const openErTab = useApp((s) => s.openErTab);
  const patchTab = useApp((s) => s.patchTab);
  const setAboutOpen = useUi((s) => s.setAboutOpen);
  const setTransferOpen = useApp((s) => s.setTransferOpen);
  const setSchemaSyncOpen = useApp((s) => s.setSchemaSyncOpen);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const setBackupOpen = useApp((s) => s.setBackupOpen);
  const setScheduleOpen = useApp((s) => s.setScheduleOpen);
  const setImportOpen = useApp((s) => s.setImportOpen);
  const setMonitorOpen = useApp((s) => s.setMonitorOpen);
  const setCommandMonitorOpen = useApp((s) => s.setCommandMonitorOpen);
  const setPubsubOpen = useApp((s) => s.setPubsubOpen);
  const setMongoTransferOpen = useApp((s) => s.setMongoTransferOpen);
  const setDictOpen = useApp((s) => s.setDictOpen);
  const setUsersOpen = useApp((s) => s.setUsersOpen);
  const setDataSyncOpen = useApp((s) => s.setDataSyncOpen);
  const setQbOpen = useApp((s) => s.setQbOpen);
  const setMongoQbOpen = useApp((s) => s.setMongoQbOpen);
  const setPluginOpen = useApp((s) => s.setPluginOpen);
  const setShortcutsOpen = useApp((s) => s.setShortcutsOpen);
  const infoOpen = useApp((s) => s.infoOpen);
  const setInfoOpen = useApp((s) => s.setInfoOpen);
  const setFindOpen = useApp((s) => s.setFindOpen);
  const setSnippetOpen = useApp((s) => s.setSnippetOpen);
  const setRunFileOpen = useApp((s) => s.setRunFileOpen);
  const setDatagenTarget = useApp((s) => s.setDatagenTarget);
  const setProfileTarget = useApp((s) => s.setProfileTarget);
  const setAnalyzeDb = useApp((s) => s.setAnalyzeDb);
  const setRoleOpen = useApp((s) => s.setRoleOpen);
  const setModelOpen = useApp((s) => s.setModelOpen);
  const setDashboardOpen = useApp((s) => s.setDashboardOpen);
  const setDebugDb = useApp((s) => s.setDebugDb);
  const setOptionsOpen = useApp((s) => s.setOptionsOpen);
  const setLogOpen = useApp((s) => s.setLogOpen);
  const setAiOpen = useApp((s) => s.setAiOpen);
  const focusMode = useApp((s) => s.settings.focusMode);
  const toggleFocusMode = useApp((s) => s.toggleFocusMode);
  const connections = useApp((s) => s.connections);
  const activeConnId = useApp((s) => s.activeConnId);
  const setConnDraft = useApp((s) => s.setConnDraft);
  const pushToast = useUi((s) => s.pushToast);

  const activeConn = connections.find((c) => c.id === activeConnId) ?? null;

  const activeTab = tabs.find((t) => t.id === activeTabId);

  useEffect(() => {
    if (open === null) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const menus: Menu[] = [
    {
      title: '文件',
      mnemonic: 'f',
      items: [
        {
          label: '新建连接…',
          shortcut: 'Ctrl+N',
          onClick: () => setNewConnectionOpen(true),
        },
        {
          label: '新建查询',
          shortcut: 'Ctrl+T',
          onClick: () => openQueryTab(''),
        },
        'sep',
        {
          label: '复制连接 URI',
          disabled: !activeConn,
          onClick: () => {
            if (!activeConn) return;
            void copyText(buildConnectionUri(activeConn)).then((ok) =>
              pushToast(ok ? '连接 URI 已复制（不含密码）' : '复制失败', ok ? 'success' : 'error'),
            );
          },
        },
        {
          label: '从剪贴板导入连接 URI…',
          onClick: () => {
            void pasteText().then((text) => {
              const draft = parseConnectionUri(text);
              if (!draft) {
                pushToast('剪贴板里没有可识别的 dbstudio:// 连接 URI', 'error');
                return;
              }
              setConnDraft(draft);
            });
          },
        },
        'sep',
        {
          label: '导出连接配置…',
          onClick: () => {
            void exportConnectionsToFile()
              .then((p) => {
                if (!p) return;
                pushToast('连接配置已导出（不含密码）', 'success');
              })
              .catch((e) => pushToast(String(e), 'error'));
          },
        },
        {
          label: '导入连接配置…',
          onClick: () => {
            void importConnectionsFromFile()
              .then((s) => {
                if (!s) return;
                void loadConnections();
                pushToast(summarizeImport(s), s.needsPassword.length ? 'info' : 'success');
              })
              .catch((e) => pushToast(String(e), 'error'));
          },
        },
        'sep',
        {
          label: '新建窗口',
          onClick: () => {
            // 标签必须唯一：同一毫秒连点两次 Date.now() 会撞车，
            // 撞车时 Tauri 直接抛错，用户只看到"点了没反应"。
            const label = `win-${Date.now().toString(36)}-${Math.random()
              .toString(36)
              .slice(2, 6)}`;
            try {
              const w = new WebviewWindow(label, {
                url: '/',
                title: 'DB Studio',
                width: 1280,
                height: 820,
              });
              // 失败要看得见：以前只 console.error，用户以为按钮坏了
              void w.once('tauri://error', (e) =>
                pushToast(`新建窗口失败：${String(e)}`, 'error'),
              );
            } catch (e) {
              pushToast(`新建窗口失败：${String(e)}`, 'error');
            }
          },
        },
        'sep',
        {
          label: '关闭当前标签',
          shortcut: 'Ctrl+W',
          disabled: !activeTab,
          onClick: () => activeTabId && closeTab(activeTabId),
        },
        'sep',
        {
          label: '退出',
          onClick: () => {
            void getCurrentWindow().close().catch(() => {});
          },
        },
      ],
    },
    {
      title: '查看',
      mnemonic: 'v',
      items: [
        {
          label: '刷新对象树',
          shortcut: 'F5',
          disabled: !session,
          onClick: () => void loadDatabases(),
        },
        {
          label: '查询历史',
          shortcut: 'Ctrl+H',
          onClick: () => setHistoryOpen(true),
        },
        'sep',
        {
          label: `主题：深色${theme === 'dark' ? ' ✓' : ''}`,
          onClick: () => setTheme('dark'),
        },
        {
          label: `主题：浅色${theme === 'light' ? ' ✓' : ''}`,
          onClick: () => setTheme('light'),
        },
        {
          label: `主题：跟随系统${theme === 'system' ? ' ✓' : ''}`,
          onClick: () => setTheme('system'),
        },
        'sep',
        {
          label: `信息窗格${infoOpen ? ' ✓' : ''}`,
          shortcut: 'F8',
          onClick: () => setInfoOpen(!infoOpen),
        },
        {
          label: `专注模式${focusMode ? ' ✓' : ''}`,
          shortcut: 'F11',
          onClick: () => toggleFocusMode(),
        },
        'sep',
        {
          label: '清空当前结果',
          disabled: !activeTab,
          onClick: () =>
            activeTabId &&
            patchTab(activeTabId, { resultSets: [], activeSet: 0, error: null }),
        },
      ],
    },
    {
      title: '工具',
      mnemonic: 't',
      items: [
        {
          label: '在数据库中查找…',
          shortcut: 'Ctrl+Shift+F',
          onClick: () => setFindOpen(true),
        },
        {
          label: '代码段…',
          shortcut: 'Ctrl+Shift+S',
          onClick: () => setSnippetOpen(true),
        },
        {
          label: '运行 SQL 文件…',
          onClick: () => setRunFileOpen(true),
        },
        'sep',
        {
          label: '数据生成器…',
          disabled: !activeTab?.db || !activeTab?.table,
          onClick: () =>
            activeTab?.db &&
            activeTab?.table &&
            setDatagenTarget({ db: activeTab.db, table: activeTab.table }),
        },
        {
          label: '数据分析…',
          disabled: !activeTab?.db || !activeTab?.table,
          onClick: () =>
            activeTab?.db &&
            activeTab?.table &&
            setProfileTarget({ db: activeTab.db, table: activeTab.table }),
        },
        {
          label: '模式分析…',
          disabled: !activeTab?.db,
          onClick: () => activeTab?.db && setAnalyzeDb(activeTab.db),
        },
        'sep',
        {
          label: '角色管理…',
          onClick: () => setRoleOpen(true),
        },
        'sep',
        {
          label: '数据模型器…',
          onClick: () => setModelOpen(true),
        },
        {
          label: 'BI 工作区…',
          onClick: () => setDashboardOpen(true),
        },
        {
          label: '调试器…',
          disabled: !activeTab?.db,
          onClick: () => activeTab?.db && setDebugDb(activeTab.db),
        },
        'sep',
        {
          label: '导入向导…',
          disabled: !activeTab?.db || !activeTab?.table,
          onClick: () =>
            activeTab?.db &&
            activeTab?.table &&
            setImportOpen(true, { db: activeTab.db, table: activeTab.table }),
        },
        {
          label: '数据传输…',
          disabled: !session,
          onClick: () => setTransferOpen(true),
        },
        {
          label: '备份 / 还原…',
          onClick: () => setBackupOpen(true),
        },
        {
          label: '用户与权限…',
          disabled: !session,
          onClick: () => setUsersOpen(true),
        },
        {
          label: '数据字典…',
          disabled: !session,
          onClick: () => setDictOpen(true),
        },
        {
          label: '服务器监控…',
          disabled: !session,
          onClick: () => setMonitorOpen(true),
        },
        {
          label: '命令监控…',
          onClick: () => setCommandMonitorOpen(true),
        },
        {
          label: 'Pub/Sub 订阅…',
          disabled: !session || session.kind !== 'redis',
          onClick: () => setPubsubOpen(true),
        },
        {
          label: 'MongoDB 导出…',
          disabled: !session || session.kind !== 'mongodb',
          onClick: () => setMongoTransferOpen('export'),
        },
        {
          label: 'MongoDB 导入…',
          disabled: !session || session.kind !== 'mongodb',
          onClick: () => setMongoTransferOpen('import'),
        },
        {
          label: 'MongoDump 备份…',
          disabled: !session || session.kind !== 'mongodb',
          onClick: () => setMongoTransferOpen('dump'),
        },
        {
          label: 'MongoRestore 还原…',
          disabled: !session || session.kind !== 'mongodb',
          onClick: () => setMongoTransferOpen('restore'),
        },
        {
          label: '计划任务…',
          onClick: () => setScheduleOpen(true),
        },
        {
          label: '插件 · 自定义数据源…',
          onClick: () => setPluginOpen(true),
        },
        {
          label: '查询生成器…',
          disabled: !session,
          onClick: () => setQbOpen(true),
        },
        {
          label: 'MongoDB 查询构建器…',
          disabled: !session || session.kind !== 'mongodb',
          onClick: () => setMongoQbOpen(true),
        },
        {
          label: '数据同步…',
          disabled: !session,
          onClick: () => setDataSyncOpen(true),
        },
        {
          label: '结构同步…',
          disabled: !session,
          onClick: () => setSchemaSyncOpen(true),
        },
        'sep',
        {
          label: '打开当前库 ER 图',
          disabled: !session || !activeTab?.db,
          onClick: () => activeTab?.db && void openErTab(activeTab.db),
        },
        'sep',
        {
          label: 'AI 助手…',
          shortcut: 'Ctrl+I',
          onClick: () =>
            setAiOpen(true, {
              kind: session?.kind,
              database: activeTab?.db,
              sql: activeTab?.sql,
              error: activeTab?.error ?? undefined,
            }),
        },
        {
          label: '选项…',
          shortcut: 'Ctrl+,',
          onClick: () => setOptionsOpen(true),
        },
      ],
    },
    {
      title: '帮助',
      mnemonic: 'h',
      items: [
        {
          label: '键盘快捷键',
          shortcut: 'F1',
          onClick: () => setShortcutsOpen(true),
        },
        {
          label: '追踪日志…',
          onClick: () => setLogOpen(true),
        },
        'sep',
        {
          label: '关于 DB Studio',
          onClick: () => setAboutOpen(true),
        },
      ],
    },
  ];

  // Alt+字母 打开菜单（松开 Alt 时若菜单已开则聚焦第一项）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Esc 关闭菜单必须在 altKey 判断之前，
      // 否则「不带 Alt 的 Esc」永远走不到这里，菜单关不掉
      if (e.key === 'Escape' && open !== null) {
        e.preventDefault();
        setOpen(null);
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      const idx = menus.findIndex((m) => m.mnemonic === k);
      if (idx >= 0) {
        e.preventDefault();
        setOpen(idx);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, menus.length]); // eslint-disable-line react-hooks/exhaustive-deps


  return (
    <div className="menubar" ref={ref}>
      {menus.map((m, i) => (
        <div
          key={m.title}
          className={`menu-item ${open === i ? 'open' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            setOpen(open === i ? null : i);
          }}
          onMouseEnter={() => open !== null && setOpen(i)}
        >
          {m.title}
          {m.mnemonic && <span className="mnemonic">({m.mnemonic.toUpperCase()})</span>}
          {open === i && (
            <div className="menu-drop" style={{ left: 4 + i * 44 }}>
              {m.items.map((it, k) =>
                it === 'sep' ? (
                  <div key={k} className="menu-sep" />
                ) : (
                  <div
                    key={k}
                    className={`menu-row ${it.disabled ? 'disabled' : ''}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (it.disabled) return;
                      setOpen(null);
                      it.onClick?.();
                    }}
                  >
                    {(() => {
                      const icon = it.icon ?? menuIcon(it.label);
                      return icon ? (
                        <span className="menu-icon">
                          <Icon name={icon} size={13} />
                        </span>
                      ) : (
                        <span className="menu-icon" />
                      );
                    })()}
                    <span>{it.label}</span>
                    {it.shortcut && <span className="sc">{it.shortcut}</span>}
                  </div>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
