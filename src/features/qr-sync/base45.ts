// RFC 9285 Base45 & ISO/IEC 18004 QR Alphanumeric Alphabet (45 chars)
export const QR_ALPHANUMERIC_CHARSET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

const CHAR_TO_VAL = new Map<string, number>();
for (let i = 0; i < QR_ALPHANUMERIC_CHARSET.length; i++) {
  CHAR_TO_VAL.set(QR_ALPHANUMERIC_CHARSET[i]!, i);
}

export function isQrAlphanumeric(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (!CHAR_TO_VAL.has(text[i]!)) {
      return false;
    }
  }
  return true;
}

export function toQrAlphanumericValues(text: string): number[] | null {
  const out = new Array<number>(text.length);
  for (let i = 0; i < text.length; i++) {
    const val = CHAR_TO_VAL.get(text[i]!);
    if (val === undefined) return null;
    out[i] = val;
  }
  return out;
}

export function encodeBase45(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i + 1 < bytes.length) {
    const n = (bytes[i]! << 8) | bytes[i + 1]!;
    const c = n % 45;
    const rem = Math.floor(n / 45);
    const d = rem % 45;
    const e = Math.floor(rem / 45);
    out +=
      QR_ALPHANUMERIC_CHARSET[c]! +
      QR_ALPHANUMERIC_CHARSET[d]! +
      QR_ALPHANUMERIC_CHARSET[e]!;
    i += 2;
  }
  if (i < bytes.length) {
    const n = bytes[i]!;
    const c = n % 45;
    const d = Math.floor(n / 45);
    out += QR_ALPHANUMERIC_CHARSET[c]! + QR_ALPHANUMERIC_CHARSET[d]!;
  }
  return out;
}

export function decodeBase45(encoded: string): Uint8Array {
  const len = encoded.length;
  if (len % 3 === 1) {
    throw new Error("INVALID_BASE45_LENGTH");
  }

  const out: number[] = [];
  let i = 0;
  while (i + 2 < len) {
    const c = CHAR_TO_VAL.get(encoded[i]!);
    const d = CHAR_TO_VAL.get(encoded[i + 1]!);
    const e = CHAR_TO_VAL.get(encoded[i + 2]!);
    if (c === undefined || d === undefined || e === undefined) {
      throw new Error("INVALID_BASE45_CHAR");
    }
    const n = c + d * 45 + e * 2025;
    if (n > 0xffff) {
      throw new Error("INVALID_BASE45_OVERFLOW");
    }
    out.push((n >>> 8) & 0xff, n & 0xff);
    i += 3;
  }

  if (i < len) {
    const c = CHAR_TO_VAL.get(encoded[i]!);
    const d = CHAR_TO_VAL.get(encoded[i + 1]!);
    if (c === undefined || d === undefined) {
      throw new Error("INVALID_BASE45_CHAR");
    }
    const n = c + d * 45;
    if (n > 0xff) {
      throw new Error("INVALID_BASE45_OVERFLOW");
    }
    out.push(n & 0xff);
  }

  return new Uint8Array(out);
}
