import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const VENDOR_DIR = join(PUBLIC_DIR, "vendor");
const OCR_DIR = join(PUBLIC_DIR, "ocr");
const FAA_DIR = join(PUBLIC_DIR, "faa");

const LEGACY_GRAPHICS = ["logo-dark.jpg", "logo-light.jpg", "b737-divider.png"];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/**
 * Generates a crisp dark (#0b111a) + amber (#f59e0b) Wngman "W" monogram PNG
 * inside the 80% maskable safe zone with zero external native dependencies.
 */
function buildMonogramPng(size) {
  const stride = 1 + size * 3;
  const raw = Buffer.alloc(size * stride);

  const wPts = [
    [0.24, 0.33, 0.36, 0.69],
    [0.36, 0.69, 0.50, 0.45],
    [0.50, 0.45, 0.64, 0.69],
    [0.64, 0.69, 0.76, 0.33]
  ];
  const strokeHalf = size * 0.042;
  const wingHalf = size * 0.018;

  for (let y = 0; y < size; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    const ny = (y + 0.5) / size;

    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      let r = 11;
      let g = 17;
      let b = 26;

      // Subtle inner badge frame (#151f2e fill, #2a3a52 border)
      const inBox = nx >= 0.12 && nx <= 0.88 && ny >= 0.12 && ny <= 0.88;
      const onBorder =
        inBox && (nx < 0.14 || nx > 0.86 || ny < 0.14 || ny > 0.86);

      if (inBox) {
        r = 21;
        g = 31;
        b = 46;
      }
      if (onBorder) {
        r = 42;
        g = 58;
        b = 82;
      }

      // Top amber horizon bar
      const dBar = distToSegment(x, y, size * 0.28, size * 0.24, size * 0.72, size * 0.24);
      if (dBar <= wingHalf) {
        r = 245;
        g = 158;
        b = 11;
      }

      // Bold amber "W" monogram
      for (const [ax, ay, bx, by] of wPts) {
        const d = distToSegment(x, y, ax * size, ay * size, bx * size, by * size);
        if (d <= strokeHalf) {
          r = 245;
          g = 158;
          b = 11;
          break;
        }
      }

      const pxOff = rowOff + 1 + x * 3;
      raw[pxOff] = r;
      raw[pxOff + 1] = g;
      raw[pxOff + 2] = b;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0))
  ]);
}

function stageRootGraphics() {
  for (const name of LEGACY_GRAPHICS) {
    const rootFile = join(ROOT, name);
    const pubFile = join(PUBLIC_DIR, name);
    if (existsSync(rootFile) && !existsSync(pubFile)) {
      copyFileSync(rootFile, pubFile);
      console.log(`Staged ${name} -> public/${name}`);
    } else if (!existsSync(pubFile)) {
      // Fallback placeholder only for clean CI sandboxes missing binary graphic
      writeFileSync(pubFile, buildMonogramPng(96));
      console.log(`Generated CI placeholder graphic -> public/${name}`);
    }
  }
}

function ensureAppIcons() {
  const targets = [
    { file: "apple-touch-icon.png", size: 180 },
    { file: "icon-192.png", size: 192 },
    { file: "icon-512.png", size: 512 },
    { file: "icon-512-maskable.png", size: 512 }
  ];
  for (const t of targets) {
    const dest = join(PUBLIC_DIR, t.file);
    if (!existsSync(dest)) {
      writeFileSync(dest, buildMonogramPng(t.size));
      console.log(`Generated placeholder icon -> public/${t.file}`);
    }
  }
}

function stageVendorRuntime() {
  const vendorCopies = [
    {
      src: join(ROOT, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"),
      dest: join(VENDOR_DIR, "pdf.worker.min.mjs")
    },
    {
      src: join(ROOT, "node_modules/leaflet/dist/leaflet.css"),
      dest: join(VENDOR_DIR, "leaflet.css")
    }
  ];

  for (const item of vendorCopies) {
    if (existsSync(item.src)) {
      copyFileSync(item.src, item.dest);
    }
  }
}

function stageOcrRuntime() {
  const ocrCopies = [
    {
      src: join(ROOT, "node_modules/tesseract.js/dist/worker.min.js"),
      dest: join(OCR_DIR, "worker.min.js")
    },
    {
      src: join(ROOT, "node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js"),
      dest: join(OCR_DIR, "tesseract-core-relaxedsimd-lstm.wasm.js")
    },
    {
      src: join(ROOT, "node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm"),
      dest: join(OCR_DIR, "tesseract-core-relaxedsimd-lstm.wasm")
    },
    {
      src: join(ROOT, "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js"),
      dest: join(OCR_DIR, "tesseract-core-simd-lstm.wasm.js")
    },
    {
      src: join(ROOT, "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm"),
      dest: join(OCR_DIR, "tesseract-core-simd-lstm.wasm")
    },
    {
      src: join(ROOT, "node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js"),
      dest: join(OCR_DIR, "tesseract-core-lstm.wasm.js")
    },
    {
      src: join(ROOT, "node_modules/tesseract.js-core/tesseract-core-lstm.wasm"),
      dest: join(OCR_DIR, "tesseract-core-lstm.wasm")
    },
    {
      src: join(ROOT, "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"),
      dest: join(OCR_DIR, "eng.traineddata.gz")
    }
  ];

  for (const item of ocrCopies) {
    if (existsSync(item.src)) {
      copyFileSync(item.src, item.dest);
    }
  }
}

function ensureBootstrapFaaPack() {
  const packPath = join(FAA_DIR, "commercial-pack.json");
  if (!existsSync(packPath)) {
    const seed = {
      version: 1,
      generatedAt: "2026-01-01T00:00:00.000Z",
      tails: {
        N737SW: { mfr: "BOEING", model: "737-7H4", fleet: "737-700", cat: "COMMERCIAL" },
        N8712L: { mfr: "BOEING", model: "737-8H4", fleet: "737-800", cat: "COMMERCIAL" },
        N8805Q: { mfr: "BOEING", model: "737-8", fleet: "737-MAX 8", cat: "COMMERCIAL" },
        N320AB: { mfr: "AIRBUS", model: "A320-214", fleet: "A320", cat: "COMMERCIAL" },
        N175HQ: { mfr: "EMBRAER", model: "ERJ 170-200 LR", fleet: "E175", cat: "COMMERCIAL" }
      }
    };
    writeFileSync(packPath, JSON.stringify(seed, null, 2), "utf8");
    console.log("Generated bootstrap FAA pack -> public/faa/commercial-pack.json");
  }
}

mkdirSync(PUBLIC_DIR, { recursive: true });
mkdirSync(VENDOR_DIR, { recursive: true });
mkdirSync(OCR_DIR, { recursive: true });
mkdirSync(FAA_DIR, { recursive: true });

stageRootGraphics();
ensureAppIcons();
stageVendorRuntime();
stageOcrRuntime();
ensureBootstrapFaaPack();
