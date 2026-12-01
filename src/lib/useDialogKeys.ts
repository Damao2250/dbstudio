import { useEffect, useRef } from 'react';

/**
 * 对话框交互约定（对齐 Navicat / 桌面软件习惯）：
 *
 * - `Esc` 关闭（`busy` 时不关，避免中断进行中的任务）
 * - 打开后自动聚焦第一个可交互元素
 * - `Tab` / `Shift+Tab` 在对话框内循环，不会跑到背景
 * - 关闭后把焦点还给打开前的元素
 *
 * 用法：
 * ```tsx
 * const ref = useDialogKeys(() => setOpen(false), busy);
 * return <div className="modal" ref={ref}>…</div>;
 * ```
 */
export function useDialogKeys(onClose: () => void, busy = false) {
  const ref = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;

    const focusables = (el: HTMLElement): HTMLElement[] => {
      const sel =
        'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      return Array.from(el.querySelectorAll<HTMLElement>(sel)).filter(
        (n) => n.offsetParent !== null || n === document.activeElement,
      );
    };

    // 自动聚焦：优先带 autofocus 的，其次第一个输入框，最后第一个可交互元素
    const timer = setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      // React 的 autoFocus 在挂载时已经聚焦过了，但它不会写成 DOM 的
      // autofocus 属性，所以 querySelector('[autofocus]') 找不到。
      // 这里直接看 activeElement 是否已经在对话框内，避免把用户的焦点抢走。
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== el && el.contains(active)) return;

      const auto = el.querySelector<HTMLElement>('[autofocus]');
      if (auto) {
        auto.focus();
        return;
      }
      const firstInput = el.querySelector<HTMLElement>(
        'input:not([type="hidden"]):not([disabled]), textarea:not([disabled])',
      );
      if (firstInput) {
        firstInput.focus();
        return;
      }
      const list = focusables(el);
      // 跳过右上角的关闭按钮，聚焦到第一个「有意义」的按钮
      const target = list.find((n) => !n.classList.contains('icon-btn')) ?? list[0];
      target?.focus();
    }, 30);

    const onKey = (e: KeyboardEvent) => {
      // 必须在事件发生时读 ref：对话框是条件渲染的，
      // effect 里捕获的 ref.current 永远是 null。
      // 同理，对话框没挂载时绝不能拦截按键，否则会把整个应用的 Esc 吃掉
      // （ResultGrid 这种常驻组件一旦无条件拦截，单元格编辑的 Esc 就失效了）。
      const el = ref.current;
      if (!el) return;
      if (e.key === 'Escape') {
        if (busyRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = focusables(el);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!active || !el.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
      // 焦点还原
      if (prevFocus && document.contains(prevFocus)) {
        prevFocus.focus();
      }
    };
  }, []);

  return ref;
}
