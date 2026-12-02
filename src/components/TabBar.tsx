import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { useApp, type Tab } from '../store/app';
import { Icon } from './Icon';

const ICON: Record<string, string> = {
  query: 'terminal',
  data: 'table',
  ddl: 'design',
  er: 'er',
  plan: 'grid',
  redis: 'database',
};

interface Menu {
  x: number;
  y: number;
  id: string;
  index: number;
}

/**
 * 把标签拖出标签栏 = 开一个新窗口。
 *
 * 查询标签把 SQL 通过 `?sql=&title=` 带过去，新窗口挂载时直接开成查询页；
 * 其他类型（数据 / DDL / ER）没有可序列化的状态，只开一个空窗口。
 */
function openTabInNewWindow(t: Tab): boolean {
  try {
    const p = new URLSearchParams();
    if (t.kind === 'query' && t.sql) {
      p.set('sql', t.sql);
      p.set('title', t.title);
    }
    const qs = p.toString();
    const w = new WebviewWindow(`win-${Date.now()}`, {
      url: qs ? `/?${qs}` : '/',
      title: t.title || 'DB Studio',
      width: 1280,
      height: 820,
    });
    void w.once('tauri://error', (e) => console.error(e));
    return true;
  } catch {
    // 非 Tauri 环境（测试 / 浏览器）
    return false;
  }
}

