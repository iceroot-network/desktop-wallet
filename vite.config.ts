/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Pre-bundling would separate the SDK's JavaScript from its `.wasm` file and break the URL
  // `init()` loads it from.
  optimizeDeps: { exclude: ["@iceroot-network/sdk"] },
  clearScreen: false,
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  // The oldest WebKit the desktop wallet supports (macOS 11).
  build: { target: "safari14" },
  // Tests load the send flow's stylesheet to check how it shows addresses, and the profile flows' and
  // the website link's to check how the consent links look; every other stylesheet stays empty in
  // test runs.
  test: { css: { include: [/wallet-flows\.css$/, /profile-flows\.css$/, /website-link\.css$/] } }
});
