import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Tauri 能力（capability）契约测试。
 *
 * 踩过的坑：`capabilities/default.json` 里写的是 `"windows": ["main"]`，
 * 于是「文件 → 新建窗口」开出来的 `win-*` 窗口**没有任何权限**：
 *   - 它自己再点「新建窗口」被拒（表现为点了没反应）
 *   - 关闭时 `win.destroy()` 被拒，窗口关不掉（表现为"卡住"）
 *
 * 这类问题类型检查、单元测试都发现不了，只有真机点两下才暴露。
 * 所以这里从源码层面做对账：
 *   1. capability 的 windows 必须覆盖前端实际创建的窗口标签
 *   2. 前端调用的每个窗口/Webview API，必须有对应权限
 */

const ROOT = join(__dirname, '..', '..');
const CAP = join(ROOT, 'src-tauri', 'capabilities', 'default.json');
const SRC = join(ROOT, 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

const cap = JSON.parse(readFileSync(CAP, 'utf8')) as {
  windows: string[];
  permissions: string[];
};

const sources = walk(SRC).map((p) => ({ path: p, text: readFileSync(p, 'utf8') }));

/** 从一段文本里抠出模板串的静态前缀：`win-${...}` -> "win-" */
function templatePrefix(s: string): string | null {
  const i = s.indexOf('`');
  if (i < 0) return null;
  const j = s.indexOf('${', i);
  if (j < 0) return null;
  return s.slice(i + 1, j);
}

/**
 * 前端实际创建的窗口标签前缀。
 *
 * 只认 `new WebviewWindow(<label>, ...)` 的第一个参数，避免把
 * `chart-${...}` 这类普通模板串误当成窗口标签。
 * 参数是变量时，回同一文件里找它的定义行。
 */
function windowLabelPrefixes(): string[] {
  const out = new Set<string>();
  for (const { text } of sources) {
    for (const m of text.matchAll(/new WebviewWindow\(\s*([^,]+),/g)) {
      const expr = m[1].trim();

      // 内联模板串：`win-${...}`
      if (expr.startsWith('`')) {
        const p = templatePrefix(expr);
        if (p !== null) out.add(p);
        continue;
      }
      // 字符串字面量：'main'
      const lit = expr.match(/^'([^']+)'$/);
      if (lit) {
        out.add(lit[1]);
        continue;
      }
      // 变量：回同一文件找 `const <name> = ...` 那一行，再抠模板前缀
      if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
        const decl = new RegExp(`\\b(?:const|let|var)\\s+${expr}\\s*=\\s*`);
        const line = text.split('\n').find((l) => decl.test(l));
        const p = line ? templatePrefix(line) : null;
        if (p !== null) {
          out.add(p);
          continue;
        }
      }
      // 实在解析不出来就标记出来，让人工确认
      out.add('<unresolved>');
    }
  }
  return [...out];
}

/** 前端用到的窗口 API -> 需要的权限 */
const API_PERMISSIONS: { pattern: RegExp; permission: string; why: string }[] = [
  {
    pattern: /\.destroy\(\)/,
    permission: 'core:window:allow-destroy',
    why: '关闭窗口守卫里绕过 onCloseRequested 直接销毁',
  },
  {
    pattern: /getCurrentWindow\(\)\.close\(\)/,
    permission: 'core:window:allow-close',
    why: '文件 → 退出',
  },
  {
    pattern: /new WebviewWindow\(/,
    permission: 'core:webview:allow-create-webview-window',
    why: '文件 → 新建窗口 / 标签拖出成新窗口',
  },
  {
    pattern: /\.minimize\(\)/,
    permission: 'core:window:allow-minimize',
    why: '窗口最小化',
  },
  {
    pattern: /\.toggleMaximize\(\)/,
    permission: 'core:window:allow-toggle-maximize',
    why: '窗口最大化切换',
  },
];

describe('capability 契约', () => {
  it('至少声明了一个窗口', () => {
    expect(cap.windows.length).toBeGreaterThan(0);
  });

  it('覆盖主窗口 main', () => {
    expect(cap.windows).toContain('main');
  });

  it('能解析出前端创建的窗口标签（防止正则失效导致测试空转）', () => {
    const prefixes = windowLabelPrefixes();
    expect(prefixes.length).toBeGreaterThan(0);
    expect(prefixes).not.toContain('<unresolved>');
    // 新建窗口 / 标签拖出都该用 win- 前缀
    expect(prefixes).toContain('win-');
  });

  it('覆盖前端动态创建的窗口标签', () => {
    const prefixes = windowLabelPrefixes();
    const missing = prefixes.filter(
      (p) => !cap.windows.includes(`${p}*`) && !cap.windows.includes('*'),
    );
    expect(
      missing,
      `这些动态窗口标签没有对应的 capability 条目：${missing.join(', ')}\n` +
        `当前 windows = ${JSON.stringify(cap.windows)}\n` +
        `新建出来的窗口会拿不到任何权限（无法再开窗口、无法关闭）`,
    ).toEqual([]);
  });

  it('前端用到的窗口 API 都有对应权限', () => {
    const all = sources.map((s) => s.text).join('\n');
    const missing: string[] = [];
    for (const { pattern, permission, why } of API_PERMISSIONS) {
      if (!pattern.test(all)) continue;
      if (!cap.permissions.includes(permission)) {
        missing.push(`${permission}（${why}）`);
      }
    }
    expect(missing, `缺少权限：\n${missing.join('\n')}`).toEqual([]);
  });

  it('权限名都是合法形式', () => {
    const bad = cap.permissions.filter(
      (p) => !/^[a-z-]+(:[a-z-]+)?:(default|allow-[a-z-]+)$/.test(p),
    );
    expect(bad, `权限名格式不对：${bad.join(', ')}`).toEqual([]);
  });
});
