/**
 * 现代化的连接状态指示器组件
 * 展示新样式系统的使用方式
 */

import { Icon } from './Icon';
import './StatusIndicator.css';

interface StatusIndicatorProps {
  connected: boolean;
  kind?: string;
  count?: number;
}

export function StatusIndicator({ connected, kind, count = 0 }: StatusIndicatorProps) {
  return (
    <div className={`status-indicator ${connected ? 'status-indicator--connected' : ''}`}>
      <div className="status-indicator__dot" />
      <div className="status-indicator__content">
        {connected ? (
          <>
            <Icon name="link" size={12} />
            <span className="status-indicator__text">已连接</span>
            {kind && <span className="status-indicator__badge">{kind}</span>}
            {count > 0 && (
              <span className="status-indicator__count">+{count}</span>
            )}
          </>
        ) : (
          <>
            <Icon name="close" size={12} />
            <span className="status-indicator__text">未连接</span>
          </>
        )}
      </div>
    </div>
  );
}
