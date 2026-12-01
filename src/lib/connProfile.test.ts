import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * 连接配置文件导入 / 导出（Navicat 第 4 章「配置文件」）。
 * 重点验证：导出不含密码、导入摘要文案、取消路径不写文件。
 */

const { openFile, saveFile, connectionExport, connectionImport, saveTextFile, readTextFile } =
  vi.hoisted(() => {
    const f = () => vi.fn();
    return {
      openFile: f(),
      saveFile: f(),
      connectionExport: f(),
      connectionImport: f(),
      saveTextFile: f(),
      readTextFile: f(),
    };
  });

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...a: unknown[]) => openFile(...a),
  save: (...a: unknown[]) => saveFile(...a),
}));

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    api: { ...(actual.api as object), connectionExport, connectionImport },
    saveTextFile,
    readTextFile,
  };
});

import {
  defaultProfileName,
  exportConnectionsToFile,
  importConnectionsFromFile,
  summarizeImport,
  PROFILE_EXT,
} from './connProfile';

beforeEach(() => {
  openFile.mockReset();
  saveFile.mockReset();
  connectionExport.mockReset().mockResolvedValue('{"format":"dbstudio-connections"}');
  connectionImport.mockReset();
  saveTextFile.mockReset().mockResolvedValue(1);
  readTextFile.mockReset();
});

describe('defaultProfileName', () => {
  it('带日期，扩展名是 .dbstudio.json', () => {
    const n = defaultProfileName(new Date(2026, 10, 28));
    expect(n).toBe(`dbstudio-connections-2026-11-28.${PROFILE_EXT}`);
  });

  it('月份补零', () => {
    expect(defaultProfileName(new Date(2026, 0, 5))).toContain('2026-01-05');
  });
});

describe('exportConnectionsToFile', () => {
  it('用户取消保存对话框时不写文件', async () => {
    saveFile.mockResolvedValue(null);
    const r = await exportConnectionsToFile();
    expect(r).toBeNull();
    expect(saveTextFile).not.toHaveBeenCalled();
  });

  it('正常导出：先取 JSON 再写盘', async () => {
    saveFile.mockResolvedValue('/tmp/conns.json');
    const r = await exportConnectionsToFile();
    expect(r).toBe('/tmp/conns.json');
    expect(connectionExport).toHaveBeenCalledWith(undefined);
    expect(saveTextFile).toHaveBeenCalledWith(
      '/tmp/conns.json',
      '{"format":"dbstudio-connections"}',
    );
  });

  it('可只导出指定连接', async () => {
    saveFile.mockResolvedValue('/tmp/a.json');
    await exportConnectionsToFile(['id-1', 'id-2']);
    expect(connectionExport).toHaveBeenCalledWith(['id-1', 'id-2']);
  });

  it('后端报错时向上抛，不静默吞掉', async () => {
    connectionExport.mockRejectedValue(new Error('没有可导出的连接'));
    await expect(exportConnectionsToFile()).rejects.toThrow('没有可导出的连接');
    expect(saveFile).not.toHaveBeenCalled();
  });
});

describe('importConnectionsFromFile', () => {
  it('用户取消选择时不发导入请求', async () => {
    openFile.mockResolvedValue(null);
    const r = await importConnectionsFromFile();
    expect(r).toBeNull();
    expect(connectionImport).not.toHaveBeenCalled();
  });

  it('正常导入：读文件 → 交给后端解析', async () => {
    openFile.mockResolvedValue('/tmp/conns.json');
    readTextFile.mockResolvedValue('{"format":"dbstudio-connections"}');
    connectionImport.mockResolvedValue({ created: 2, renamed: 0, needsPassword: ['a', 'b'] });

    const r = await importConnectionsFromFile();
    expect(r).toEqual({ created: 2, renamed: 0, needsPassword: ['a', 'b'] });
    expect(readTextFile).toHaveBeenCalledWith('/tmp/conns.json');
    expect(connectionImport).toHaveBeenCalledWith('{"format":"dbstudio-connections"}');
  });

  it('后端解析失败时向上抛', async () => {
    openFile.mockResolvedValue('/tmp/bad.json');
    readTextFile.mockResolvedValue('not json');
    connectionImport.mockRejectedValue(new Error('不是有效的连接配置文件'));
    await expect(importConnectionsFromFile()).rejects.toThrow('不是有效的连接配置文件');
  });
});

describe('summarizeImport', () => {
  it('只有新建时只报数量', () => {
    expect(summarizeImport({ created: 3, renamed: 0, needsPassword: [] })).toBe('已导入 3 个连接');
  });

  it('有重名时说明已改名', () => {
    expect(summarizeImport({ created: 3, renamed: 2, needsPassword: [] })).toBe(
      '已导入 3 个连接，2 个因重名已自动改名',
    );
  });

  it('需要补密码时提示', () => {
    expect(summarizeImport({ created: 1, renamed: 0, needsPassword: ['a'] })).toBe(
      '已导入 1 个连接，1 个需要补填密码',
    );
  });

  it('三种情况同时出现', () => {
    expect(summarizeImport({ created: 5, renamed: 1, needsPassword: ['a', 'b'] })).toBe(
      '已导入 5 个连接，1 个因重名已自动改名，2 个需要补填密码',
    );
  });
});
