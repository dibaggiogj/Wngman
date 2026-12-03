export interface QrMatrix {
  readonly version: number;
  readonly size: number;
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
  { ecCodewordsPerBlock: 10, g1Blocks: 1, g1DataCw: 34, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 18] },
  { ecCodewordsPerBlock: 15, g1Blocks: 1, g1DataCw: 55, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 22] },
  { ecCodewordsPerBlock: 20, g1Blocks: 1, g1DataCw: 80, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 26] },
  { ecCodewordsPerBlock: 26, g1Blocks: 1, g1DataCw: 108, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 30] },
  { ecCodewordsPerBlock: 18, g1Blocks: 2, g1DataCw: 68, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 34] },
  { ecCodewordsPerBlock: 20, g1Blocks: 2, g1DataCw: 78, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 22, 38] },
  { ecCodewordsPerBlock: 24, g1Blocks: 2, g1DataCw: 97, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 24, 42] },
  { ecCodewordsPerBlock: 30, g1Blocks: 2, g1DataCw: 116, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 26, 46] },
  { ecCodewordsPerBlock: 18, g1Blocks: 2, g1DataCw: 68, g2Blocks: 2, g2DataCw: 69, alignCoords: [6, 28, 50] },
  { ecCodewordsPerBlock: 20, g1Blocks: 4, g1DataCw: 81, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 30, 54] },
  { ecCodewordsPerBlock: 24, g1Blocks: 2, g1DataCw: 92, g2Blocks: 2, g2DataCw: 93, alignCoords: [6, 32, 58] },
  { ecCodewordsPerBlock: 26, g1Blocks: 4, g1DataCw: 107, g2Blocks: 0, g2DataCw: 0, alignCoords: [6, 34, 62] },
  { ecCodewordsPerBlock: 30, g1Blocks: 3, g1DataCw: 115, g2Blocks: 1, g2DataCw: 116, alignCoords: [6, 26, 46, 66] },
  { ecCodewordsPerBlock: 22, g1Blocks: 5, g1DataCw: 87, g2Blocks: 1, g2DataCw: 88, alignCoords: [6, 26, 48, 70] },
  { ecCodewordsPerBlock: 24, g1Blocks: 5, g1DataCw: 98, g2Blocks: 1, g2DataCw: 99, alignCoords: [6, 26, 50, 74] },
  { ecCodewordsPerBlock: 28, g1Blocks: 1, g1DataCw: 107, g2Blocks: 5, g2DataCw: 108, alignCoords: [6, 30, 54, 78] },
  { ecCodewordsPerBlock: 30, g1Blocks: 5, g1DataCw: 120, g2Blocks: 1, g2DataCw: 121, alignCoords: [6, 30, 56, 82] },
  { ecCodewordsPerBlock: 28, g1Blocks: 3, g1DataCw: 113, g2Blocks: 4, g2DataCw: 114, alignCoords: [6, 30, 58, 86] },
  { ecCodewordsPerBlock: 28, g1Blocks: 3, g1DataCw: 107, g2Blocks: 5, g2DataCw: 108, alignCoords: [6, 34, 62, 90] }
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

function selectVersion(payloadLen: number): {
  readonly version: number;
  readonly spec: VersionSpec;
  readonly totalDataCw: number;
} {
  for (let idx = 0; idx < VERSION_SPECS_L.length; idx++) {
    const version = idx + 1;
    const spec = VERSION_SPECS_L[idx]!;
    const totalDataCw =
      spec.g1Blocks * spec.g1DataCw + spec.g2Blocks * spec.g2DataCw;
    const countBits = version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + payloadLen * 8;
    if (neededBits <= totalDataCw * 8) {
      return { version, spec, totalDataCw };
    }
  }
  throw new Error("PAYLOAD TOO LARGE FOR QR CODE");
}

function buildInterleavedCodewords(
  payloadBytes: Uint8Array,
  version: number,
  spec: VersionSpec,
  totalDataCw: number
): Uint8Array {
  const bits: number[] = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, payloadBytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < payloadBytes.length; i++) {
    appendBits(bits, payloadBytes[i]!, 8);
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
  setFn(7,
