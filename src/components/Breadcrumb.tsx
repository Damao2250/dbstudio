import { useApp } from '../store/app';
import { Icon } from './Icon';

/** 标题栏中间的面包屑：连接 > 库 > 表 */
export function Breadcrumb() {
  const connections = useApp((s) => s.connections);
  const activeConnId = useApp((s) => s.activeConnId);
  const session = useApp((s) => s.session);
  const sessions = useApp((s) => s.sessions);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);

  const tab = tabs.find((t) => t.id === activeTabId) ?? null;
  const tabConnId = tab?.connId ?? activeConnId;
  const tabSession = tab?.connId ? (sessions[tab.connId] ?? session) : session;
  const conn = connections.find((c) => c.id === tabConnId) ?? null;
  const db = tab?.db ?? tabSession?.database ?? '';
  const table = tab?.table ?? '';

  return (
    <nav className="breadcrumb" aria-label="当前位置">
      <span className={`crumb ${!db ? 'current' : ''}`} title={conn?.name ?? '未连接'}>
        <Icon name="database" size={11} />
        {conn?.name ?? '未连接'}
      </span>
      {db && (
        <>
          <span className="crumb-sep">/</span>
          <span className={`crumb ${!table ? 'current' : ''}`} title={db}>
            {db}
          </span>
        </>
      )}
      {table && (
        <>
          <span className="crumb-sep">/</span>
          <span className="crumb current" title={table}>
            <Icon name="table" size={11} />
            {table}
          </span>
        </>
      )}
    </nav>
  );
}
