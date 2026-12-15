import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

function resolveBuildGitSha(): string {
  try {
    const raw = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return /^[0-9a-f]{7,12}$/i.test(raw) ? raw.slice(0, 7).toLowerCase() : "dev";
  } catch {
    return "dev";
  }
}

function resolveBuildAppEnv(): "prod" | "staging" {
  return process.env.APP_ENV === "production" ||
    process.env.CF_PAGES_BRANCH === "main"
    ? "prod"
    : "staging";
}

export default defineConfig({
  publicDir: "public",
  define: {
    __APP_GIT_SHA__: JSON.stringify(resolveBuildGitSha()),
    __APP_BUILD_ENV__: JSON.stringify(resolveBuildAppEnv())
  },
  resolve: {
    alias: {
      "@app": resolve(rootDir, "src/app"),
      "@pages": resolve(rootDir, "src/pages"),
      "@features": resolve(rootDir, "src/features"),
      "@entities": resolve(rootDir, "src/entities"),
      "@shared": resolve(rootDir, "src/shared")
    }
  },
  worker: {
    format: "es"
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
        ws: true
      }
    }
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 4096,
    rollupOptions: {
      output: {
        manualChunks(id): string | undefined {
          const normId = id.replace(/\\/g, "/");
          if (normId.includes("/node_modules/pdfjs-dist")) return "vendor-pdf";
          if (normId.includes("/node_modules/leaflet")) return "vendor-map";
          if (
            normId.includes("/node_modules/jsqr") ||
            normId.includes("/node_modules/fflate") ||
            normId.includes("/node_modules/zod")
          ) {
            return "vendor-qr-zip";
          }
          return undefined;
        }
      }
    }
  }
});
