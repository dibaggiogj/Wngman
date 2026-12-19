// ISO/IEC 18004 QR Alphanumeric Alphabet (45 chars)
export const QR_ALPHANUMERIC_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

const ALPHA_CHAR_TO_VAL = new Map<string, number>();
for (let i = 0; i < QR_ALPHANUMERIC_CHARSET.length; i++) {
  ALPHA_CHAR_TO_VAL.set(QR_ALPHANUMERIC_CHARSET[i]!, i);
}

export function isQrAlphanumeric(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (!ALPHA_CHAR_TO_VAL.has(text[i]!)) {
      return false;
    }
  }
  return true;
}

export function toQrAlphanumericValues(text: string): number[] | null {
  const out = new Array<number>(text.length);
  for (let i = 0; i < text.length; i++) {
    const val = ALPHA_CHAR_TO_VAL.get(text[i]!);
    if (val === undefined) return null;
    out[i] = val;
  }
  return out;
}

export type QrEncodingMode = "alphanumeric" | "byte";

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly mode: QrEncodingMode;
  readonly modules: readonly (readonly boolean[])[];
}

interface VersionSpec {
  readonly ecCodewordsPerBlock: number;
  readonly g1Blocks: number;
  readonly g1DataCw: number;
  readonly g2Blocks: number;
  readonly g2DataCw: number;
  readonly alignCoords: readonly number[];
}

// ISO/IEC 18004 Table 9 (ECC Level L) & Annex E Alignment Coordinates (Versions 1..20)
const VERSION_SPECS_L: readonly VersionSpec[] = [
  { ecCodewordsPerBlock: 7, g1Blocks: 1, g1DataCw: 19, g2Blocks: 0, g2DataCw: 0, alignCoords: [] },
  {
    ecCodewordsPerBlock: 10,
    g1Blocks: 1,
    g1DataCw: 34,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 18]
  },
  {
    ecCodewordsPerBlock: 15,
    g1Blocks: 1,
    g1DataCw: 55,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 22]
  },
  {
    ecCodewordsPerBlock: 20,
    g1Blocks: 1,
    g1DataCw: 80,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 26]
  },
  {
    ecCodewordsPerBlock: 26,
    g1Blocks: 1,
    g1DataCw: 108,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 30]
  },
  {
    ecCodewordsPerBlock: 18,
    g1Blocks: 2,
    g1DataCw: 68,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 34]
  },
  {
    ecCodewordsPerBlock: 20,
    g1Blocks: 2,
    g1DataCw: 78,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 22, 38]
  },
  {
    ecCodewordsPerBlock: 24,
    g1Blocks: 2,
    g1DataCw: 97,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 24, 42]
  },
  {
    ecCodewordsPerBlock: 30,
    g1Blocks: 2,
    g1DataCw: 116,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 26, 46]
  },
  {
    ecCodewordsPerBlock: 18,
    g1Blocks: 2,
    g1DataCw: 68,
    g2Blocks: 2,
    g2DataCw: 69,
    alignCoords: [6, 28, 50]
  },
  {
    ecCodewordsPerBlock: 20,
    g1Blocks: 4,
    g1DataCw: 81,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 30, 54]
  },
  {
    ecCodewordsPerBlock: 24,
    g1Blocks: 2,
    g1DataCw: 92,
    g2Blocks: 2,
    g2DataCw: 93,
    alignCoords: [6, 32, 58]
  },
  {
    ecCodewordsPerBlock: 26,
    g1Blocks: 4,
    g1DataCw: 107,
    g2Blocks: 0,
    g2DataCw: 0,
    alignCoords: [6, 34, 62]
  },
  {
    ecCodewordsPerBlock: 30,
    g1Blocks: 3,
    g1DataCw: 115,
    g2Blocks: 1,
    g2DataCw: 116,
    alignCoords: [6, 26, 46, 66]
  },
  {
    ecCodewordsPerBlock: 22,
    g1Blocks: 5,
    g1DataCw: 87,
    g2Blocks: 1,
    g2DataCw: 88,
    alignCoords: [6, 26, 48, 70]
  },
  {
    ecCodewordsPerBlock: 24,
    g1Blocks: 5,
    g1DataCw: 98,
    g2Blocks: 1,
    g2DataCw: 99,
    alignCoords: [6, 26, 50, 74]
  },
  {
    ecCodewordsPerBlock: 28,
    g1Blocks: 1,
    g1DataCw: 107,
    g2Blocks: 5,
    g2DataCw: 108,
    alignCoords: [6, 30, 54, 78]
  },
  {
    ecCodewordsPerBlock: 30,
    g1Blocks: 5,
    g1DataCw: 120,
    g2Blocks: 1,
    g2DataCw: 121,
    alignCoords: [6, 30, 56, 82]
  },
  {
    ecCodewordsPerBlock: 28,
    g1Blocks: 3,
    g1DataCw: 113,
    g2Blocks: 4,
    g2DataCw: 114,
    alignCoords: [6, 30, 58, 86]
  },
  {
    ecCodewordsPerBlock: 28,
    g1Blocks: 3,
    g1DataCw: 107,
    g2Blocks: 5,
    g2DataCw: 108,
    alignCoords: [6, 34, 62, 90]
  },
  {
    ecCodewordsPerBlock: 28,
    g1Blocks: 4,
    g1DataCw: 116,
    g2Blocks: 4,
    g2DataCw: 117,
    alignCoords: [6, 28, 50, 72, 94]
  },
  {
    ecCodewordsPerBlock: 28,
    g1Blocks: 2,
    g1DataCw: 111,
    g2Blocks: 7,
    g2DataCw: 112,
    alignCoords: [6, 26, 50, 74, 98]
  },
  {
    ecCodewordsPerBlock: 30,
    g1Blocks: 4,
    g1DataCw: 121,
    g2Blocks: 5,
    g2DataCw: 122,
    alignCoords: [6, 30, 54, 78, 102]
  },
  {
    ecCodewordsPerBlock: 30,
    g1Blocks: 6,
    g1DataCw: 117,
    g2Blocks: 4,
    g2DataCw: 118,
    alignCoords: [6, 28, 54, 80, 106]
  },
  {
    ecCodewordsPerBlock: 26,
    g1Blocks: 8,
    g1DataCw: 106,
    g2Blocks: 4,
    g2DataCw: 107,
    alignCoords: [6, 32, 58, 84, 110]
  },
  {
    ecCodewordsPerBlock: 28,
    g1Blocks: 10,
    g1DataCw: 114,
    g2Blocks: 2,
    g2DataCw: 115,
    alignCoords: [6, 30, 58, 86, 114]
  }
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let v = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = v;
    GF_LOG[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j]! ^ poly[j]!) & 0xff;
      next[j + 1] = (next[j + 1]! ^ gfMul(poly[j]!, root)) & 0xff;
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, degree: number): Uint8Array {
  const gen = buildRsGenerator(degree);
  const rem = new Uint8Array(degree);
  for (let i = 0; i < data.length; i++) {
    const factor = (data[i]! ^ rem[0]!) & 0xff;
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < degree; j++) {
        rem[j] = (rem[j]! ^ gfMul(gen[j + 1]!, factor)) & 0xff;
      }
    }
  }
  return rem;
}

