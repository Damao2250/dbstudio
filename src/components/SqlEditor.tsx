import { useEffect, useMemo, useRef } from 'react';
import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightSpecialChars,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import { search, searchKeymap, openSearchPanel } from '@codemirror/search';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  defaultHighlightStyle,

} from '@codemirror/language';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { MSSQL, MySQL, PostgreSQL, SQLite, StandardSQL, sql } from '@codemirror/lang-sql';
import { darkExt, lightExt } from '../lib/editorTheme';
import { REDIS_COMMANDS } from '../lib/redisCommands';
import { useApp } from '../store/app';
import type { DbKind } from '../lib/types';

const dialectCompartment = new Compartment();
const themeCompartment = new Compartment();
const fontCompartment = new Compartment();
const completionCompartment = new Compartment();

/** 字号单独一个 compartment：改选项时只重配字号，不重建整个编辑器 */
const fontExt = (size: number) =>
  EditorView.theme({
    '&': { height: '100%', fontSize: `${size}px` },
    '.cm-scroller': {
      fontFamily: 'var(--font-mono)',
      lineHeight: '1.55',
    },
  });

export interface SqlEditorHandle {
  /** 用格式化后的文本替换整个文档（保留撤销历史） */
  replaceAll: (text: string) => void;
  /** 在光标 / 选区处插入文本 */
  insertText: (text: string) => void;
  /** 打开查找面板 */
  find: () => void;
  /** 取当前选区或全文 */
  getSelectionOrAll: () => string;
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  onRun: (sql: string) => void;
  kind: DbKind;
  handleRef?: React.MutableRefObject<SqlEditorHandle | null>;
  /** 表名 -> 列名，用于自动补全 */
  schema?: Record<string, string[]>;
  /** 深色 / 浅色 */
  dark?: boolean;
}

/** Redis 命令补全：输入字母或 Ctrl+Space 时给出命令清单。 */
function redisCompletion(ctx: CompletionContext): CompletionResult | null {
  const word = ctx.matchBefore(/[A-Za-z]*/);
  if (!word || (word.from === word.to && !ctx.explicit)) return null;
  return {
    from: word.from,
    options: REDIS_COMMANDS.map((c) => ({
      label: c.label,
      detail: c.detail,
      apply: c.apply,
      type: 'keyword',
    })),
  };
}

/**
 * SQL 列名补全。
 *
 * lang-sql 自带的 `sql({ schema })` 表名补全能用（`FROM demo` → `demo_orders`），
 * 但列名补全实测不触发（`WHERE cust` 什么都不提示），所以这里自己实现。
 *
 * 策略：
 *  - 从光标前的 SQL 里找 FROM / JOIN 后面的表名
 *  - 在 SELECT / WHERE / AND / OR / ON / SET / BY / HAVING / 逗号 之后提示列名
 *  - 找到了表就只提示该表的列，没找到（如 `SELECT |`）就提示所有表的列
 *
 * 表名补全不在这里做 —— lang-sql 已经处理得很好，重复提供会出现两个同名候选。
 */
function makeColumnCompletion(getSchema: () => Record<string, string[]> | undefined) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const sc = getSchema();
    if (!sc || Object.keys(sc).length === 0) return null;
    const word = ctx.matchBefore(/[\w$`]*/);
    if (!word) return null;
    if (word.from === word.to && !ctx.explicit) return null;

    const before = ctx.state.sliceDoc(0, word.from);
    // 只在需要列名的位置提示
    if (!/(?:\bSELECT|\bWHERE|\bAND|\bOR|\bON|\bSET|\bBY|\bHAVING|,)\s*[\w`]*$/i.test(before)) {
      return null;
    }

    // 从 FROM / JOIN 子句里收集表名（大小写不敏感匹配 schema 的 key）
    const lowerMap = new Map(Object.keys(sc).map((k) => [k.toLowerCase(), k]));
    const tables: string[] = [];
    const re = /\b(?:FROM|JOIN)\s+[`"[]?([\w$]+)[`"\]]?/gi;
    for (let m = re.exec(before); m; m = re.exec(before)) {
      const real = lowerMap.get(m[1].toLowerCase());
      if (real && !tables.includes(real)) tables.push(real);
    }

    const sources = tables.length > 0 ? tables : Object.keys(sc);
    const seen = new Set<string>();
    const options: Completion[] = [];
    for (const t of sources) {
      for (const c of sc[t] ?? []) {
        if (seen.has(c)) continue;
        seen.add(c);
        options.push({ label: c, type: 'property', detail: t });
      }
    }
    return options.length > 0 ? { from: word.from, options } : null;
  };
}

