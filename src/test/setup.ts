import { vi } from 'vitest';

/**
 * jsdom 缺少的浏览器 API 补齐。
 *
 * 这些不是产品 bug，是测试环境的能力缺口：
 *  - ResizeObserver：ChartView 用它监听容器尺寸
 *  - scrollIntoView：TabBar 用它把当前标签滚进视野
 *  - 布局尺寸：jsdom 不做布局，getBoundingClientRect 全是 0，
 *    虚拟滚动会认为「一行都放不下」而不渲染任何行
 */

// ---- ResizeObserver ----
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = RO as never;

// ---- IntersectionObserver ----
class IO {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
globalThis.IntersectionObserver = IO as never;

// ---- scrollIntoView ----
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

// ---- 布局尺寸：给一个合理的默认值，让虚拟滚动能算出可见行 ----
const SIZE = { width: 1200, height: 800 };
Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
  configurable: true,
  get() {
    return SIZE.width;
  },
});
Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
  configurable: true,
  get() {
    return SIZE.height;
  },
});
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
  configurable: true,
  get() {
    return SIZE.width;
  },
});
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
  configurable: true,
  get() {
    return SIZE.height;
  },
});
// jsdom 不实现 offsetParent（恒为 null），而 useDialogKeys 用它判断元素是否可见
Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
  configurable: true,
  get() {
    // 不在文档里的元素没有 offsetParent
    return this.isConnected ? document.body : null;
  },
});

Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: SIZE.width,
    bottom: SIZE.height,
    width: SIZE.width,
    height: SIZE.height,
    toJSON: () => ({}),
  } as DOMRect;
};

// ---- matchMedia（主题解析用）----
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as never;
}

// ---- crypto.randomUUID（runTab 用）----
if (!globalThis.crypto?.randomUUID) {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
      ...globalThis.crypto,
      randomUUID: () => `uuid-${Math.random().toString(36).slice(2)}`,
    },
  });
}

// ---- 静音 jsdom 的 "Not implemented" 噪声 ----
vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

// ---- DataTransfer（jsdom 不实现，列头拖拽换序要用）----
class FakeDataTransfer {
  private store = new Map<string, string>();
  effectAllowed = 'all';
  dropEffect = 'none';
  get types() {
    return [...this.store.keys()];
  }
  getData(k: string) {
    return this.store.get(k) ?? '';
  }
  setData(k: string, v: string) {
    this.store.set(k, String(v));
  }
  clearData() {
    this.store.clear();
  }
  setDragImage() {}
  files = [];
  items = [];
}
if (!(globalThis as { DataTransfer?: unknown }).DataTransfer) {
  Object.defineProperty(globalThis, 'DataTransfer', {
    configurable: true,
    writable: true,
    value: FakeDataTransfer,
  });
}
// fireEvent.dragStart 等不会自动挂 dataTransfer，这里补一个默认值
if (typeof window !== 'undefined') {
  const orig = window.DragEvent;
  if (!orig) {
    Object.defineProperty(window, 'DragEvent', {
      configurable: true,
      writable: true,
      value: class DragEvent extends MouseEvent {
        dataTransfer = new FakeDataTransfer();
      },
    });
  }
}

// ---- Range.getClientRects / getBoundingClientRect（jsdom 不实现，CodeMirror 需要）----
if (typeof Range !== 'undefined') {
  const emptyRect = {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    toJSON: () => ({}),
  } as DOMRect;
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = function () {
      return Object.assign([], { item: () => null, length: 0 }) as unknown as DOMRectList;
    };
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => emptyRect;
  }
}