function appendBits(out: number[], value: number, bitCount: number): void {
  for (let i = bitCount - 1; i >= 0; i--) {
    out.push((value >>> i) & 1);
  }
}

type EncodedPayloadInput =
  | { readonly mode: "alphanumeric"; readonly values: readonly number[] }
  | { readonly mode: "byte"; readonly bytes: Uint8Array };

function computeNeededPayloadBits(input: EncodedPayloadInput, version: number): number {
  if (input.mode === "alphanumeric") {
    const countBits = version <= 9 ? 9 : 11;
    const len = input.values.length;
    const dataBits = Math.floor(len / 2) * 11 + (len % 2 === 1 ? 6 : 0);
    return 4 + countBits + dataBits;
  }
  const countBits = version <= 9 ? 8 : 16;
  return 4 + countBits + input.bytes.length * 8;
}

function selectVersion(
  input: EncodedPayloadInput,
  maxVersion = VERSION_SPECS_L.length
): {
  readonly version: number;
  readonly spec: VersionSpec;
  readonly totalDataCw: number;
} {
  const cap = Math.min(VERSION_SPECS_L.length, Math.max(1, maxVersion));
  for (let idx = 0; idx < cap; idx++) {
    const version = idx + 1;
    // Skip Version 23: jsQR@1.4.0 has an upstream typo in V23 alignmentPatternCenters
    // ([6,30,54,74,102] vs ISO 18004 [6,30,54,78,102]); promoting V23 -> V24 keeps 100%
    // compatibility across both native OS BarcodeDetector and bundled jsQR photo/video fallback.
    if (version === 23) continue;
    const spec = VERSION_SPECS_L[idx]!;
    const totalDataCw = spec.g1Blocks * spec.g1DataCw + spec.g2Blocks * spec.g2DataCw;
    const neededBits = computeNeededPayloadBits(input, version);
    if (neededBits <= totalDataCw * 8) {
      return { version, spec, totalDataCw };
    }
  }
  throw new Error("PAYLOAD TOO LARGE FOR QR CODE");
}

