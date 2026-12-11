import { defineConfig } from "@playwright/test";

// The devnet read run. It needs a running first devnet: E2E_RELAY is the relay address (host:port),
// E2E_INDEXER the indexer's (default: the relay's port plus one) and E2E_ADDRESS a funded address
// (public). `scripts/e2e-devnet.sh` sets them up and runs this from this folder. It serves the built app with
// `vite preview` on a loopback port and stops it again. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE to a
// system chromium when no Playwright browser is installed.
const port = Number(process.env.E2E_PORT ?? 4179);

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
    trace: "retain-on-failure",
    // Scrollbars stay drawn (the headless default hides them): the layout run checks and photographs the sidebar's own.
    launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"], ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) },
  },
  webServer: {
    command: `npx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    cwd: "..",
    timeout: 30_000,
  },
});
