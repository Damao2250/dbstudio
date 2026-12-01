import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // store 用到 localStorage，组件渲染需要 DOM
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // 组件测试里 console.error 会被断言捕获，不需要重复打印
    silent: false,
  },
});
