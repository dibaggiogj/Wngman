import { defineConfig, devices } from "@playwright/test";

const isCi = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: isCi,
  retries: isCi ? 1 : 0,
  workers: isCi ? 2 : undefined,
  reporter: isCi ? "github" : "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "on-first-retry"
  },
  projects: [
    {
      name: "ipad-pwa-chromium",
      testIgnore: /webkit-ipad-smoke\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 834, height: 1194 },
        hasTouch: true,
        isMobile: true
      }
    },
    {
      name: "ipad-pwa-webkit-smoke",
      testMatch: /webkit-ipad-smoke\.spec\.ts/,
      use: {
        ...devices["iPad Pro 11"],
        browserName: "webkit",
        viewport: { width: 834, height: 1194 },
        hasTouch: true,
        isMobile: true
      }
    }
  ],
  webServer: {
    command: "npx vite preview --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !isCi,
    timeout: 60_000
  }
});
