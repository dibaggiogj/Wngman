import { existsSync } from "node:fs";
import { defineConfig, devices, webkit } from "@playwright/test";

const isCi = Boolean(process.env.CI);
let hasWebkitBinary = false;
try {
  hasWebkitBinary = existsSync(webkit.executablePath());
} catch {
  hasWebkitBinary = false;
}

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
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 834, height: 1194 },
        hasTouch: true,
        isMobile: true
      }
    },
    ...(hasWebkitBinary
      ? [
          {
            name: "ipad-pwa-webkit-smoke",
            testMatch: /queue24-dark-cockpit\.spec\.ts/,
            use: {
              ...devices["iPad Pro 11"],
              viewport: { width: 834, height: 1194 },
              hasTouch: true,
              isMobile: true
            }
          }
        ]
      : [])
  ],
  webServer: {
    command: "npx vite preview --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !isCi,
    timeout: 60_000
  }
});
