import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

/**
 * Darcula 配色（对齐 Navicat 17 深色主题 / IntelliJ Darcula）。
 *
 * 不用 @codemirror/theme-one-dark：它的背景 #282c34 和强调色系跟
 * Navicat 的 #2b2b2b + #cc7832 差得比较远，放在一起会显得「两套皮肤」。
 */
export const darculaTheme = EditorView.theme(
  {
    '&': {
      color: '#a9b7c6',
      backgroundColor: '#2b2b2b',
      fontSize: '12.5px',
    },
    '.cm-content': {
      caretColor: '#bbbbbb',
      fontFamily:
        "ui-monospace, 'SF Mono', 'Cascadia Mono', 'JetBrains Mono', Consolas, 'DejaVu Sans Mono', monospace",
    },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#bbbbbb' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
      { backgroundColor: '#214283' },
    '.cm-activeLine': { backgroundColor: '#323232' },
    '.cm-gutters': {
      backgroundColor: '#2b2b2b',
      color: '#606366',
      border: 'none',
      borderRight: '1px solid #3a3a3a',
    },
    '.cm-activeLineGutter': { backgroundColor: '#323232', color: '#a1a1a1' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 6px' },
    '.cm-foldPlaceholder': {
      backgroundColor: 'transparent',
      border: 'none',
      color: '#888',
    },
    '.cm-tooltip': {
      border: '1px solid #4a4a4a',
      backgroundColor: '#3c3f41',
      color: '#bbbbbb',
    },
    '.cm-tooltip .cm-tooltip-arrow:before': {
      borderTopColor: '#4a4a4a',
      borderBottomColor: '#4a4a4a',
    },
    '.cm-tooltip .cm-tooltip-arrow:after': {
      borderTopColor: '#3c3f41',
      borderBottomColor: '#3c3f41',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: '#2f65ca',
      color: '#ffffff',
    },
    '.cm-panels': { backgroundColor: '#313335', color: '#bbbbbb' },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid #4a4a4a' },
    '.cm-searchMatch': { backgroundColor: '#3a5f8a', outline: '1px solid #4a88c7' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#2f65ca' },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: '#3a5f8a',
      outline: '1px solid #4a88c7',
    },
    '.cm-selectionMatch': { backgroundColor: '#3a4a5a' },
  },
  { dark: true },
);

/** Darcula 语法着色 */
export const darculaHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: '#cc7832', fontWeight: 'bold' },
  { tag: [t.string, t.special(t.string)], color: '#6a8759' },
  { tag: [t.number, t.bool, t.null], color: '#6897bb' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#808080', fontStyle: 'italic' },
  { tag: [t.variableName, t.propertyName], color: '#a9b7c6' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#ffc66d' },
  { tag: [t.typeName, t.className, t.namespace], color: '#a9b7c6' },
  { tag: [t.operator, t.punctuation, t.separator], color: '#a9b7c6' },
  { tag: [t.bracket, t.paren, t.squareBracket, t.brace], color: '#a9b7c6' },
  { tag: [t.definition(t.variableName)], color: '#a9b7c6' },
  { tag: t.invalid, color: '#f14c4c' },
  { tag: t.meta, color: '#bbb529' },
]);

/** 浅色主题（Navicat 17 Light） */
export const lightTheme = EditorView.theme(
  {
    '&': { color: '#1f1f1f', backgroundColor: '#ffffff', fontSize: '12.5px' },
    '.cm-content': {
      caretColor: '#1f1f1f',
      fontFamily:
        "ui-monospace, 'SF Mono', 'Cascadia Mono', 'JetBrains Mono', Consolas, 'DejaVu Sans Mono', monospace",
    },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#1f1f1f' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
      { backgroundColor: '#cce4f7' },
    '.cm-activeLine': { backgroundColor: '#f5f7fa' },
    '.cm-gutters': {
      backgroundColor: '#ffffff',
      color: '#9a9a9a',
      border: 'none',
      borderRight: '1px solid #e4e4e4',
    },
    '.cm-activeLineGutter': { backgroundColor: '#f5f7fa', color: '#555' },
    '.cm-tooltip': {
      border: '1px solid #c8c8c8',
      backgroundColor: '#ffffff',
      color: '#1f1f1f',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: '#2f65ca',
      color: '#ffffff',
    },
    '.cm-panels': { backgroundColor: '#f0f0f0', color: '#1f1f1f' },
    '.cm-searchMatch': { backgroundColor: '#ffe9a8', outline: '1px solid #d7ba7d' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#ffd54f' },
  },
  { dark: false },
);

export const lightHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: '#0033b3', fontWeight: 'bold' },
  { tag: [t.string, t.special(t.string)], color: '#067d17' },
  { tag: [t.number, t.bool, t.null], color: '#1750eb' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#8c8c8c', fontStyle: 'italic' },
  { tag: [t.variableName, t.propertyName], color: '#1f1f1f' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#7a3e9d' },
  { tag: [t.typeName, t.className, t.namespace], color: '#1f1f1f' },
  { tag: [t.operator, t.punctuation, t.separator], color: '#1f1f1f' },
  { tag: t.invalid, color: '#c42b1c' },
  { tag: t.meta, color: '#9a6700' },
]);

/** 深色 / 浅色主题扩展（含语法着色） */
export const darkExt = [darculaTheme, syntaxHighlighting(darculaHighlight)];
export const lightExt = [lightTheme, syntaxHighlighting(lightHighlight)];
