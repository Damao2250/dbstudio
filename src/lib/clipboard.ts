import { writeText as tauriWrite } from '@tauri-apps/plugin-clipboard-manager';

/**
 * 统一复制入口。
 * 优先用 Tauri 剪贴板插件（三平台一致，Linux WebKitGTK 上 navigator.clipboard 不可靠），
 * 失败时回退到浏览器 API。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await tauriWrite(text);
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
}

/** 读取剪贴板文本（用于「从 URI 导入连接」）。失败返回空串。 */
export async function pasteText(): Promise<string> {
  try {
    const { readText } = await import('@tauri-apps/plugin-clipboard-manager');
    return (await readText()) ?? '';
  } catch {
    try {
      return (await navigator.clipboard.readText()) ?? '';
    } catch {
      return '';
    }
  }
}
