/**
 * 右键菜单定位：靠近窗口右/下边缘时翻转，避免被裁掉。
 *
 * @param x     鼠标 clientX
 * @param y     鼠标 clientY
 * @param w     菜单估算宽度
 * @param h     菜单估算高度
 * @param pad   与窗口边缘的留白
 */
export function clampMenu(
  x: number,
  y: number,
  w: number,
  h: number,
  pad = 6,
): { left: number; top: number } {
  const vw = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  const left = x + w + pad > vw ? Math.max(pad, x - w) : x;
  const top = y + h + pad > vh ? Math.max(pad, vh - h - pad) : y;
  return { left, top };
}
