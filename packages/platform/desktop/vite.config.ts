import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

// dev 端口 5199（避开 OrbStack 占用的 5173/5174 等）；devUrl 与 tauri.conf.json 对应。
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // 共用界面契约包（packages/ui），桌面与移动端共享。
      "@ui": fileURLToPath(new URL("../../ui/src/index.ts", import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    host: true,
    port: 5199,
    strictPort: false,
  },
  build: {
    outDir: "dist",
    target: "es2022",
    emptyOutDir: true,
  },
});
