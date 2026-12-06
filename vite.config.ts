import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  publicDir: "public",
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
          if (id.includes("node_modules/pdfjs-dist")) return "vendor-pdf";
          if (id.includes("node_modules/leaflet")) return "vendor-map";
          if (id.includes("node_modules/jsqr") || id.includes("node_modules/fflate")) {
            return "vendor-qr-zip";
          }
          if (
            id.includes("node_modules/tesseract.js") ||
            id.includes("node_modules/bmp-js") ||
            id.includes("node_modules/zlibjs") ||
            id.includes("node_modules/wasm-feature-detect") ||
            id.includes("node_modules/idb-keyval") ||
            id.includes("node_modules/regenerator-runtime") ||
            id.includes("node_modules/is-url")
          ) {
            return "vendor-ocr";
          }
          return undefined;
        }
      }
    }
  }
});
