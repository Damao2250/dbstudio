import { describe, expect, it, beforeEach } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SETTING_LIMITS,
  applySettings,
  loadSettings,
  normalizeSettings,
  saveSettings,
} from './settings';

describe('normalizeSettings', () => {
  it('空输入退回默认值', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings('nonsense')).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('数值超出范围时收敛到边界，而不是丢弃', () => {
    const L = SETTING_LIMITS;
    expect(normalizeSettings({ gridRowHeight: 999 }).gridRowHeight).toBe(L.gridRowHeight.max);
    expect(normalizeSettings({ gridRowHeight: 1 }).gridRowHeight).toBe(L.gridRowHeight.min);
    expect(normalizeSettings({ editorFontSize: 100 }).editorFontSize).toBe(L.editorFontSize.max);
    expect(normalizeSettings({ pageSize: 0 }).pageSize).toBe(L.pageSize.min);
  });

  it('数值取整，NaN / Infinity 退回默认值', () => {
    expect(normalizeSettings({ gridRowHeight: 25.7 }).gridRowHeight).toBe(26);
    expect(normalizeSettings({ gridRowHeight: NaN }).gridRowHeight).toBe(
      DEFAULT_SETTINGS.gridRowHeight,
    );
    expect(normalizeSettings({ pageSize: Infinity }).pageSize).toBe(DEFAULT_SETTINGS.pageSize);
  });

  it('字符串型数值不被当成数字', () => {
    expect(normalizeSettings({ pageSize: '500' }).pageSize).toBe(DEFAULT_SETTINGS.pageSize);
  });

  it('布尔字段只认真正的 boolean', () => {
    expect(normalizeSettings({ showElapsed: false }).showElapsed).toBe(false);
    expect(normalizeSettings({ showElapsed: 'false' }).showElapsed).toBe(true);
    expect(normalizeSettings({ confirmCloseTab: 0 }).confirmCloseTab).toBe(true);
  });

  it('density 只认 compact，其余一律 normal', () => {
    expect(normalizeSettings({ density: 'compact' }).density).toBe('compact');
    expect(normalizeSettings({ density: 'tiny' }).density).toBe('normal');
  });

  it('保留合法字段，补齐缺失字段', () => {
    const s = normalizeSettings({ pageSize: 500, focusMode: true });
    expect(s.pageSize).toBe(500);
    expect(s.focusMode).toBe(true);
    expect(s.gridRowHeight).toBe(DEFAULT_SETTINGS.gridRowHeight);
  });
});

describe('load / save', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('没存过时返回默认值', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('往返一致', () => {
    const s = normalizeSettings({ pageSize: 500, density: 'compact', focusMode: true });
    saveSettings(s);
    expect(loadSettings()).toEqual(s);
  });

  it('存储里是坏 JSON 时不抛异常', () => {
    localStorage.setItem('dbstudio.settings', '{not json');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('存储里字段被手改成非法值时收敛', () => {
    localStorage.setItem('dbstudio.settings', JSON.stringify({ gridRowHeight: -5, pageSize: 1e9 }));
    const s = loadSettings();
    expect(s.gridRowHeight).toBe(SETTING_LIMITS.gridRowHeight.min);
    expect(s.pageSize).toBe(SETTING_LIMITS.pageSize.max);
  });
});

describe('applySettings', () => {
  it('把设置写成 CSS 变量与 data 属性', () => {
    const root = document.createElement('div');
    applySettings(normalizeSettings({ gridRowHeight: 30, density: 'compact' }), root);
    expect(root.style.getPropertyValue('--grid-row-h')).toBe('30px');
    expect(root.dataset.density).toBe('compact');
  });

  it('编辑器字号不走 CSS 变量（CodeMirror 用 Compartment 重配）', () => {
    const root = document.createElement('div');
    applySettings(normalizeSettings({ editorFontSize: 20 }), root);
    expect(root.style.getPropertyValue('--editor-font-size')).toBe('');
  });

  it('默认值也写进去（避免样式层拿不到变量）', () => {
    const root = document.createElement('div');
    applySettings(DEFAULT_SETTINGS, root);
    expect(root.style.getPropertyValue('--grid-row-h')).toBe(
      `${DEFAULT_SETTINGS.gridRowHeight}px`,
    );
    expect(root.dataset.density).toBe('normal');
  });
});

describe('第 22 章新增配置项', () => {
  it('标签页 / 补全 / 记录 / 连接性 / 环境 / 高级默认值', () => {
    const s = normalizeSettings({});
    expect(s.tabCloseButton).toBe(true);
    expect(s.tabDoubleClickClose).toBe(false);
    expect(s.autoSaveSeconds).toBe(0);
    expect(s.restoreTabs).toBe(false);
    expect(s.autoComplete).toBe(true);
    expect(s.confirmDelete).toBe(true);
    expect(s.defaultConnectTimeout).toBe(10);
    expect(s.environment).toBe('none');
    expect(s.debugLog).toBe(false);
  });

  it('新数值字段收敛到合法区间', () => {
    const L = SETTING_LIMITS;
    expect(normalizeSettings({ defaultConnectTimeout: 0 }).defaultConnectTimeout).toBe(
      L.defaultConnectTimeout.min,
    );
    expect(normalizeSettings({ defaultConnectTimeout: 999 }).defaultConnectTimeout).toBe(
      L.defaultConnectTimeout.max,
    );
    expect(normalizeSettings({ autoSaveSeconds: -1 }).autoSaveSeconds).toBe(
      L.autoSaveSeconds.min,
    );
    expect(normalizeSettings({ autoSaveSeconds: 9999 }).autoSaveSeconds).toBe(
      L.autoSaveSeconds.max,
    );
  });

  it('environment 只接受白名单值', () => {
    expect(normalizeSettings({ environment: 'production' }).environment).toBe('production');
    expect(normalizeSettings({ environment: 'staging' }).environment).toBe('staging');
    expect(normalizeSettings({ environment: 'development' }).environment).toBe('development');
    expect(normalizeSettings({ environment: 'prod' }).environment).toBe('none');
  });

  it('新布尔字段只认真正的 boolean', () => {
    expect(normalizeSettings({ tabCloseButton: false }).tabCloseButton).toBe(false);
    expect(normalizeSettings({ tabCloseButton: 'false' }).tabCloseButton).toBe(true);
    expect(normalizeSettings({ autoComplete: 0 }).autoComplete).toBe(true);
    expect(normalizeSettings({ confirmDelete: false }).confirmDelete).toBe(false);
  });
});

describe('对象树默认类型筛选', () => {
  it('默认只显示表', () => {
    expect(normalizeSettings({}).objectFilter).toEqual(['table']);
    expect(DEFAULT_SETTINGS.objectFilter).toEqual(['table']);
  });

  it('只保留合法的对象类型', () => {
    expect(
      normalizeSettings({ objectFilter: ['table', 'view', 'nope', 42, null] }).objectFilter,
    ).toEqual(['table', 'view']);
  });

  it('空数组表示全部，原样保留', () => {
    expect(normalizeSettings({ objectFilter: [] }).objectFilter).toEqual([]);
  });

  it('非数组退回默认值', () => {
    expect(normalizeSettings({ objectFilter: 'table' }).objectFilter).toEqual(['table']);
    expect(normalizeSettings({ objectFilter: null }).objectFilter).toEqual(['table']);
  });
});
