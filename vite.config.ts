import react from "@vitejs/plugin-react";
import process from "node:process";
import { defineConfig } from "vitest/config";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
// The wasm core (src/wasm/pkg, from `pnpm wasm`) is loaded by wasm-bindgen's
// `--target web` init through `new URL(..., import.meta.url)`, which Vite
// bundles natively: no wasm plugin needed.
// `parity.html` (T3 parity page) is only served by the dev server; the build
// input is index.html alone, so it never ships in the app.
export default defineConfig(() => ({
  plugins: [react()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri` and Rust build output
      ignored: ["**/src-tauri/**", "**/target/**"],
    },
  },

  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
}));