export function TabBar() {
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const connections = useApp((s) => s.connections);
  const sessions = useApp((s) => s.sessions);
  const activeConnId = useApp((s) => s.activeConnId);
  const tabCloseButton = useApp((s) => s.settings.tabCloseButton);
  const tabDoubleClickClose = useApp((s) => s.settings.tabDoubleClickClose);

  // 只有连了多个库时才在标签上标连接名，否则太吵
  const multiConn = Object.keys(sessions).length > 1;
  const connName = (id: string) => connections.find((c) => c.id === id)?.name ?? id;
  /** 连接颜色（Navicat 里标签按连接颜色着色，一眼能看出属于哪个库） */
  const connColor = (id?: string) =>
    (id ? connections.find((c) => c.id === id)?.color : null) ?? null;
  const setActiveTab = useApp((s) => s.setActiveTab);
  const closeTab = useApp((s) => s.closeTab);
  const closeOtherTabs = useApp((s) => s.closeOtherTabs);
  const closeTabsToRight = useApp((s) => s.closeTabsToRight);
  const closeAllTabs = useApp((s) => s.closeAllTabs);
  const moveTab = useApp((s) => s.moveTab);
  const openQueryTab = useApp((s) => s.openQueryTab);

  const [menu, setMenu] = useState<Menu | null>(null);
  const dragFrom = useRef<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  /** 标签栏横向滚动状态（用来画可拖动的滚动条） */
  const [scroll, setScroll] = useState({ left: 0, client: 0, total: 0 });

  // 中键关闭 + 滚轮横向滚动
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      // 标签很多时用滚轮横向滚动
      if (el.scrollWidth > el.clientWidth) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // 跟踪标签栏的横向滚动，驱动底部滚动条
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const update = () =>
      setScroll({ left: el.scrollLeft, client: el.clientWidth, total: el.scrollWidth });
    update();
    el.addEventListener('scroll', update, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, [tabs.length]);

  // 让当前标签始终可见
  useEffect(() => {
    const el = barRef.current?.querySelector<HTMLElement>('.tab.active');
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  const overflow = scroll.total > scroll.client + 1;
  const thumbW = overflow ? Math.max(28, (scroll.client / scroll.total) * scroll.client) : 0;
  const thumbLeft = overflow
    ? (scroll.left / Math.max(1, scroll.total - scroll.client)) * (scroll.client - thumbW)
    : 0;

  /** 拖动滚动条滑块 */
  const startThumbDrag = (e: ReactMouseEvent) => {
    const el = barRef.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startLeft = el.scrollLeft;
    const ratio = (scroll.total - scroll.client) / Math.max(1, scroll.client - thumbW);
    const onMove = (ev: MouseEvent) => {
      el.scrollLeft = startLeft + (ev.clientX - startX) * ratio;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  /** 点击滚动条空白处：跳到对应位置 */
  const jumpTrack = (e: ReactMouseEvent) => {
    if (e.target !== e.currentTarget) return;
    const el = barRef.current;
    if (!el) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - rect.left - thumbW / 2;
    const ratio = (scroll.total - scroll.client) / Math.max(1, scroll.client - thumbW);
    el.scrollLeft = Math.max(0, Math.min(scroll.total - scroll.client, x * ratio));
  };

  return (
    <div className="tabbar-wrap">
    <div
      className="tabbar"
      ref={barRef}
      onDoubleClick={(e) => {
        // 双击空白处新建查询（浏览器习惯）
        if (e.target === e.currentTarget) openQueryTab('');
      }}
    >
      {tabs.map((t, i) => (
        <div
          key={t.id}
          className={`tab ${t.id === activeTabId ? 'active' : ''} ${
            dragOver === i ? 'drag-over' : ''
          } ${connColor(t.connId) ? 'has-color' : ''}`}
          style={
            connColor(t.connId)
              ? ({ ['--tab-color' as string]: connColor(t.connId) } as CSSProperties)
              : undefined
          }
          draggable
          onClick={() => setActiveTab(t.id)}
          onDoubleClick={() => {
            if (tabDoubleClickClose) closeTab(t.id);
          }}
          onAuxClick={(e) => {
            // 中键关闭
            if (e.button === 1) {
              e.preventDefault();
              closeTab(t.id);
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setActiveTab(t.id);
            setMenu({ x: e.clientX, y: e.clientY, id: t.id, index: i });
          }}
          onDragStart={(e) => {
            dragFrom.current = i;
            e.dataTransfer.effectAllowed = 'move';
            // Firefox 需要设置数据才会触发拖拽
            e.dataTransfer.setData('text/plain', String(i));
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            setDragOver(i);
          }}
          onDragLeave={() => setDragOver((v) => (v === i ? null : v))}
          onDrop={(e) => {
            e.preventDefault();
            const from = dragFrom.current;
            if (from !== null && from !== i) moveTab(from, i);
            dragFrom.current = null;
            setDragOver(null);
          }}
          onDragEnd={(e) => {
            const from = dragFrom.current;
            dragFrom.current = null;
            setDragOver(null);
            if (from === null) return;
            const bar = barRef.current;
            if (!bar) return;
            const r = bar.getBoundingClientRect();
            // 拖到标签栏外面 = 拖出成新窗口（jsdom 里 rect 全为 0，不会误触发）
            const outside =
              e.clientX < r.left ||
              e.clientX > r.right ||
              e.clientY < r.top - 4 ||
              e.clientY > r.bottom + 4;
            if (!outside) return;
            const t = tabs[from];
            if (!t) return;
            if (openTabInNewWindow(t) && t.kind === 'query') closeTab(t.id);
          }}
          title={`${t.title}（中键关闭 / 拖动排序 / 右键更多）`}
        >
          {connColor(t.connId) && <span className="tab-color" />}
          <span className="tab-icon">
            <Icon name={ICON[t.kind] ?? 'terminal'} size={12} />
          </span>
          {t.kind === 'query' &&
            t.sql.trim() !== '' &&
            t.sql !== (t.savedSql ?? '') && (
              <span className="tab-dirty" title="未保存到文件" />
            )}
          <span className="tab-title">{t.title}</span>
          {multiConn && t.connId && t.connId !== activeConnId && (
            <span className="tab-conn" title={`属于连接 ${connName(t.connId)}`}>
              {connName(t.connId)}
            </span>
          )}
          {t.running && <span className="tab-spin">◌</span>}
          {tabCloseButton && (
            <span
              className="tab-close"
              title="关闭 (Ctrl+W)"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(t.id);
              }}
            >
              <Icon name="close" size={10} />
            </span>
          )}
        </div>
      ))}
      <button
        className="tab-new"
        title="新建查询 (Ctrl+T)"
        onClick={() => openQueryTab('')}
      >
        <Icon name="plus" size={12} />
      </button>
    </div>

      {overflow && (
        <div className="tabbar-scroll" onMouseDown={jumpTrack} title="拖动横向滚动标签">
          <div
            className="tabbar-scroll-thumb"
            style={{ width: thumbW, transform: `translateX(${thumbLeft}px)` }}
            onMouseDown={startThumbDrag}
          />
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
                closeTab(menu.id);
                setMenu(null);
              }}
            >
              关闭<span className="ctx-key">Ctrl+W</span>
            </div>
            <div
              onClick={() => {
                closeOtherTabs(menu.id);
                setMenu(null);
              }}
            >
              关闭其他
            </div>
            <div
              className={menu.index >= tabs.length - 1 ? 'disabled' : ''}
              onClick={() => {
                if (menu.index >= tabs.length - 1) return;
                closeTabsToRight(menu.id);
                setMenu(null);
              }}
            >
              关闭右侧所有
            </div>
            <div className="sep" />
            <div
              onClick={() => {
                closeAllTabs();
                setMenu(null);
              }}
            >
              全部关闭
            </div>
          </div>
        </>
      )}
    </div>
  );
}
