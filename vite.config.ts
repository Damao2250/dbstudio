import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
// NOTE: 1420/1421 are the Tauri defaults, but on Windows those ports often fall
// inside a range reserved by Hyper-V/WinNAT (`netsh interface ipv4 show
// excludedportrange protocol=tcp`), which makes Vite fail with
// `EACCES: permission denied ::1:1420`. Keep the dev port outside those ranges.
const DEV_PORT = 1520;
const HMR_PORT = 1521;

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react()],

  // 强制 production 构建用 React 生产版。
  //
  // 机器上如果存在全局环境变量 NODE_ENV=development（很常见，某些工具会设），
  // Vite 会按 development 打包 react-dom，产物从 ~400KB 涨到 1.5MB，
  // 还带一堆运行时检查（"Each child in a list should have a unique key" 之类）。
  // 这里显式钉死，不依赖外部环境。
  define:
    mode === 'production'
      ? { 'process.env.NODE_ENV': JSON.stringify('production') }
      : {},

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: DEV_PORT,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: HMR_PORT,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
