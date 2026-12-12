import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { toast } from './lib/ui';
import { getVersion } from '@tauri-apps/api/app';
import { Sidebar } from './components/Sidebar';
import { InfoPane } from './components/InfoPane';
import { WelcomeScreen } from './components/WelcomeScreen';
import { StatusIndicator } from './components/StatusIndicator';
import { FindInDbDialog } from './components/FindInDbDialog';
import { SnippetDialog } from './components/SnippetDialog';
import { RunFileDialog } from './components/RunFileDialog';
import { DataGenDialog } from './components/DataGenDialog';
import { ProfileDialog } from './components/ProfileDialog';
import { SchemaAnalysisDialog } from './components/SchemaAnalysisDialog';
import { RoleDialog } from './components/RoleDialog';
// 这三个对话框体积大（ModelDialog 72KB / DashboardDialog 88KB / DebuggerDialog）
// 且只在用户主动打开时用，改成懒加载，首屏 bundle 小一截。
const ModelDialog = lazy(() =>
  import('./components/ModelDialog').then((m) => ({ default: m.ModelDialog })),
);
const DashboardDialog = lazy(() =>
  import('./components/DashboardDialog').then((m) => ({ default: m.DashboardDialog })),
);
const DebuggerDialog = lazy(() =>
  import('./components/DebuggerDialog').then((m) => ({ default: m.DebuggerDialog })),
);
import { MenuBar } from './components/MenuBar';
import { GlobalToolbar } from './components/GlobalToolbar';
import { Breadcrumb } from './components/Breadcrumb';
import { TabBar } from './components/TabBar';
// QueryView 带 CodeMirror（@codemirror/view 314KB + state 82KB + autocomplete 52KB
// + commands 45KB + language 44KB ≈ 580KB），只在打开查询标签时才需要。
// 懒加载后欢迎页 / 数据视图的首屏 bundle 小一半。
const QueryView = lazy(() =>
  import('./components/QueryView').then((m) => ({ default: m.QueryView })),
);
import { DataView } from './components/DataView';
import { DdlView } from './components/DdlView';
import { ErView } from './components/ErView';
import { PlanView } from './components/PlanView';
const RedisBrowser = lazy(() =>
  import('./components/RedisBrowser').then((m) => ({ default: m.RedisBrowser })),
);
import { Splitter } from './components/Splitter';
import { DialogHost } from './components/DialogHost';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Icon } from './components/Icon';
import { TransferDialog } from './components/TransferDialog';
import { SchemaSyncDialog } from './components/SchemaSyncDialog';
import { BackupDialog } from './components/BackupDialog';
import { ScheduleDialog } from './components/ScheduleDialog';
import { ImportDialog } from './components/ImportDialog';
import { ServerMonitorDialog } from './components/ServerMonitorDialog';
import { CommandMonitorDialog } from './components/CommandMonitorDialog';
import { PubSubDialog } from './components/PubSubDialog';
import { MongoTransferDialog } from './components/MongoTransferDialog';
import { LogViewerDialog } from './components/LogViewerDialog';
import { DictionaryDialog } from './components/DictionaryDialog';
import { UserDialog } from './components/UserDialog';
import { DataSyncDialog } from './components/DataSyncDialog';
import { QueryBuilderDialog } from './components/QueryBuilderDialog';
import { MongoQueryBuilderDialog } from './components/MongoQueryBuilderDialog';
import { PluginDialog } from './components/PluginDialog';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { OptionsDialog } from './components/OptionsDialog';
import { AiDialog } from './components/AiDialog';
import { useApp, dirtyQueryTabs } from './store/app';
import { confirmDialog } from './lib/ui';
import { applySettings } from './lib/settings';
import { parseConnectionUri } from './lib/uri';
import { loadOpenTabs, saveOpenTabs } from './lib/sessionRestore';
import { startupUri } from './lib/api';
import { save } from '@tauri-apps/plugin-dialog';
import { saveTextFile } from './lib/api';
import './App.css';
import './styles/tokens.css';
import './styles/ui.css';
// 新样式系统必须在 App.css 之后导入，确保增强样式不被覆盖
import './styles/index.css';

