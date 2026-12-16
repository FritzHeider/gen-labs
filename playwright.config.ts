import fs from "node:fs";
import { chromium, defineConfig, devices } from "@playwright/test";

const appPort = Number(process.env.E2E_APP_PORT || 3100);
const baseURL = process.env.E2E_BASE_URL || `http://127.0.0.1:${appPort}`;
const hasBundledChromium = fs.existsSync(chromium.executablePath());

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    viewport: { width: 1440, height: 1080 },
    trace: "on-first-retry",
    acceptDownloads: true,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
          ? {
              launchOptions: {
                executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
              },
            }
          : hasBundledChromium
            ? {}
            : { channel: "chrome" }),
      },
    },
  ],
  webServer: {
    command: "npx vite-node tests/support/run-e2e-servers.ts",
    url: baseURL,
    reuseExistingServer: !process.env.CI && Boolean(process.env.E2E_REUSE_SERVER),
    timeout: 180_000,
  },
});
