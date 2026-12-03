import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAA_OUT_DIR = join(ROOT, "public", "faa");
const SHARDS_DIR = join(FAA_OUT_DIR, "shards");
const FAA_ZIP_URL = "https://registry.faa.gov/database/ReleasableAircraft.zip";

const SEED_COMMERCIAL_TAILS = {
  N737SW: { mfr: "BOEING", model: "737-7H4", fleet: "737-700", cat: "COMMERCIAL", hex: "A9E624" },
  N8712L: { mfr: "BOEING", model: "737-8H4", fleet: "737-800", cat: "COMMERCIAL", hex: "AC0089" },
  N8805Q: { mfr: "BOEING", model: "737-8", fleet: "737-MAX 8", cat: "COMMERCIAL", hex: "AC2110" },
  N963WN: { mfr: "BOEING", model: "737-7H4", fleet: "737-700", cat: "COMMERCIAL", hex: "AD6711" },
  N963AN: { mfr: "BOEING", model: "737-823", fleet: "737-800", cat: "COMMERCIAL", hex: "AD6619" },
  N320AB: { mfr: "AIRBUS", model: "A320-214", fleet: "A320", cat: "COMMERCIAL", hex: "A36E01" },
  N321DN: { mfr: "AIRBUS", model: "A321-211", fleet: "A321", cat: "COMMERCIAL", hex: "A372B4" },
  N175HQ: { mfr: "EMBRAER", model: "ERJ 170-200 LR", fleet: "E175", cat: "COMMERCIAL", hex: "A12D4F" }
};

const SEED_GA_SHARDS = {
  "17": {
    N172SP: { mfr: "CESSNA", model: "172S", fleet: "CESSNA 172", cat: "GA", hex: "A1229B" }
  },
  "85": {
    N850TB: { mfr: "PILATUS", model: "PC-12/47E", fleet: "PC-12", cat: "GA", hex: "AB9812" }
  }
};