export function SqlEditor({ value, onChange, onRun, kind, schema, dark = true, handleRef }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const runRef = useRef(onRun);
  const changeRef = useRef(onChange);
  runRef.current = onRun;
  changeRef.current = onChange;
  // 补全源要读最新的 schema，但不能把 schema 放进 extensions 依赖
  // （否则每次 schema 更新都会重建编辑器，光标和撤销历史全丢）
  const schemaRef = useRef(schema);
  schemaRef.current = schema;
  const columnCompletion = useMemo(
    () => makeColumnCompletion(() => schemaRef.current),
    [],
  );

  useEffect(() => {
    if (!hostRef.current) return;

    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers({
            domEventHandlers: {
              // 点行号 = 选中整行（Navicat / 大多数 SQL 编辑器的习惯），
              // Shift+点 = 从当前光标扩选到这一行。
              // 没有这个，用户想「选中一行只执行这一行」时无从下手。
              mousedown(view, line, event) {
                const shift = (event as MouseEvent).shiftKey === true;
                const anchor = shift ? view.state.selection.main.anchor : line.from;
                const head = shift
                  ? line.from < anchor
                    ? line.from
                    : line.to
                  : line.to;
                view.dispatch({ selection: { anchor, head } });
                view.focus();
                return true;
              },
            },
          }),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          bracketMatching(),
          closeBrackets(),
          completionCompartment.of(
            autocompletion({ override: kind === 'redis' ? [redisCompletion] : undefined }),
          ),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          search({ top: true }),
          // CodeMirror 的查找/替换面板默认是英文，这里本地化。
          // 键名必须和 @codemirror/search 里 phrase() 的字面量完全一致。
          EditorState.phrases.of({
            Find: '查找',
            Replace: '替换',
            next: '下一个',
            previous: '上一个',
            all: '全部',
            replace: '替换',
            'replace all': '全部替换',
            'match case': '区分大小写',
            'by word': '全词匹配',
            regexp: '正则表达式',
            close: '关闭',
            'current match': '当前匹配',
            'Go to line': '跳转到行',
            go: '跳转',
            'on line': '在第几行',
            'replaced $ matches': '已替换 $ 处匹配',
            'replaced match on line $': '已替换第 $ 行的匹配',
            Completions: '补全',
          }),
          keymap.of([
            {
              key: 'Mod-Enter',
              preventDefault: true,
              run: (v) => {
                const sel = v.state.selection.main;
                const text = sel.empty
                  ? v.state.doc.toString()
                  : v.state.sliceDoc(sel.from, sel.to);
                runRef.current(text);
                return true;
              },
            },
            ...searchKeymap,
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            ...foldKeymap,
            ...completionKeymap,
            indentWithTab,
          ]),
          themeCompartment.of(dark ? darkExt : lightExt),
          fontCompartment.of(fontExt(useApp.getState().settings.editorFontSize)),
          dialectCompartment.of(sql({ dialect: MySQL })),
          // SELECT 后（还没 FROM）的列名补全
          EditorState.languageData.of(() => [{ autocomplete: columnCompletion }]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) changeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 外部值变化（如从历史记录载入）时同步到编辑器
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({ changes: { from: 0, to: cur.length, insert: value } });
    }
  }, [value]);

  // 暴露命令给父组件
  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      replaceAll: (text: string) => {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
        });
        view.focus();
      },
      insertText: (text: string) => {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch(view.state.replaceSelection(text));
        view.focus();
      },
      find: () => {
        const view = viewRef.current;
        if (!view) return;
        view.focus();
        openSearchPanel(view);
      },
      getSelectionOrAll: () => {
        const view = viewRef.current;
        if (!view) return '';
        const sel = view.state.selection.main;
        return sel.empty
          ? view.state.doc.toString()
          : view.state.sliceDoc(sel.from, sel.to);
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);

  // 主题切换
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: themeCompartment.reconfigure(dark ? darkExt : lightExt) });
  }, [dark]);

  // 字号跟着「工具 → 选项」走，不重建编辑器（保住撤销历史）
  const editorFontSize = useApp((s) => s.settings.editorFontSize);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: fontCompartment.reconfigure(fontExt(editorFontSize)) });
  }, [editorFontSize]);

  // 自动补全开关（工具 → 选项 → 代码补全）
  const autoComplete = useApp((s) => s.settings.autoComplete);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: completionCompartment.reconfigure(
        autoComplete
          ? autocompletion({ override: kind === 'redis' ? [redisCompletion] : undefined })
          : [],
      ),
    });
  }, [autoComplete, kind]);

  // 方言 / schema 变化时重建 SQL 扩展（补全数据源）
  const schemaKey = useMemo(() => JSON.stringify(schema ?? {}), [schema]);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const dialect =
      kind === 'postgres' || kind === 'gauss'
        ? PostgreSQL
        : kind === 'sqlite'
          ? SQLite
          : kind === 'sqlserver'
            ? MSSQL
            : kind === 'redis' ||
                kind === 'mongodb' ||
                kind === 'oracle' ||
                kind === 'snowflake' ||
                kind === 'dm'
              ? StandardSQL
              : MySQL;
    const parsed = schemaKey && schemaKey !== '{}' ? JSON.parse(schemaKey) : undefined;
    view.dispatch({
      effects: dialectCompartment.reconfigure(
        sql({ dialect, schema: parsed, upperCaseKeywords: true }),
      ),
    });
  }, [kind, schemaKey]);

  return <div className="editor-host" ref={hostRef} />;
}