/** Ctrl+S：把 SQL 存成文件（默认文件名取标签标题） */
async function saveQueryAsFile(title: string, sql: string): Promise<boolean> {
  try {
    const safe = title.replace(/[^\w一-龥.-]/g, '_') || 'query';
    const path = await save({
      title: '保存 SQL 文件',
      defaultPath: `${safe}.sql`,
      filters: [{ name: 'SQL', extensions: ['sql'] }],
    });
    if (!path) return false;
    await saveTextFile(path, sql);
    toast(`已保存到 ${path}`, 'success');
    return true;
  } catch (e) {
    toast(String(e), 'error');
    return false;
  }
}

export default function App() {
  const loadConnections = useApp((s) => s.loadConnections);
  const session = useApp((s) => s.session);
  const sessions = useApp((s) => s.sessions);
  const activeConnId = useApp((s) => s.activeConnId);
  const infoOpen = useApp((s) => s.infoOpen);
  const findOpen = useApp((s) => s.findOpen);
  const setFindOpen = useApp((s) => s.setFindOpen);
  const snippetOpen = useApp((s) => s.snippetOpen);
  const setSnippetOpen = useApp((s) => s.setSnippetOpen);
  const runFileOpen = useApp((s) => s.runFileOpen);
  const setRunFileOpen = useApp((s) => s.setRunFileOpen);
  const datagenTarget = useApp((s) => s.datagenTarget);
  const setDatagenTarget = useApp((s) => s.setDatagenTarget);
  const profileTarget = useApp((s) => s.profileTarget);
  const setProfileTarget = useApp((s) => s.setProfileTarget);
  const analyzeDb = useApp((s) => s.analyzeDb);
  const setAnalyzeDb = useApp((s) => s.setAnalyzeDb);
  const roleOpen = useApp((s) => s.roleOpen);
  const setRoleOpen = useApp((s) => s.setRoleOpen);
  const modelOpen = useApp((s) => s.modelOpen);
  const setModelOpen = useApp((s) => s.setModelOpen);
  const dashboardOpen = useApp((s) => s.dashboardOpen);
  const setDashboardOpen = useApp((s) => s.setDashboardOpen);
  const debugDb = useApp((s) => s.debugDb);
  const setDebugDb = useApp((s) => s.setDebugDb);
  const columnsByTable = useApp((s) => s.columnsByTable);
  const loadData = useApp((s) => s.loadData);
  const setTabSql = useApp((s) => s.setTabSql);
  const databases = useApp((s) => s.databases);
  const connections = useApp((s) => s.connections);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const openQueryTab = useApp((s) => s.openQueryTab);
  const closeTab = useApp((s) => s.closeTab);
  const setNewConnectionOpen = useApp((s) => s.setNewConnectionOpen);
  const loadDatabases = useApp((s) => s.loadDatabases);
  const error = useApp((s) => s.error);
  const clearError = useApp((s) => s.clearError);
  const [sideW, setSideW] = useState(272);
  const [infoW, setInfoW] = useState(300);
  const [version, setVersion] = useState('');
  const theme = useApp((s) => s.theme);
  const setResolvedTheme = useApp((s) => s.setResolvedTheme);
  const gridSelCount = useApp((s) => s.gridSelCount);
  const shortcutsOpen = useApp((s) => s.shortcutsOpen);
  const setShortcutsOpen = useApp((s) => s.setShortcutsOpen);
  const transferOpen = useApp((s) => s.transferOpen);
  const transferSource = useApp((s) => s.transferSource);
  const setTransferOpen = useApp((s) => s.setTransferOpen);
  const schemaSyncOpen = useApp((s) => s.schemaSyncOpen);
  const setSchemaSyncOpen = useApp((s) => s.setSchemaSyncOpen);
  const settings = useApp((s) => s.settings);
  const optionsOpen = useApp((s) => s.optionsOpen);
  const setOptionsOpen = useApp((s) => s.setOptionsOpen);
  const aiOpen = useApp((s) => s.aiOpen);
  const setAiOpen = useApp((s) => s.setAiOpen);
  const toggleFocusMode = useApp((s) => s.toggleFocusMode);
  const focusMode = settings.focusMode;

  // 设置写到 <html>：CSS 变量 + data 属性，样式层不需要知道 React
  useEffect(() => {
    applySettings(settings);
  }, [settings]);

  // 自动恢复：启动时把上次保存的查询标签重新打开
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    if (!settings.restoreTabs) return;
    for (const t of loadOpenTabs()) openQueryTab(t.sql, t.title);
  }, [settings.restoreTabs, openQueryTab]);

  // 自动保存：按选项里的间隔把打开的查询标签写到 localStorage
  useEffect(() => {
    if (!settings.autoSaveSeconds) return;
    const id = window.setInterval(
      () => saveOpenTabs(useApp.getState().tabs),
      settings.autoSaveSeconds * 1000,
    );
    return () => window.clearInterval(id);
  }, [settings.autoSaveSeconds]);

  // 主题：解析 system 并写入 <html data-theme>
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const resolved = theme === 'system' ? (mq.matches ? 'light' : 'dark') : theme;
      document.documentElement.dataset.theme = resolved;
      // 同步给 store，CodeMirror 等需要布尔值的地方才能跟着切
      setResolvedTheme(resolved);
    };
    apply();
    if (theme === 'system') {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [theme, setResolvedTheme]);

  // 关闭窗口前确认：有未保存的 SQL 时不能直接退出
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    /** 已经确认要关了：再进守卫就直接放行，避免 close() 兜底时反复弹确认框 */
    let closing = false;
    void (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        const off = await win.onCloseRequested(async (event) => {
          if (closing) return; // 兜底 close() 触发的第二次请求，直接放行
          const st = useApp.getState();
          // 选项里关掉「关闭前确认」就直放行
          if (!st.settings.confirmCloseTab) return;
          const dirty = dirtyQueryTabs(st.tabs);
          if (!dirty.length) return; // 没有未保存内容，正常关闭
          event.preventDefault();
          const names = dirty.map((t) => t.title).slice(0, 5).join('、');
          const more = dirty.length > 5 ? ` 等 ${dirty.length} 个` : '';
          const ok = await confirmDialog({
            title: '有未保存的查询',
            message: `${names}${more} 还没保存到文件，确定退出吗？
（查询历史里仍可找回执行过的 SQL）`,
            danger: true,
            okText: '退出',
            cancelText: '留下',
          });
          if (ok) {
            // 已确认，绕过守卫直接销毁窗口。
            // destroy 需要 core:window:allow-destroy 权限；拿不到时
            // 以前是静默失败（窗口关不掉、用户以为卡死）。
            closing = true;
            try {
              await win.destroy();
            } catch (e) {
              // 兜底：destroy 不可用时退回 close()（closing=true 已放行）
              try {
                await win.close();
              } catch (e2) {
                closing = false;
                toast(`关闭窗口失败：${String(e)} / ${String(e2)}`, 'error');
              }
            }
          }
        });
        if (disposed) off();
        else unlisten = off;
      } catch {
        /* 非 Tauri 环境（如浏览器里跑测试）忽略 */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    void loadConnections();
    // 页面重载（dev HMR / 手动刷新）后 store 会清空，但后端进程还握着会话：
    // 这里把它们认领回来，否则界面显示未连接、点连接又报「该会话已存在」。
    void useApp.getState().adoptSessions();
    void getVersion()
      .then(setVersion)
      .catch(() => {});
  }, [loadConnections]);

  // 启动参数里的 dbstudio:// 连接 URI（命令行启动 / 第二个实例转发）
  useEffect(() => {
    const open = (uri: string | null) => {
      if (!uri) return;
      const draft = parseConnectionUri(uri);
      if (draft) useApp.getState().setConnDraft(draft);
      else toast('无法识别的连接 URI', 'error');
    };
    void startupUri().then(open).catch(() => {});

    let un: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const off = await listen<string>('deep-link', (e) => open(e.payload));
        if (disposed) off();
        else un = off;
      } catch {
        /* 非 Tauri 环境（如浏览器里跑测试）忽略 */
      }
    })();
    return () => {
      disposed = true;
      un?.();
    };
  }, []);

  // 标签拖出成新窗口：新窗口通过 ?sql=&title= 接收内容
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const sql = p.get('sql');
    if (sql == null) return;
    openQueryTab(sql, p.get('title') ?? undefined);
    // 清掉参数，避免刷新时重复开标签
    window.history.replaceState(null, '', window.location.pathname);
  }, [openQueryTab]);

  // 全局快捷键（对齐 Navicat / 浏览器习惯）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const st = useApp.getState();

      // 正在输入时不劫持 Ctrl+A / Delete 等
      // e.target 可能是 window / document（不是 Element），
      // 直接调 el.closest 会抛 TypeError 让整个快捷键处理器失效
      const el = e.target instanceof HTMLElement ? e.target : null;
      const typing =
        !!el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.isContentEditable ||
          el.closest('.cm-editor') !== null);

      if (mod && key === 't') {
        e.preventDefault();
        if (e.shiftKey) {
          // Ctrl+Shift+T：重开最近关闭的标签
          const last = st.closedTabs[st.closedTabs.length - 1];
          if (last) {
            st.reopenTab(last);
          } else {
            openQueryTab('');
          }
        } else {
          openQueryTab('');
        }
      } else if (mod && key === 'n') {
        // 在输入框里按 Ctrl+N 不该弹新建连接
        if (typing) return;
        e.preventDefault();
        setNewConnectionOpen(true);
      } else if (mod && e.shiftKey && key === 'w') {
        // Ctrl+Shift+W：关闭全部标签
        e.preventDefault();
        st.closeAllTabs();
      } else if (mod && key === 'w') {
        e.preventDefault();
        if (st.activeTabId) closeTab(st.activeTabId);
      } else if (mod && e.shiftKey && key === 's') {
        // Ctrl+Shift+S：代码段
        e.preventDefault();
        st.setSnippetOpen(true);
      } else if (mod && key === 's') {
        // Ctrl+S：把当前查询标签的 SQL 另存为 .sql 文件
        e.preventDefault();
        const t = st.activeTabId ? st.tabs.find((x) => x.id === st.activeTabId) : null;
        if (t?.kind === 'query') {
          void saveQueryAsFile(t.title, t.sql).then((ok) => {
            if (ok) st.markTabSaved(t.id);
          });
        } else if (t?.kind === 'data' && t.data) {
          toast('数据标签请用工具栏「导出」保存结果', 'info');
        }
      } else if (mod && e.key === 'Tab') {
        // Ctrl+Tab / Ctrl+Shift+Tab 切换标签
        e.preventDefault();
        const list = st.tabs;
        if (list.length < 2) return;
        const i = list.findIndex((t) => t.id === st.activeTabId);
        const next = e.shiftKey
          ? (i - 1 + list.length) % list.length
          : (i + 1) % list.length;
        st.setActiveTab(list[next].id);
      } else if (mod && /^[1-9]$/.test(e.key)) {
        // Ctrl+1..9 跳到第 N 个标签
        const idx = Number(e.key) - 1;
        const t = st.tabs[idx];
        if (t) {
          e.preventDefault();
          st.setActiveTab(t.id);
        }
      } else if (e.key === 'F1') {
        e.preventDefault();
        st.setShortcutsOpen(true);
      } else if (e.key === 'F8') {
        // 信息窗格开关
        e.preventDefault();
        st.setInfoOpen(!st.infoOpen);
      } else if (e.key === 'F11') {
        // 专注模式：隐藏侧栏 / 信息窗格 / 标签栏 / 状态栏
        e.preventDefault();
        st.toggleFocusMode();
      } else if (mod && e.key === ',') {
        // 工具 → 选项
        e.preventDefault();
        st.setOptionsOpen(true);
      } else if (mod && key === 'i') {
        // AI 助手：带上当前标签的 SQL / 报错
        e.preventDefault();
        const t = st.activeTabId ? st.tabs.find((x) => x.id === st.activeTabId) : null;
        st.setAiOpen(true, {
          kind: st.session?.kind,
          database: t?.db,
          sql: t?.sql,
          error: t?.error ?? undefined,
        });
      } else if (mod && e.shiftKey && key === 'f') {
        // 查询标签里格式化 SQL；其他标签打开「库内查找」
        const t = st.activeTabId ? st.tabs.find((x) => x.id === st.activeTabId) : null;
        e.preventDefault();
        if (t?.kind === 'query') {
          window.dispatchEvent(new Event('dbstudio:format'));
        } else {
          st.setFindOpen(true);
        }
      } else if (mod && key === 'q') {
        // Ctrl+Q：新建查询（Navicat 习惯）
        e.preventDefault();
        openQueryTab('');
      } else if (mod && key === 'r') {
        // Ctrl+R：刷新当前数据 / 重跑查询
        e.preventDefault();
        if (st.activeTabId) {
          const t = st.tabs.find((x) => x.id === st.activeTabId);
          if (t?.kind === 'data') void st.loadData(t.id);
          else if (t?.kind === 'query') void st.runTab(t.id);
          else void loadDatabases();
        } else {
          void loadDatabases();
        }
      } else if (e.key === 'F5') {
        e.preventDefault();
        if (st.activeTabId) {
          const t = st.tabs.find((x) => x.id === st.activeTabId);
          if (t?.kind === 'data') void st.loadData(t.id);
          else if (t?.kind === 'query') void st.runTab(t.id);
          else void loadDatabases();
        } else {
          void loadDatabases();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTabId, closeTab, openQueryTab, setNewConnectionOpen, loadDatabases]);

  const tab = tabs.find((t) => t.id === activeTabId) ?? null;
  const conn = connections.find((c) => c.id === activeConnId);
  const connectedCount = Object.keys(sessions).length;

  return (
    <div className={`app ${focusMode ? 'focus-mode' : ''}`}>
      {!focusMode && (
        <header className="titlebar">
          <div className="brand">
            <span className="logo">◈</span> DB Studio
            {version && <span className="ver">{version}</span>}
          </div>
          {/* 菜单栏并入标题栏，省掉一整行高度 */}
          <MenuBar />
          <div className="titlebar-center">
            <Breadcrumb />
          </div>
          <div className="titlebar-right">
            <StatusIndicator
              connected={!!session}
              kind={session?.kind}
              count={connectedCount - 1}
            />
          </div>
        </header>
      )}

      {!focusMode && <GlobalToolbar />}

      <div className="body">
        {!focusMode && (
          <>
            <ErrorBoundary label="对象树">
              <Sidebar width={sideW} />
            </ErrorBoundary>
            <Splitter vertical value={sideW} min={220} max={560} onChange={setSideW} />
          </>
        )}

        <main className="main">
          {!focusMode && <TabBar />}

          {!tab && (
            <WelcomeScreen
              onCreateConnection={() => setNewConnectionOpen(true)}
              onNewQuery={() => openQueryTab('SELECT 1;')}
            />
          )}

          <ErrorBoundary label="标签页" key={tab?.id ?? 'none'}>
            <Suspense fallback={<div className="grid-empty">加载中…</div>}>
              {tab?.kind === 'query' && <QueryView tab={tab} />}
              {tab?.kind === 'data' && <DataView key={tab.id} tab={tab} />}
              {tab?.kind === 'ddl' && <DdlView tab={tab} />}
              {tab?.kind === 'er' && <ErView tab={tab} />}
              {tab?.kind === 'plan' && <PlanView tab={tab} />}
              {tab?.kind === 'redis' && <RedisBrowser key={tab.id} tab={tab} />}
            </Suspense>
          </ErrorBoundary>
        </main>

        {!focusMode && infoOpen && (
          <>
            <Splitter vertical value={infoW} min={240} max={560} onChange={setInfoW} flip />
            <ErrorBoundary label="信息窗格">
              <InfoPane width={infoW} />
            </ErrorBoundary>
          </>
        )}
      </div>

      {findOpen && (
        <ErrorBoundary label="库内查找">
          <FindInDbDialog
            db={tab?.db ?? databases[0] ?? ''}
            onClose={() => setFindOpen(false)}
          />
        </ErrorBoundary>
      )}
      {snippetOpen && (
        <ErrorBoundary label="代码段">
          <SnippetDialog
            onClose={() => setSnippetOpen(false)}
            onInsert={(sql) => {
              if (tab?.kind === 'query') setTabSql(tab.id, tab.sql ? `${tab.sql}
${sql}` : sql);
              else openQueryTab(sql);
            }}
          />
        </ErrorBoundary>
      )}
      {runFileOpen && (
        <ErrorBoundary label="运行 SQL 文件">
          <RunFileDialog onClose={() => setRunFileOpen(false)} />
        </ErrorBoundary>
      )}
      {datagenTarget && session && (
        <ErrorBoundary label="数据生成器">
          <DataGenDialog
            sessionId={session.session_id}
            db={datagenTarget.db}
            table={datagenTarget.table}
            columns={columnsByTable[`${datagenTarget.db}.${datagenTarget.table}`] ?? []}
            onClose={() => setDatagenTarget(null)}
            onDone={() => {
              const t = tabs.find(
                (x) =>
                  x.kind === 'data' &&
                  x.db === datagenTarget.db &&
                  x.table === datagenTarget.table,
              );
              if (t) void loadData(t.id);
            }}
          />
        </ErrorBoundary>
      )}
      {profileTarget && session && (
        <ErrorBoundary label="数据分析">
          <ProfileDialog
            sessionId={session.session_id}
            db={profileTarget.db}
            table={profileTarget.table}
            onClose={() => setProfileTarget(null)}
          />
        </ErrorBoundary>
      )}
      {analyzeDb && session && (
        <ErrorBoundary label="模式分析">
          <SchemaAnalysisDialog
            sessionId={session.session_id}
            db={analyzeDb}
            onClose={() => setAnalyzeDb(null)}
          />
        </ErrorBoundary>
      )}
      {roleOpen && session && (
        <ErrorBoundary label="角色管理">
          <RoleDialog sessionId={session.session_id} onClose={() => setRoleOpen(false)} />
        </ErrorBoundary>
      )}
      {modelOpen && (
        <ErrorBoundary label="数据模型器">
          <Suspense fallback={null}>
            <ModelDialog onClose={() => setModelOpen(false)} />
          </Suspense>
        </ErrorBoundary>
      )}
      {dashboardOpen && (
        <ErrorBoundary label="BI 工作区">
          <Suspense fallback={null}>
            <DashboardDialog onClose={() => setDashboardOpen(false)} />
          </Suspense>
        </ErrorBoundary>
      )}
      {debugDb && session && (
        <ErrorBoundary label="调试器">
          <Suspense fallback={null}>
            <DebuggerDialog db={debugDb} onClose={() => setDebugDb(null)} />
          </Suspense>
        </ErrorBoundary>
      )}

      <DialogHost />

      <ErrorBoundary label="结构同步">
        {schemaSyncOpen && <SchemaSyncDialog onClose={() => setSchemaSyncOpen(false)} />}
      </ErrorBoundary>
      <ErrorBoundary label="备份">
        <BackupDialog />
      </ErrorBoundary>
      <ErrorBoundary label="计划任务">
        <ScheduleDialog />
      </ErrorBoundary>
      <ErrorBoundary label="导入">
        <ImportDialog />
      </ErrorBoundary>
      <ErrorBoundary label="服务器监控">
        <ServerMonitorDialog />
      </ErrorBoundary>
      <ErrorBoundary label="命令监控">
        <CommandMonitorDialog />
      </ErrorBoundary>
      <ErrorBoundary label="Pub/Sub">
        <PubSubDialog />
      </ErrorBoundary>
      <ErrorBoundary label="MongoDB 导入导出">
        <MongoTransferDialog />
      </ErrorBoundary>
      <ErrorBoundary label="追踪日志">
        <LogViewerDialog />
      </ErrorBoundary>
      <ErrorBoundary label="数据字典">
        <DictionaryDialog />
      </ErrorBoundary>
      <ErrorBoundary label="用户管理">
        <UserDialog />
      </ErrorBoundary>
      <ErrorBoundary label="数据同步">
        <DataSyncDialog />
      </ErrorBoundary>
      <ErrorBoundary label="查询生成器">
        <QueryBuilderDialog />
      </ErrorBoundary>
      <ErrorBoundary label="MongoDB 查询构建器">
        <MongoQueryBuilderDialog />
      </ErrorBoundary>
      <ErrorBoundary label="插件">
        <PluginDialog />
      </ErrorBoundary>
      <ErrorBoundary label="快捷键">
        {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      </ErrorBoundary>
      <ErrorBoundary label="选项">
        {optionsOpen && <OptionsDialog onClose={() => setOptionsOpen(false)} />}
      </ErrorBoundary>
      <ErrorBoundary label="AI 助手">
        {aiOpen && <AiDialog onClose={() => setAiOpen(false)} />}
      </ErrorBoundary>

      <ErrorBoundary label="数据传输">
        {transferOpen && (
          <TransferDialog
            initialSource={transferSource ?? undefined}
            onClose={() => setTransferOpen(false)}
          />
        )}
      </ErrorBoundary>

      {error && (
        <div className="error-toast" onClick={clearError}>
          {error}
        </div>
      )}

      {!focusMode && (
        <footer className="statusbar">
          <span className="seg">
            {conn ? (
              <>
                <span className={`dot ${session ? 'on' : ''}`} />
                <Icon name="database" size={11} />
                {conn.name}
                {connectedCount > 1 && (
                  <span className="seg-more" title={`共 ${connectedCount} 个连接`}>
                    +{connectedCount - 1}
                  </span>
                )}
              </>
            ) : (
              <>
                <Icon name="database" size={11} />
                未连接
              </>
            )}
          </span>
          {session && (
            <>
              <span className="sep" />
              <span className="seg muted">
                <Icon name="server" size={11} />
                {session.version}
              </span>
            </>
          )}
          {tab?.db && (
            <>
              <span className="sep" />
              <span className="seg muted">
                <Icon name="folder" size={11} />
                {tab.db}
                {tab.table ? ` / ${tab.table}` : ''}
              </span>
            </>
          )}
          {settings.environment !== 'none' && (
            <>
              <span className="sep" />
              <span
                className={`seg env-badge env-${settings.environment}`}
                title="当前环境（工具 → 选项 → 环境）"
              >
                <Icon name="database" size={11} />
                {settings.environment === 'production'
                  ? '生产'
                  : settings.environment === 'staging'
                    ? '预发布'
                    : '开发'}
              </span>
            </>
          )}
          <div className="spacer" />
          {settings.showElapsed && tab?.elapsedMs != null && (
            <>
              <span className="seg muted" title="上次操作耗时">
                <Icon name="clock" size={11} />
                {tab.elapsedMs} ms
              </span>
              <span className="sep" />
            </>
          )}
          {gridSelCount > 0 && (
            <>
              <span className="seg muted">
                <Icon name="grid" size={11} />
                选中 {gridSelCount} 行
              </span>
              <span className="sep" />
            </>
          )}
          <span className="seg">
            {tab?.running ? (
              <Icon name="refresh" size={11} />
            ) : (
              <Icon name="check" size={11} />
            )}
            {tab?.status || (session ? '就绪' : '')}
          </span>
          <span className="sep" />
          <span className="seg muted" title="客户端编码（连接字符集）">
            <Icon name="file" size={11} />
            {conn?.charset || 'UTF-8'}
          </span>
          <span className="sep" />
          <span className="seg muted">
            <Icon name="grid" size={11} />
            {tabs.length} 个标签
          </span>
        </footer>
      )}

      {focusMode && (
        <button
          className="focus-exit"
          onClick={() => toggleFocusMode()}
          title="退出专注模式 (F11)"
        >
          <Icon name="focus" size={14} />
          退出专注模式
        </button>
      )}
    </div>
  );
}