export function normalizeFaaModel(rawMfr, rawModel) {
  const mfrUpper = String(rawMfr || "").trim().toUpperCase();
  const model = String(rawModel || "").trim().toUpperCase();
  if (!model) return null;

  if (mfrUpper.includes("BOEING") || model.startsWith("737") || model.startsWith("757") || model.startsWith("767") || model.startsWith("777") || model.startsWith("787") || model.startsWith("747")) {
    if (/^737-8$|^737-8200$|MAX\s*8/.test(model)) return { mfr: "BOEING", fleet: "737-MAX 8", cat: "COMMERCIAL" };
    if (/^737-9$|MAX\s*9/.test(model)) return { mfr: "BOEING", fleet: "737-MAX 9", cat: "COMMERCIAL" };
    if (/^737-7$|MAX\s*7/.test(model)) return { mfr: "BOEING", fleet: "737-MAX 7", cat: "COMMERCIAL" };
    if (/^737-10$|MAX\s*10/.test(model)) return { mfr: "BOEING", fleet: "737-MAX 10", cat: "COMMERCIAL" };
    if (/^737-7[A-Z0-9]/.test(model)) return { mfr: "BOEING", fleet: "737-700", cat: "COMMERCIAL" };
    if (/^737-8[A-Z0-9]/.test(model)) return { mfr: "BOEING", fleet: "737-800", cat: "COMMERCIAL" };
    if (/^737-9[A-Z0-9]/.test(model)) return { mfr: "BOEING", fleet: "737-900", cat: "COMMERCIAL" };
    if (/^757-2/.test(model)) return { mfr: "BOEING", fleet: "757-200", cat: "COMMERCIAL" };
    if (/^757-3/.test(model)) return { mfr: "BOEING", fleet: "757-300", cat: "COMMERCIAL" };
    if (/^767-3/.test(model)) return { mfr: "BOEING", fleet: "767-300", cat: "COMMERCIAL" };
    if (/^767-4/.test(model)) return { mfr: "BOEING", fleet: "767-400", cat: "COMMERCIAL" };
    if (/^777-2|^777F/.test(model)) return { mfr: "BOEING", fleet: "777-200", cat: "COMMERCIAL" };
    if (/^777-3/.test(model)) return { mfr: "BOEING", fleet: "777-300", cat: "COMMERCIAL" };
    if (/^787-8/.test(model)) return { mfr: "BOEING", fleet: "787-8", cat: "COMMERCIAL" };
    if (/^787-9/.test(model)) return { mfr: "BOEING", fleet: "787-9", cat: "COMMERCIAL" };
    if (/^787-10/.test(model)) return { mfr: "BOEING", fleet: "787-10", cat: "COMMERCIAL" };
    if (/^747-4/.test(model)) return { mfr: "BOEING", fleet: "747-400", cat: "COMMERCIAL" };
    if (/^747-8/.test(model)) return { mfr: "BOEING", fleet: "747-8", cat: "COMMERCIAL" };
    if (/^717-2/.test(model)) return { mfr: "BOEING", fleet: "717-200", cat: "COMMERCIAL" };
  }

  if (mfrUpper.includes("AIRBUS") || mfrUpper.includes("C SERIES") || model.startsWith("BD-500")) {
    if (model.includes("BD-500-1A10") || model.includes("A220-100")) return { mfr: "AIRBUS", fleet: "A220-100", cat: "COMMERCIAL" };
    if (model.includes("BD-500-1A11") || model.includes("A220-300")) return { mfr: "AIRBUS", fleet: "A220-300", cat: "COMMERCIAL" };
    if (model.startsWith("A319")) return { mfr: "AIRBUS", fleet: "A319", cat: "COMMERCIAL" };
    if (model.startsWith("A320")) return { mfr: "AIRBUS", fleet: "A320", cat: "COMMERCIAL" };
    if (model.startsWith("A321")) return { mfr: "AIRBUS", fleet: "A321", cat: "COMMERCIAL" };
    if (model.startsWith("A330-2")) return { mfr: "AIRBUS", fleet: "A330-200", cat: "COMMERCIAL" };
    if (model.startsWith("A330-3")) return { mfr: "AIRBUS", fleet: "A330-300", cat: "COMMERCIAL" };
    if (model.startsWith("A330-9")) return { mfr: "AIRBUS", fleet: "A330-900", cat: "COMMERCIAL" };
    if (model.startsWith("A350-9")) return { mfr: "AIRBUS", fleet: "A350-900", cat: "COMMERCIAL" };
    if (model.startsWith("A350-10")) return { mfr: "AIRBUS", fleet: "A350-1000", cat: "COMMERCIAL" };
    if (model.startsWith("A300")) return { mfr: "AIRBUS", fleet: "A300", cat: "COMMERCIAL" };
  }

  if (mfrUpper.includes("EMBRAER")) {
    if (model.includes("170-200") || model.startsWith("ERJ 175") || model === "E175") return { mfr: "EMBRAER", fleet: "E175", cat: "COMMERCIAL" };
    if (model.includes("170-100") || model.startsWith("ERJ 170") || model === "E170") return { mfr: "EMBRAER", fleet: "E170", cat: "COMMERCIAL" };
    if (model.includes("190")) return { mfr: "EMBRAER", fleet: "E190", cat: "COMMERCIAL" };
    if (model.includes("EMB-145")) return { mfr: "EMBRAER", fleet: "E145", cat: "COMMERCIAL" };
    if (model.includes("EMB-505") || model.includes("PHENOM")) return { mfr: "EMBRAER", fleet: "PHENOM 300", cat: "GA" };
  }

  if (mfrUpper.includes("BOMBARDIER") || mfrUpper.includes("CANADAIR") || mfrUpper.includes("MHIRJ")) {
    if (model.includes("CL-600-2B19")) return { mfr: "CRJ", fleet: "CRJ-200", cat: "COMMERCIAL" };
    if (model.includes("CL-600-2C10") || model.includes("CL-600-2C11")) return { mfr: "CRJ", fleet: "CRJ-700", cat: "COMMERCIAL" };
    if (model.includes("CL-600-2D24")) return { mfr: "CRJ", fleet: "CRJ-900", cat: "COMMERCIAL" };
    if (model.startsWith("BD-100") || model.includes("CHALLENGER")) return { mfr: "BOMBARDIER", fleet: "CHALLENGER", cat: "GA" };
    if (model.startsWith("BD-700") || model.includes("GLOBAL")) return { mfr: "BOMBARDIER", fleet: "GLOBAL", cat: "GA" };
  }

  if (mfrUpper.includes("MCDONNELL") || mfrUpper.includes("DOUGLAS")) {
    if (model.startsWith("MD-11")) return { mfr: "MD", fleet: "MD-11", cat: "COMMERCIAL" };
    if (model.startsWith("DC-10")) return { mfr: "MD", fleet: "DC-10", cat: "COMMERCIAL" };
    if (model.startsWith("MD-8") || model.startsWith("DC-9-8")) return { mfr: "MD", fleet: "MD-80", cat: "COMMERCIAL" };
  }

  if (mfrUpper.includes("CESSNA") || mfrUpper.includes("TEXTRON")) {
    if (/^172/.test(model)) return { mfr: "CESSNA", fleet: "CESSNA 172", cat: "GA" };
    if (/^182/.test(model)) return { mfr: "CESSNA", fleet: "CESSNA 182", cat: "GA" };
    if (/^208/.test(model)) return { mfr: "CESSNA", fleet: "CARAVAN 208", cat: "GA" };
    if (/^525|^560|^680|^700|CITATION/.test(model)) return { mfr: "CESSNA", fleet: "CITATION", cat: "GA" };
    return { mfr: "CESSNA", fleet: `CESSNA ${model.slice(0, 12)}`, cat: "GA" };
  }

  if (mfrUpper.includes("PILATUS") && model.includes("PC-12")) return { mfr: "PILATUS", fleet: "PC-12", cat: "GA" };
  if (mfrUpper.includes("PILATUS") && model.includes("PC-24")) return { mfr: "PILATUS", fleet: "PC-24", cat: "GA" };
  if (mfrUpper.includes("CIRRUS")) return { mfr: "CIRRUS", fleet: model.startsWith("SF50") ? "VISION SF50" : "CIRRUS SR22", cat: "GA" };
  if (mfrUpper.includes("PIPER")) return { mfr: "PIPER", fleet: `PIPER ${model.slice(0, 12)}`, cat: "GA" };
  if (mfrUpper.includes("BEECH") || mfrUpper.includes("HAWKER")) return { mfr: "BEECHCRAFT", fleet: model.includes("B200") || model.includes("B300") ? "KING AIR" : `BEECH ${model.slice(0, 10)}`, cat: "GA" };
  if (mfrUpper.includes("GULFSTREAM")) return { mfr: "GULFSTREAM", fleet: `GULFSTREAM ${model.slice(0, 8)}`, cat: "GA" };
  if (mfrUpper.includes("DASSAULT")) return { mfr: "DASSAULT", fleet: `FALCON ${model.slice(0, 10)}`, cat: "GA" };

  return null;
}

