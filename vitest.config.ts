import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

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
    environment: "jsdom",
    globals: false,
    setupFiles: ["./src/shared/test/setup.ts"],
    include: ["src/**/*.test.ts", "worker/**/*.test.ts"],
    exclude: ["node_modules", "dist", "e2e"],
    restoreMocks: true,
    clearMocks: true
  }
});
