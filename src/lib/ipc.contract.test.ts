import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * IPC 契约自动对账。
 *
 * 之前踩过的坑：前端传 `keyColumns`、后端字段叫 `key_columns`，
 * 加上 `#[serde(default)]` 后选项被静默忽略，功能看起来「没反应」但也不报错。
 *
 * 这个测试从源码层面做三件事：
 *  1. 前端 api.ts 调用的命令，后端必须注册
 *  2. 后端注册的命令，前端必须有调用（避免死代码）
 *  3. 前端传给后端的参数名，后端命令签名里必须有对应字段
 */

const ROOT = join(__dirname, '..', '..');
const API_TS = join(ROOT, 'src', 'lib', 'api.ts');
const LIB_RS = join(ROOT, 'src-tauri', 'src', 'lib.rs');
const CMD_RS = join(ROOT, 'src-tauri', 'src', 'commands.rs');

/** 前端 invoke('cmd', { ... }) 的调用点 */
function frontendCalls(): { cmd: string; keys: string[] }[] {
  const src = readFileSync(API_TS, 'utf8');
  const out: { cmd: string; keys: string[] }[] = [];

  // 匹配 invoke<...>('cmd', { a, b: c }) 或 invoke('cmd', { ... })
  const re = /invoke<[^>]*>\(\s*'([a-z_]+)'\s*(?:,\s*(\{[\s\S]*?\}|args|\w+))?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const cmd = m[1];
    const body = m[2] ?? '';
    const keys = [...body.matchAll(/(?:^|[,{\s])([a-zA-Z_][a-zA-Z0-9_]*)\s*[:,]/g)]
      .map((x) => x[1])
      // onEvent / ch 是 Tauri 的 Channel 注入参数，后端签名里是 on_event: Channel<_>
      .filter((k) => k !== 'onEvent' && k !== 'ch' && k !== 'null')
      // 排除字面量：`?? true` / `?? false` 这类会被正则误判成 key
      .filter((k) => !['true', 'false', 'undefined'].includes(k));
    out.push({ cmd, keys: [...new Set(keys)] });
  }
  return out;
}

/** 后端 generate_handler! 里注册的命令 */
function backendCommands(): string[] {
  const src = readFileSync(LIB_RS, 'utf8');
  const block = src.slice(src.indexOf('generate_handler!['), src.indexOf('])', src.indexOf('generate_handler![')));
  return [...block.matchAll(/commands::([a-z_]+)/g)].map((m) => m[1]);
}

/** 后端某个命令函数的参数名 */
function backendParams(cmd: string): string[] {
  const src = readFileSync(CMD_RS, 'utf8');
  const idx = src.indexOf(`pub async fn ${cmd}(`);
  if (idx < 0) return [];
  // 找到函数签名结束的 "-> Result"
  const end = src.indexOf('->', idx);
  const sig = src.slice(idx, end);
  // 参数形如 `name: Type`，跳过 State<'_, ...> 这类注入参数
  return [...sig.matchAll(/^\s*([a-z_][a-z0-9_]*)\s*:/gm)]
    .map((m) => m[1])
    .filter((n) => n !== 'state' && n !== 'on_event');
}

/** snake_case -> camelCase */
const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

describe('IPC 契约', () => {
  const fe = frontendCalls();
  const be = backendCommands();

  it('前端至少调用了 40 个命令（防止正则失效导致测试空转）', () => {
    expect(fe.length).toBeGreaterThan(40);
  });

  it('后端至少注册了 40 个命令', () => {
    expect(be.length).toBeGreaterThan(40);
  });

  it('前端调用的每个命令后端都注册了', () => {
    const missing = fe.map((c) => c.cmd).filter((c) => !be.includes(c));
    expect(missing, `后端缺少命令: ${missing.join(', ')}`).toEqual([]);
  });

  it('后端注册的每个命令前端都有调用（无死代码）', () => {
    const used = new Set(fe.map((c) => c.cmd));
    // app_info 是给「关于」页预留的，允许暂时不用
    const allowUnused = new Set(['app_info']);
    const unused = be.filter((c) => !used.has(c) && !allowUnused.has(c));
    expect(unused, `前端未使用: ${unused.join(', ')}`).toEqual([]);
  });

  it('前端传的参数名后端签名里都有（camelCase ↔ snake_case）', () => {
    const problems: string[] = [];
    for (const { cmd, keys } of fe) {
      if (!keys.length) continue;
      const params = backendParams(cmd);
      if (!params.length) continue; // 无参命令
      const snake = new Set(params);
      for (const k of keys) {
        if (snake.has(k) || snake.has(camel(k))) continue;
        // 前端偶尔会传 camelCase，后端 serde 会转，这里两种都接受
        const asSnake = k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
        if (snake.has(asSnake)) continue;
        problems.push(`${cmd}: 前端传 "${k}"，后端参数是 [${params.join(', ')}]`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});

describe('后端命令签名', () => {
  it('所有命令都返回 Result（不会 panic 到前端）', () => {
    const src = readFileSync(CMD_RS, 'utf8');
    const fns = [...src.matchAll(/pub (?:async )?fn ([a-z_]+)\(/g)].map((m) => m[1]);
    const bad: string[] = [];
    for (const f of fns) {
      const idx = src.indexOf(`pub async fn ${f}(`);
      const idx2 = src.indexOf(`pub fn ${f}(`);
      const start = idx >= 0 ? idx : idx2;
      if (start < 0) continue;
      const sig = src.slice(start, src.indexOf('{', start));
      // 允许返回 Vec<T> / String 的纯计算命令（如 task_list / format_sql），
      // 其余一律要求 Result，保证错误能传到前端而不是 panic
      if (
        !sig.includes('-> Result') &&
        !sig.includes('-> Vec<') &&
        !sig.includes('-> String')
      ) {
        bad.push(f);
      }
    }
    expect(bad, `这些命令没有返回 Result: ${bad.join(', ')}`).toEqual([]);
  });
});

describe('前端 api 层', () => {
  it('api.ts 里没有遗留的 console.log', () => {
    const src = readFileSync(API_TS, 'utf8');
    expect(src.includes('console.log')).toBe(false);
  });

  it('所有组件文件都不含调试钩子', () => {
    const dir = join(ROOT, 'src', 'components');
    const bad: string[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.tsx') && !f.endsWith('.ts')) continue;
      const src = readFileSync(join(dir, f), 'utf8');
      if (/AUTO_(DEMO|SHOT|OPEN|CHART|PICK|FILL|PLAN|RUN|SELECT|THEME)/.test(src)) bad.push(f);
    }
    expect(bad, `残留调试钩子: ${bad.join(', ')}`).toEqual([]);
  });
});