function getShardPrefix(tail) {
  const body = tail.replace(/^N/i, "").toUpperCase();
  return body.slice(0, 2).padEnd(2, "_");
}

function parseFaaTables(acftRefText, masterText) {
  const refMap = new Map();
  for (const line of acftRefText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split(",");
    const code = (cols[0] || "").trim();
    const mfr = (cols[1] || "").trim();
    const model = (cols[2] || "").trim();
    if (!code || code === "CODE") continue;
    const norm = normalizeFaaModel(mfr, model);
    if (norm) {
      refMap.set(code, { ...norm, model });
    }
  }

  const commercialTails = {};
  const gaShards = {};

  for (const line of masterText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split(",");
    const nRaw = (cols[0] || "").trim().toUpperCase();
    const mfrMdlCode = (cols[2] || "").trim();
    const statusCode = (cols[20] || "").trim().toUpperCase();
    const hex = (cols[33] || "").trim().toUpperCase();

    if (!nRaw || nRaw === "N-NUMBER" || statusCode === "D") continue;
    const ref = refMap.get(mfrMdlCode);
    if (!ref) continue;

    const tail = nRaw.startsWith("N") ? nRaw : `N${nRaw}`;
    const entry = {
      mfr: ref.mfr,
      model: ref.model,
      fleet: ref.fleet,
      cat: ref.cat,
      ...(hex ? { hex } : {})
    };

    if (ref.cat === "COMMERCIAL") {
      commercialTails[tail] = entry;
    } else {
      const shardKey = getShardPrefix(tail);
      if (!gaShards[shardKey]) gaShards[shardKey] = {};
      gaShards[shardKey][tail] = entry;
    }
  }

  return { commercialTails, gaShards };
}