function buildInterleavedCodewords(
  input: EncodedPayloadInput,
  version: number,
  spec: VersionSpec,
  totalDataCw: number
): Uint8Array {
  const bits: number[] = [];
  if (input.mode === "alphanumeric") {
    const vals = input.values;
    appendBits(bits, 0b0010, 4);
    appendBits(bits, vals.length, version <= 9 ? 9 : 11);
    for (let i = 0; i + 1 < vals.length; i += 2) {
      appendBits(bits, vals[i]! * 45 + vals[i + 1]!, 11);
    }
    if (vals.length % 2 === 1) {
      appendBits(bits, vals[vals.length - 1]!, 6);
    }
  } else {
    appendBits(bits, 0b0100, 4);
    appendBits(bits, input.bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < input.bytes.length; i++) {
      appendBits(bits, input.bytes[i]!, 8);
    }
  }

  const capacityBits = totalDataCw * 8;
  const termCount = Math.min(4, capacityBits - bits.length);
  appendBits(bits, 0, termCount);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataCw = new Uint8Array(totalDataCw);
  const writtenBytes = bits.length / 8;
  for (let i = 0; i < writtenBytes; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | bits[i * 8 + j]!;
    }
    dataCw[i] = b;
  }
  for (let i = writtenBytes; i < totalDataCw; i++) {
    dataCw[i] = (i - writtenBytes) % 2 === 0 ? 0xec : 0x11;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let b = 0; b < spec.g1Blocks; b++) {
    const slice = dataCw.slice(offset, offset + spec.g1DataCw);
    offset += spec.g1DataCw;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, spec.ecCodewordsPerBlock));
  }
  for (let b = 0; b < spec.g2Blocks; b++) {
    const slice = dataCw.slice(offset, offset + spec.g2DataCw);
    offset += spec.g2DataCw;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, spec.ecCodewordsPerBlock));
  }

  const totalBlocks = spec.g1Blocks + spec.g2Blocks;
  const maxDataLen = Math.max(spec.g1DataCw, spec.g2DataCw);
  const out = new Uint8Array(totalDataCw + totalBlocks * spec.ecCodewordsPerBlock);
  let ptr = 0;

  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < totalBlocks; b++) {
      const blk = dataBlocks[b]!;
      if (i < blk.length) {
        out[ptr++] = blk[i]!;
      }
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (let b = 0; b < totalBlocks; b++) {
      out[ptr++] = ecBlocks[b]![i]!;
    }
  }

  return out;
}

function drawFormatBits(
  modules: boolean[][],
  isFunc: boolean[][],
  size: number,
  mask: number
): void {
  // ECC Level L indicator = 01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bitAt = (i: number): boolean => ((bits >>> i) & 1) === 1;

  const setFn = (r: number, c: number, dark: boolean): void => {
    modules[r]![c] = dark;
    isFunc[r]![c] = true;
  };

  for (let i = 0; i <= 5; i++) setFn(i, 8, bitAt(i));
  setFn(7, 8, bitAt(6));
  setFn(8, 8, bitAt(7));
  setFn(8, 7, bitAt(8));
  for (let i = 9; i <= 14; i++) setFn(8, 14 - i, bitAt(i));

  for (let i = 0; i <= 7; i++) setFn(8, size - 1 - i, bitAt(i));
  for (let i = 8; i <= 14; i++) setFn(size - 15 + i, 8, bitAt(i));
  setFn(size - 8, 8, true);
}

