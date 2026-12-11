/* ============================================================
   DB Studio — 现代化欢迎界面
   使用新样式系统
   ============================================================ */

import { Icon } from './Icon';
import './WelcomeScreen.css';

interface WelcomeScreenProps {
  onCreateConnection: () => void;
  onNewQuery: () => void;
}

export function WelcomeScreen({ onCreateConnection, onNewQuery }: WelcomeScreenProps) {
  return (
    <div className="welcome-screen">
      <div className="welcome-screen__content">
        <div className="welcome-screen__logo">
          <div className="welcome-screen__logo-icon">◈</div>
          <h1 className="welcome-screen__title">DB Studio</h1>
          <p className="welcome-screen__subtitle">
            多数据源数据库客户端
          </p>
        </div>

        <div className="welcome-screen__features">
          <div className="welcome-screen__feature">
            <Icon name="database" size={24} />
            <div>
              <h3>11 种数据源</h3>
              <p>MySQL · PostgreSQL · SQLite · SQL Server · Redis · MongoDB 等</p>
            </div>
          </div>

          <div className="welcome-screen__feature">
            <Icon name="terminal" size={24} />
            <div>
              <h3>强大的 SQL 编辑器</h3>
              <p>智能补全 · 语法高亮 · 代码格式化</p>
            </div>
          </div>

          <div className="welcome-screen__feature">
            <Icon name="grid" size={24} />
            <div>
              <h3>数据编辑与可视化</h3>
              <p>虚拟滚动 · 批量编辑 · 图表分析</p>
            </div>
          </div>

          <div className="welcome-screen__feature">
            <Icon name="sparkles" size={24} />
            <div>
              <h3>AI 助手</h3>
              <p>SQL 解释 · 优化建议 · 错误修复</p>
            </div>
          </div>
        </div>

        <div className="welcome-screen__actions">
          <button className="btn btn--primary btn--lg" onClick={onCreateConnection}>
            <Icon name="plus" size={16} />
            <span>新建连接</span>
          </button>
          <button className="btn btn--lg" onClick={onNewQuery}>
            <Icon name="terminal" size={16} />
            <span>新建查询</span>
          </button>
        </div>

        <div className="welcome-screen__shortcuts">
          <div className="welcome-screen__shortcut">
            <kbd>Ctrl</kbd>
            <kbd>N</kbd>
            <span>新建连接</span>
          </div>
          <div className="welcome-screen__shortcut">
            <kbd>Ctrl</kbd>
            <kbd>T</kbd>
            <span>新建查询</span>
          </div>
          <div className="welcome-screen__shortcut">
            <kbd>Ctrl</kbd>
            <kbd>Enter</kbd>
            <span>执行 SQL</span>
          </div>
          <div className="welcome-screen__shortcut">
            <kbd>F1</kbd>
            <span>快捷键帮助</span>
          </div>
        </div>
      </div>
    </div>
  );
}