async function loadZipBuffer(args) {
  const inputIdx = args.indexOf("--input");
  if (inputIdx !== -1 && args[inputIdx + 1]) {
    const localPath = args[inputIdx + 1];
    if (!existsSync(localPath)) throw new Error(`FAA ZIP not found at ${localPath}`);
    return new Uint8Array(readFileSync(localPath));
  }

  if (args.includes("--fetch")) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const res = await fetch(FAA_ZIP_URL, { signal: controller.signal });
      if (!res.ok) throw new Error(`FAA download failed with HTTP ${res.status}`);
      const ab = await res.arrayBuffer();
      return new Uint8Array(ab);
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

async function main() {
  mkdirSync(FAA_OUT_DIR, { recursive: true });
  mkdirSync(SHARDS_DIR, { recursive: true });

  const args = process.argv.slice(2);
  const zipBytes = await loadZipBuffer(args);
  const decoder = new TextDecoder("utf-8");

  const existingPack = join(FAA_OUT_DIR, "commercial-pack.json");
  if (!zipBytes && !args.includes("--seed") && existsSync(existingPack)) {
    console.log("MX Wngman FAA pack already present — skipping seed overwrite.");
    return;
  }
  let commercialTails = SEED_COMMERCIAL_TAILS;
  let gaShards = SEED_GA_SHARDS;

  if (zipBytes) {
    const unzipped = unzipSync(zipBytes);
    const findKey = (target) =>
      Object.keys(unzipped).find((k) => k.toUpperCase().endsWith(target));
    const refKey = findKey("ACFTREF.TXT");
    const masterKey = findKey("MASTER.TXT");
    if (!refKey || !masterKey) {
      throw new Error("FAA ZIP missing ACFTREF.txt or MASTER.txt");
    }
    const parsed = parseFaaTables(
      decoder.decode(unzipped[refKey]),
      decoder.decode(unzipped[masterKey])
    );
    commercialTails = { ...SEED_COMMERCIAL_TAILS, ...parsed.commercialTails };
    gaShards = parsed.gaShards;
  }

  const packPayload = {
    version: 2,
    generatedAt: new Date().toISOString(),
    tails: commercialTails
  };

  writeFileSync(
    join(FAA_OUT_DIR, "commercial-pack.json"),
    JSON.stringify(packPayload),
    "utf8"
  );

  for (const [prefix, map] of Object.entries(gaShards)) {
    writeFileSync(join(SHARDS_DIR, `${prefix}.json`), JSON.stringify(map), "utf8");
  }

  console.log(
    `MX Wngman FAA pack written: ${Object.keys(commercialTails).length} commercial tails, ${Object.keys(gaShards).length} GA shards.`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("MX Wngman FAA build failed:", err);
    process.exit(1);
  });
}
