import { open as openFile, save as saveFile } from '@tauri-apps/plugin-dialog';
import { api, readTextFile, saveTextFile } from './api';
import type { ImportSummary } from './types';

/** 配置文件扩展名（自研格式，不假装是 Navicat 的 .ncx） */
export const PROFILE_EXT = 'dbstudio.json';

/** 默认文件名：dbstudio-connections-2026-11-28.dbstudio.json */
export function defaultProfileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `dbstudio-connections-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.${PROFILE_EXT}`;
}

/**
 * 导出连接配置到文件。
 *
 * 返回写入的路径；用户取消返回 null。
 * 文件里**不含任何密码**（后端保证）。
 */
export async function exportConnectionsToFile(ids?: string[]): Promise<string | null> {
  const json = await api.connectionExport(ids);
  const path = await saveFile({
    title: '导出连接配置',
    defaultPath: defaultProfileName(),
    filters: [{ name: 'DB Studio 连接配置', extensions: ['json'] }],
  });
  if (!path) return null;
  await saveTextFile(path, json);
  return path;
}

/**
 * 从文件导入连接配置。
 *
 * 返回导入摘要；用户取消返回 null。
 */
export async function importConnectionsFromFile(): Promise<ImportSummary | null> {
  const picked = await openFile({
    title: '导入连接配置',
    multiple: false,
    directory: false,
    filters: [{ name: 'DB Studio 连接配置', extensions: ['json'] }],
  });
  if (!picked || Array.isArray(picked)) return null;
  const json = await readTextFile(picked);
  return api.connectionImport(json);
}

/** 把导入摘要拼成一句给用户看的话 */
export function summarizeImport(s: ImportSummary): string {
  const parts = [`已导入 ${s.created} 个连接`];
  if (s.renamed > 0) parts.push(`${s.renamed} 个因重名已自动改名`);
  if (s.needsPassword.length > 0) {
    parts.push(`${s.needsPassword.length} 个需要补填密码`);
  }
  return parts.join('，');
}
