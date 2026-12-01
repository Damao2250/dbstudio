import { describe, expect, it } from 'vitest';

import { clampMenu } from './menu';

describe('clampMenu', () => {
  // jsdom 默认 1024x768
  it('空间足够时原样返回', () => {
    expect(clampMenu(100, 100, 180, 260)).toEqual({ left: 100, top: 100 });
  });

  it('右边放不下时向左翻转', () => {
    const { left } = clampMenu(1000, 100, 180, 260);
    expect(left).toBe(820); // 1000 - 180
  });

  it('下边放不下时向上收，保证整个菜单可见', () => {
    const { top } = clampMenu(100, 760, 180, 260);
    expect(top).toBe(768 - 260 - 6);
    expect(top + 260).toBeLessThanOrEqual(768);
  });

  it('右下角同时翻转', () => {
    const r = clampMenu(1020, 766, 180, 260);
    expect(r.left).toBe(840);
    expect(r.top).toBe(502);
  });

  it('菜单比窗口还大时贴左上角，不出现负坐标', () => {
    const r = clampMenu(500, 500, 2000, 2000);
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.top).toBeGreaterThanOrEqual(0);
  });

  it('自定义留白生效', () => {
    const { top } = clampMenu(0, 760, 100, 100, 20);
    expect(top).toBe(768 - 100 - 20);
  });
});
