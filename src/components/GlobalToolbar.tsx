import { useApp } from '../store/app';
import { Icon } from './Icon';

/**
 * 全局工具栏（对齐 Navicat 17 主工具栏）。
 *
 * 和标签页内的 `.toolbar` 区分开：
 * - 全局工具栏负责「连接 / 查询 / 对象 / 工具 / 视图」这类跨页面动作
 * - 标签页工具栏只保留当前上下文动作
 */
export function GlobalToolbar() {
  const session = useApp((s) => s.session);
  const sessions = useApp((s) => s.sessions);
  const activeConnId = useApp((s) => s.activeConnId);
  const databases = useApp((s) => s.databases);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const infoOpen = useApp((s) => s.infoOpen);

  const connect = useApp((s) => s.connect);
  const disconnect = useApp((s) => s.disconnect);
  const loadDatabases = useApp((s) => s.loadDatabases);
  const setNewConnectionOpen = useApp((s) => s.setNewConnectionOpen);
  const openQueryTab = useApp((s) => s.openQueryTab);
  const openErTab = useApp((s) => s.openErTab);
  const setRunFileOpen = useApp((s) => s.setRunFileOpen);
  const setHistoryOpen = useApp((s) => s.setHistoryOpen);
  const setDictOpen = useApp((s) => s.setDictOpen);
  const setMonitorOpen = useApp((s) => s.setMonitorOpen);
  const setCommandMonitorOpen = useApp((s) => s.setCommandMonitorOpen);
  const setTransferOpen = useApp((s) => s.setTransferOpen);
  const setSchemaSyncOpen = useApp((s) => s.setSchemaSyncOpen);
  const setBackupOpen = useApp((s) => s.setBackupOpen);
  const setScheduleOpen = useApp((s) => s.setScheduleOpen);
  const setUsersOpen = useApp((s) => s.setUsersOpen);
  const setPluginOpen = useApp((s) => s.setPluginOpen);
  const setAiOpen = useApp((s) => s.setAiOpen);
  const setInfoOpen = useApp((s) => s.setInfoOpen);
  const toggleFocusMode = useApp((s) => s.toggleFocusMode);
  const setOptionsOpen = useApp((s) => s.setOptionsOpen);

  const safeSessions = sessions ?? {};
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  const safeDatabases = Array.isArray(databases) ? databases : [];
  const connected = activeConnId ? !!safeSessions[activeConnId] : false;
  const tab = safeTabs.find((t) => t.id === activeTabId) ?? null;
  const db = tab?.db ?? safeDatabases[0] ?? '';
  const canConnect = !!activeConnId;
  // Redis 没有表 / 视图 / 外键 / 用户这些关系型概念，相关入口直接置灰
  const isRedis = session?.kind === 'redis';

  return (
    <div className="global-toolbar" role="toolbar" aria-label="全局工具栏">
      <div className="gtb-group">
        <div className="gtb-group-body">
          <button
            className="gtb-btn"
            title="新建连接 (Ctrl+N)"
            onClick={() => setNewConnectionOpen(true)}
          >
            <Icon name="plus" size={18} />
            <span>新建连接</span>
          </button>
          <button
            className={`gtb-btn ${connected ? '' : 'primary'}`}
            disabled={!canConnect}
            title={connected ? '断开当前连接' : '连接当前选中的连接'}
            onClick={() => {
              if (!activeConnId) return;
              if (connected) void disconnect(activeConnId);
              else void connect(activeConnId);
            }}
          >
            <Icon name={connected ? 'close' : 'link'} size={18} />
            <span>{connected ? '断开' : '连接'}</span>
          </button>
          <button
            className="gtb-btn"
            disabled={!session}
            title="刷新对象树 (F5)"
            onClick={() => void loadDatabases()}
          >
            <Icon name="refresh" size={18} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      <div className="gtb-group">
        <div className="gtb-group-body">
          <button
            className="gtb-btn"
            disabled={!session}
            title="新建查询 (Ctrl+T)"
            onClick={() => openQueryTab('')}
          >
            <Icon name="terminal" size={18} />
            <span>新建查询</span>
          </button>
          <button
            className="gtb-btn"
            disabled={!session}
            title="运行 SQL 文件"
            onClick={() => setRunFileOpen(true)}
          >
            <Icon name="file" size={18} />
            <span>运行文件</span>
          </button>
          <button
            className="gtb-btn"
            title="查询历史"
            onClick={() => setHistoryOpen(true)}
          >
            <Icon name="clock" size={18} />
            <span>历史</span>
          </button>
        </div>
      </div>

      <div className="gtb-group">
        <div className="gtb-group-body">
          <button
            className="gtb-btn"
            disabled={!session || !db || isRedis}
            title={isRedis ? 'Redis 没有 ER 图' : '查看当前库 ER 图'}
            onClick={() => void openErTab(db, tab?.connId)}
          >
            <Icon name="er" size={18} />
            <span>ER 图</span>
          </button>
          <button
            className="gtb-btn"
            disabled={!session || isRedis}
            title={isRedis ? 'Redis 没有数据字典' : '导出数据字典'}
            onClick={() => setDictOpen(true)}
          >
            <Icon name="file" size={18} />
            <span>数据字典</span>
          </button>
          <button
            className="gtb-btn"
            disabled={!session}
            title="服务器监控"
            onClick={() => setMonitorOpen(true)}
          >
            <Icon name="server" size={18} />
            <span>监控</span>
          </button>
        </div>
      </div>

      <div className="gtb-group">
        <div className="gtb-group-body">
          <button
            className="gtb-btn"
            disabled={!session || isRedis}
            title={isRedis ? 'Redis 不支持数据传输' : '数据传输'}
            onClick={() => setTransferOpen(true)}
          >
            <Icon name="download" size={18} />
            <span>传输</span>
          </button>
          <button
            className="gtb-btn"
            disabled={!session || isRedis}
            title={isRedis ? 'Redis 不支持结构同步' : '结构同步'}
            onClick={() => setSchemaSyncOpen(true)}
          >
            <Icon name="link" size={18} />
            <span>结构同步</span>
          </button>
          <button
            className="gtb-btn"
            disabled={!session || isRedis}
            title={isRedis ? 'Redis 不支持备份 / 还原' : '备份 / 还原'}
            onClick={() => setBackupOpen(true)}
          >
            <Icon name="save" size={18} />
            <span>备份</span>
          </button>
        </div>
      </div>

      <div className="gtb-group">
        <div className="gtb-group-body">
          <button
            className="gtb-btn"
            title="计划任务"
            onClick={() => setScheduleOpen(true)}
          >
            <Icon name="clock" size={18} />
            <span>计划任务</span>
          </button>
          <button
            className="gtb-btn"
            disabled={!session || isRedis}
            title={isRedis ? 'Redis 没有用户 / 权限' : '用户 / 权限'}
            onClick={() => setUsersOpen(true)}
          >
            <Icon name="users" size={18} />
            <span>用户</span>
          </button>
          <button
            className="gtb-btn"
            title="命令监控：实时查看执行过的 SQL"
            onClick={() => setCommandMonitorOpen(true)}
          >
            <Icon name="terminal" size={18} />
            <span>命令监控</span>
          </button>
          <button
            className="gtb-btn"
            title="插件 · 自定义数据源"
            onClick={() => setPluginOpen(true)}
          >
            <Icon name="grid" size={18} />
            <span>插件</span>
          </button>
          <button
            className="gtb-btn"
            title="AI 助手 (Ctrl+I)"
            onClick={() =>
              setAiOpen(true, {
                kind: session?.kind,
                database: db,
                sql: tab?.sql,
                error: tab?.error ?? undefined,
              })
            }
          >
            <Icon name="sparkles" size={18} />
            <span>AI</span>
          </button>
        </div>
      </div>

      <div className="gtb-group">
        <div className="gtb-group-body">
          <button
            className={`gtb-btn ${infoOpen ? 'active' : ''}`}
            title="信息窗格 (F8)"
            onClick={() => setInfoOpen(!infoOpen)}
          >
            <Icon name="eye" size={18} />
            <span>信息</span>
          </button>
          <button
            className="gtb-btn"
            title="专注模式 (F11)"
            onClick={() => toggleFocusMode()}
          >
            <Icon name="focus" size={18} />
            <span>专注</span>
          </button>
          <button
            className="gtb-btn"
            title="选项 (Ctrl+,)"
            onClick={() => setOptionsOpen(true)}
          >
            <Icon name="settings" size={18} />
            <span>选项</span>
          </button>
        </div>
      </div>
    </div>
  );
}
