import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const isWindows = process.platform === "win32";

export default defineConfig({
  resolve: {
    alias: {
      "@app": resolve(rootDir, "src/app"),
      "@pages": resolve(rootDir, "src/pages"),
      "@features": resolve(rootDir, "src/features"),
      "@entities": resolve(rootDir, "src/entities"),
      "@shared": resolve(rootDir, "src/shared")
    }
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "client",
          environment: "jsdom",
          globals: false,
          setupFiles: ["./src/shared/test/setup.ts"],
          include: ["src/**/*.test.ts"],
          exclude: ["node_modules", "dist", "e2e"],
          restoreMocks: true,
          clearMocks: true
        }
      },
      {
        test: {
          name: "worker-node-sqlite",
          environment: "node",
          globals: false,
          include: ["worker/**/*.test.ts"],
          exclude: ["node_modules", "dist", "e2e", "worker/__tests__/workerd/**"],
          restoreMocks: true,
          clearMocks: true
        }
      },
      {
        plugins: [
          cloudflareTest({
            remoteBindings: false,
            wrangler: {
              configPath: "./wrangler.toml"
            },
            miniflare: {
              bindings: {
                APP_ENV: "staging",
                JWT_SECRET: "downlock_workerd_test_jwt_secret_synthetic_v1",
                ADMIN_JWT_SECRET: "downlock_workerd_test_admin_jwt_secret_synthetic_v2",
                PORTAL_JWT_SECRET: "downlock_workerd_test_portal_jwt_secret_synthetic_v3",
                SSO_ENCRYPTION_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY",
                CREW_INVITE_CODE: "RAMP-CREW-737",
                ADMIN_EMAILS: "owner@downlock.test",
                ADMIN_TOTP_SECRET: "JBSWY3DPEHPK3PXP"
              }
            }
          })
        ],
        test: {
          name: "worker-workerd",
          globals: false,
          include: ["worker/__tests__/workerd/*.test.ts"],
          exclude: ["node_modules", "dist", "e2e"],
          restoreMocks: true,
          clearMocks: true,
          ...(isWindows ? { maxWorkers: 1, fileParallelism: false } : {})
        }
      }
    ]
  }
});
