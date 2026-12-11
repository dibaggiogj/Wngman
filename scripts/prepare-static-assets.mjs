import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const THIS_FILE = import.meta.url.startsWith("file:")
  ? fileURLToPath(import.meta.url)
  : "";
const ROOT = THIS_FILE ? dirname(dirname(THIS_FILE)) : process.cwd();
const PUBLIC_DIR = join(ROOT, "public");
const VENDOR_DIR = join(PUBLIC_DIR, "vendor");
const FAA_DIR = join(PUBLIC_DIR, "faa");

const LEGACY_GRAPHICS = ["logo-dark.jpg", "logo-light.jpg", "b737-divider.png"];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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

function distToDlGlyph(px, py, size) {
  const dSegments = [
    // "D" left stem + top/bottom horizontal connectors
    [0.25, 0.32, 0.25, 0.68],
    [0.25, 0.32, 0.31, 0.32],
    [0.25, 0.68, 0.31, 0.68],
    // "L" vertical stem + horizontal foot
    [0.60, 0.32, 0.60, 0.68],
    [0.60, 0.68, 0.76, 0.68]
  ];

  let minDist = Infinity;
  for (const [ax, ay, bx, by] of dSegments) {
    const d = distToSegment(px, py, ax * size, ay * size, bx * size, by * size);
    if (d < minDist) minDist = d;
  }

  // "D" right semicircle centered at (0.31, 0.50) with radius 0.18
  const arcCx = 0.31 * size;
  const arcCy = 0.50 * size;
  const arcRadius = 0.18 * size;
  if (px >= arcCx) {
    const arcDist = Math.abs(Math.hypot(px - arcCx, py - arcCy) - arcRadius);
    if (arcDist < minDist) minDist = arcDist;
  } else {
    const topJoin = Math.hypot(px - arcCx, py - (arcCy - arcRadius));
    const botJoin = Math.hypot(px - arcCx, py - (arcCy + arcRadius));
    minDist = Math.min(minDist, topJoin, botJoin);
  }

  return minDist;
}

/**
 * Generates a crisp monochrome dark (#0b111a / #151f2e) + light (#eef2f7)
 * DownLock "DL" monogram PNG inside the 80% maskable safe zone with zero
 * external native dependencies or colored/paid artwork.
 */
export function buildMonogramPng(size) {
  const stride = 1 + size * 3;
  const raw = Buffer.alloc(size * stride);
  const strokeHalf = size * 0.038;
  const aaWidth = 0.75;

  for (let y = 0; y < size; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    const py = y + 0.5;
    const ny = py / size;

    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const nx = px / size;
      let r = 11;
      let g = 17;
      let b = 26;

      // Subtle monochrome inner badge frame (#151f2e fill, #2e3b4e border)
      const inBox = nx >= 0.12 && nx <= 0.88 && ny >= 0.12 && ny <= 0.88;
      const onBorder =
        inBox && (nx < 0.14 || nx > 0.86 || ny < 0.14 || ny > 0.86);

      if (inBox) {
        r = 21;
        g = 31;
        b = 46;
      }
      if (onBorder) {
        r = 46;
        g = 59;
        b = 78;
      }

      // Bold monochrome (#eef2f7) "DL" monogram with smooth 1px edge feathering
      const dGlyph = distToDlGlyph(px, py, size);
      if (dGlyph <= strokeHalf + aaWidth) {
        const cov =
          dGlyph <= strokeHalf - aaWidth
            ? 1
            : (strokeHalf + aaWidth - dGlyph) / (2 * aaWidth);
        r = Math.round(r + (238 - r) * cov);
        g = Math.round(g + (242 - g) * cov);
        b = Math.round(b + (247 - b) * cov);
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

export function ensureAppIcons() {
  const targets = [
    { file: "apple-touch-icon.png", size: 180 },
    { file: "icon-192.png", size: 192 },
    { file: "icon-512.png", size: 512 },
    { file: "icon-512-maskable.png", size: 512 }
  ];
  for (const t of targets) {
    const dest = join(PUBLIC_DIR, t.file);
    const nextBuf = buildMonogramPng(t.size);
    const needsWrite =
      !existsSync(dest) || !readFileSync(dest).equals(nextBuf);
    if (needsWrite) {
      writeFileSync(dest, nextBuf);
      console.log(`Generated monochrome DL placeholder icon -> public/${t.file}`);
    }
  }
}

function stageVendorRuntime() {
  rmSync(join(VENDOR_DIR, "leaflet.css"), { force: true });

  const pdfWorkerSrc = join(ROOT, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs");
  const pdfWorkerDest = join(VENDOR_DIR, "pdf.worker.min.mjs");
  if (!existsSync(pdfWorkerSrc)) {
    throw new Error(
      `DownLock HUD build failed: required pdf.js worker missing at ${pdfWorkerSrc}`
    );
  }
  copyFileSync(pdfWorkerSrc, pdfWorkerDest);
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

export function runPrepareStaticAssets() {
  mkdirSync(PUBLIC_DIR, { recursive: true });
  mkdirSync(VENDOR_DIR, { recursive: true });
  mkdirSync(FAA_DIR, { recursive: true });

  stageRootGraphics();
  ensureAppIcons();
  stageVendorRuntime();
  ensureBootstrapFaaPack();
}

if (process.argv[1] && resolve(process.argv[1]) === THIS_FILE) {
  runPrepareStaticAssets();
}
