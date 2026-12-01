import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

/**
 * 重点不是代码风格，而是**能抓出运行时崩溃**的规则：
 *
 *  - react-hooks/rules-of-hooks：hook 写在条件返回之后 → 整棵树白屏（已踩过坑）
 *  - react-hooks/exhaustive-deps：effect 依赖漏写 → 状态不同步 / 死循环
 *  - no-unused-vars：残留调试代码
 */
export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'src-tauri/target'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // 这两条是硬性崩溃防线，必须是 error
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',

      // TS 已经能检查未定义变量，交给 tsc
      'no-undef': 'off',
      // 允许 _ 前缀表示「故意不用」
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // 项目里确实有需要 any 的 IPC 边界
      '@typescript-eslint/no-explicit-any': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['src/**/*.test.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
);
