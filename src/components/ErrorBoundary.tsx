import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** 崩溃时展示的区域名，方便定位 */
  label?: string;
  /** 自定义兜底 UI；不传则用默认的 */
  fallback?: (err: Error, reset: () => void) => ReactNode;
}

interface State {
  err: Error | null;
}

/**
 * 错误边界。
 *
 * React 的默认行为是「渲染期抛异常 → 卸载整棵树 → 白屏」，
 * 对一个数据库客户端来说这是灾难性的：一个对话框的 bug 会让用户
 * 丢掉所有未保存的 SQL。所以：
 *
 *  - 顶层包一个，保证永远有 UI 可交互
 *  - 每个对话框再单独包一个，一个对话框崩了不影响主界面
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { err: null };

  static getDerivedStateFromError(err: Error): State {
    return { err };
  }

  componentDidCatch(err: Error, info: ErrorInfo) {
    // 保留到控制台，方便用户反馈时贴日志
    console.error(`[DB Studio] ${this.props.label ?? '组件'}渲染失败`, err, info.componentStack);
  }

  reset = () => this.setState({ err: null });

  render() {
    const { err } = this.state;
    if (!err) return this.props.children;
    if (this.props.fallback) return this.props.fallback(err, this.reset);

    return (
      <div className="crash-panel">
        <div className="crash-title">
          {this.props.label ? `${this.props.label}出错了` : '界面出错了'}
        </div>
        <div className="crash-msg">{err.message || String(err)}</div>
        <div className="crash-actions">
          <button onClick={this.reset}>重试</button>
          <button
            onClick={() => {
              // 实在恢复不了就整页重载（标签页数据在 store 里，重载会丢，
              // 但比卡死强，而且用户能继续用）
              location.reload();
            }}
          >
            重新加载界面
          </button>
        </div>
        <details className="crash-detail">
          <summary>技术细节</summary>
          <pre>{err.stack ?? String(err)}</pre>
        </details>
      </div>
    );
  }
}
