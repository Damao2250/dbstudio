import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

// 平台标记：用于滚动条 / 标题栏 / 高 DPI 等平台差异样式
const ua = navigator.userAgent;
const platform = /Mac|iPhone|iPad/i.test(ua)
  ? 'mac'
  : /Windows/i.test(ua)
    ? 'win'
    : 'linux';
document.documentElement.classList.add(`platform-${platform}`);
document.documentElement.dataset.platform = platform;

// 首帧前先解析主题，避免深色/浅色闪烁
const savedTheme = localStorage.getItem('dbstudio.theme') ?? 'system';
const resolvedTheme =
  savedTheme === 'system'
    ? window.matchMedia('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark'
    : savedTheme;
document.documentElement.dataset.theme = resolvedTheme;

// 兜底：任何漏网的 Promise 拒绝都打到控制台，而不是静默消失
window.addEventListener('unhandledrejection', (e) => {
  console.error('[DB Studio] 未处理的 Promise 拒绝', e.reason);
});

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary label="DB Studio">
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
