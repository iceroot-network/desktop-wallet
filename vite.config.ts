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
  build: { target: "safari14" }
});