function drawFunctionPatterns(
  version: number,
  spec: VersionSpec,
  size: number
): { readonly modules: boolean[][]; readonly isFunc: boolean[][] } {
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFn = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r]![c] = dark;
    isFunc[r]![c] = true;
  };

  const drawFinder = (centerR: number, centerC: number): void => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(centerR + dy, centerC + dx, dist !== 2 && dist !== 4);
      }
    }
  };

  drawFinder(3, 3);
  drawFinder(3, size - 4);
  drawFinder(size - 4, 3);

  for (let i = 0; i < size; i++) {
    if (!isFunc[6]![i]) setFn(6, i, i % 2 === 0);
    if (!isFunc[i]![6]) setFn(i, 6, i % 2 === 0);
  }

  const coords = spec.alignCoords;
  const maxIdx = coords.length - 1;
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === maxIdx) || (i === maxIdx && j === 0)) {
        continue;
      }
      const cr = coords[i]!;
      const cc = coords[j]!;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFn(cr + dy, cc + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Reserve format strips prior to zigzag codeword placement
  drawFormatBits(modules, isFunc, size, 0);

  if (version >= 7) {
    let rem = version << 12;
    for (let i = 17; i >= 12; i--) {
      if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    const vBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  return { modules, isFunc };
}

function shouldInvertForMask(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function scorePenalty(modules: readonly (readonly boolean[])[], size: number): number {
  let penalty = 0;

  for (let r = 0; r < size; r++) {
    let runColor = modules[r]![0]!;
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r]![c] === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = modules[r]![c]!;
        runLen = 1;
      }
    }
  }

  for (let c = 0; c < size; c++) {
    let runColor = modules[0]![c]!;
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r]![c] === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = modules[r]![c]!;
        runLen = 1;
      }
    }
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r]![c]!;
      if (v === modules[r]![c + 1] && v === modules[r + 1]![c] && v === modules[r + 1]![c + 1]) {
        penalty += 3;
      }
    }
  }

  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r]![c]) darkCount += 1;
    }
  }
  const total = size * size;
  const k = Math.ceil((Math.abs(darkCount * 20 - total * 10) + total - 1) / total) - 1;
  penalty += Math.max(0, k) * 10;

  return penalty;
}

export function getQrAlphanumericMaxChars(version: number): number {
  const spec = VERSION_SPECS_L[version - 1];
  if (!spec) return 0;
  const totalDataCw = spec.g1Blocks * spec.g1DataCw + spec.g2Blocks * spec.g2DataCw;
  const countBits = version <= 9 ? 9 : 11;
  const availBits = totalDataCw * 8 - 4 - countBits;
  const pairs = Math.floor(availBits / 11);
  const rem = availBits - pairs * 11;
  return pairs * 2 + (rem >= 6 ? 1 : 0);
}

export function encodeQrMatrix(
  text: string,
  options: { readonly forceMode?: QrEncodingMode; readonly maxVersion?: number } = {}
): QrMatrix {
  const alphaVals = options.forceMode === "byte" ? null : toQrAlphanumericValues(text);
  if (options.forceMode === "alphanumeric" && !alphaVals) {
    throw new Error("NON_ALPHANUMERIC_QR_TEXT");
  }
  const input: EncodedPayloadInput = alphaVals
    ? { mode: "alphanumeric", values: alphaVals }
    : { mode: "byte", bytes: new TextEncoder().encode(text) };

  const { version, spec, totalDataCw } = selectVersion(input, options.maxVersion);
  const size = 17 + version * 4;
  const codewords = buildInterleavedCodewords(input, version, spec, totalDataCw);

  const base = drawFunctionPatterns(version, spec, size);

  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!base.isFunc[r]![c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx += 1;
          }
          base.modules[r]![c] = dark;
        }
      }
    }
  }

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules: boolean[][] = base.modules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.modules.map((row) => [...row]);
    const isFuncCopy = base.isFunc.map((row) => [...row]);

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFuncCopy[r]![c] && shouldInvertForMask(mask, r, c)) {
          candidate[r]![c] = !candidate[r]![c]!;
        }
      }
    }
    drawFormatBits(candidate, isFuncCopy, size, mask);

    const score = scorePenalty(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  void bestMask;
  return { version, size, mode: input.mode, modules: bestModules };
}

export function renderQrToCanvas(
  text: string,
  canvas: HTMLCanvasElement,
  targetSizePx = 320
): QrMatrix {
  const matrix = encodeQrMatrix(text);
  const quietZone = 4;
  const totalModules = matrix.size + quietZone * 2;
  const scale = Math.max(4, Math.floor(targetSizePx / totalModules));
  const pixelDim = totalModules * scale;

  canvas.width = pixelDim;
  canvas.height = pixelDim;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("CANVAS_2D_UNAVAILABLE");
  }

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, pixelDim, pixelDim);

  ctx.fillStyle = "#000000";
  for (let r = 0; r < matrix.size; r++) {
    const row = matrix.modules[r]!;
    for (let c = 0; c < matrix.size; c++) {
      if (row[c]) {
        ctx.fillRect((c + quietZone) * scale, (r + quietZone) * scale, scale, scale);
      }
    }
  }

  return matrix;
}
