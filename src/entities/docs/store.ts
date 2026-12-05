import { ATA_CHAPTERS, IDB_STORES, LIMITS } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId, sha256Hex } from "@shared/lib/format";
import { idbDelete, idbGetAll, idbPut } from "@shared/storage/idb";
import {
  deleteLocalBinary,
  readLocalBinary,
  readLocalBlob,
  writeLocalBinary
} from "@shared/storage/opfs";

export type LocalDocKind = "pdf" | "image" | "card";

export interface LocalDocumentMeta {
  readonly id: string;
  readonly kind: LocalDocKind;
  readonly title: string;
  readonly ataChapter: string;
  readonly isGeneral: boolean;
  readonly effectivity: readonly string[];
  readonly notes: string;
  readonly cardBody: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly opfsPath: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SaveBinaryDocInput {
  readonly id?: string;
  readonly title: string;
  readonly ataChapter: string;
  readonly isGeneral: boolean;
  readonly effectivity: readonly string[];
  readonly notes?: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly data: ArrayBuffer | Uint8Array | Blob;
}

export interface SaveTextCardInput {
  readonly id?: string;
  readonly title: string;
  readonly ataChapter: string;
  readonly isGeneral: boolean;
  readonly effectivity: readonly string[];
  readonly notes?: string;
  readonly cardBody: string;
}

const LIB_DOCS_DIR = "wngman/library-docs";

let docsCache: LocalDocumentMeta[] = [];

function normalizeAta(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (ATA_CHAPTERS.includes(upper)) return upper;
  return upper.slice(0, 36) || "GENERAL";
}

function normalizeEffectivity(
  isGeneral: boolean,
  fleets: readonly string[]
): readonly string[] {
  if (isGeneral) return [];
  return Array.from(
    new Set(fleets.map((f) => normalizeFleetCode(f)).filter(Boolean))
  );
}

function inferExtensionAndMime(
  fileName: string,
  mimeRaw: string
): { readonly kind: "pdf" | "image"; readonly ext: string; readonly mimeType: string } {
  const lowerName = fileName.trim().toLowerCase();
  const lowerMime = mimeRaw.trim().toLowerCase();

  if (lowerMime.includes("pdf") || lowerName.endsWith(".pdf")) {
    return { kind: "pdf", ext: "pdf", mimeType: "application/pdf" };
  }
  if (lowerMime.includes("png") || lowerName.endsWith(".png")) {
    return { kind: "image", ext: "png", mimeType: "image/png" };
  }
  if (lowerMime.includes("webp") || lowerName.endsWith(".webp")) {
    return { kind: "image", ext: "webp", mimeType: "image/webp" };
  }
  return { kind: "image", ext: "jpg", mimeType: "image/jpeg" };
}

async function toArrayBuffer(
  data: ArrayBuffer | Uint8Array | Blob
): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) return data;
  if (data instanceof Uint8Array) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    return copy.buffer;
  }
  return data.arrayBuffer();
}

export async function initDocsStore(): Promise<readonly LocalDocumentMeta[]> {
  const stored = await idbGetAll<LocalDocumentMeta>(IDB_STORES.DOCS_META);
  docsCache = stored
    .filter((d) => Boolean(d?.id && d?.title))
    .sort((a, b) => a.title.localeCompare(b.title));
  return docsCache;
}

export function getAllDocuments(): readonly LocalDocumentMeta[] {
  return [...docsCache].sort((a, b) => a.title.localeCompare(b.title));
}

export function getDocumentById(docId: string): LocalDocumentMeta | undefined {
  return docsCache.find((d) => d.id === docId);
}

export function findDocumentBySha256(sha256: string): LocalDocumentMeta | undefined {
  if (!sha256) return undefined;
  return docsCache.find((d) => d.sha256 === sha256);
}

/**
 * QUICK REF strictly returns fleet-matched documents and excludes GENERAL docs.
 */
export function getQuickRefDocsForFleet(
  fleetRaw: string,
  searchQuery = ""
): LocalDocumentMeta[] {
  const normFleet = normalizeFleetCode(fleetRaw);
  if (!normFleet) return [];

  const q = searchQuery.trim().toUpperCase();
  return docsCache
    .filter((doc) => {
      if (doc.isGeneral) return false;
      if (!doc.effectivity.includes(normFleet)) return false;
      if (!q) return true;
      return (
        doc.title.includes(q) ||
        doc.ataChapter.includes(q) ||
        doc.notes.includes(q) ||
        doc.cardBody.includes(q)
      );
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function getLibraryDocsFiltered(
  filterPill = "ALL",
  searchQuery = ""
): LocalDocumentMeta[] {
  const pill = filterPill.trim().toUpperCase();
  const q = searchQuery.trim().toUpperCase();

  return docsCache
    .filter((doc) => {
      if (pill === "GENERAL" && !doc.isGeneral) return false;
      if (pill !== "ALL" && pill !== "GENERAL") {
        const targetFleet = normalizeFleetCode(pill);
        if (doc.isGeneral || !doc.effectivity.includes(targetFleet)) {
          return false;
        }
      }
      if (!q) return true;
      return (
        doc.title.includes(q) ||
        doc.ataChapter.includes(q) ||
        doc.notes.includes(q) ||
        doc.cardBody.includes(q)
      );
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

export async function saveBinaryDocument(
  input: SaveBinaryDocInput
): Promise<LocalDocumentMeta> {
  const title = input.title.trim().toUpperCase().slice(0, 80);
  if (!title) {
    throw new Error("DOCUMENT TITLE IS REQUIRED");
  }

  const effectivity = normalizeEffectivity(input.isGeneral, input.effectivity);
  if (!input.isGeneral && effectivity.length === 0) {
    throw new Error("SELECT GENERAL OR AT LEAST ONE FLEET");
  }

  const buffer = await toArrayBuffer(input.data);
  if (buffer.byteLength === 0) {
    throw new Error("EMPTY DOCUMENT FILE");
  }
  if (buffer.byteLength > LIMITS.MAX_DOC_BYTES) {
    throw new Error("FILE EXCEEDS 15 MB LOCAL LIMIT");
  }

  const digest = await sha256Hex(buffer);
  const { kind, ext, mimeType } = inferExtensionAndMime(
    input.fileName,
    input.mimeType
  );
  const id = input.id || makeId("doc");
  const existing = docsCache.find((d) => d.id === id);
  const opfsPath = `${LIB_DOCS_DIR}/${id}.${ext}`;

  await writeLocalBinary(opfsPath, buffer);
  if (existing?.opfsPath && existing.opfsPath !== opfsPath) {
    await deleteLocalBinary(existing.opfsPath);
  }

  const now = Date.now();
  const safeFileName =
    input.fileName.trim().replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) ||
    `${id}.${ext}`;

  const record: LocalDocumentMeta = {
    id,
    kind,
    title,
    ataChapter: normalizeAta(input.ataChapter),
    isGeneral: input.isGeneral,
    effectivity,
    notes: (input.notes ?? "").trim().toUpperCase().slice(0, 240),
    cardBody: "",
    fileName: safeFileName,
    mimeType,
    fileSize: buffer.byteLength,
    sha256: digest,
    opfsPath,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };

  docsCache = [...docsCache.filter((d) => d.id !== id), record].sort((a, b) =>
    a.title.localeCompare(b.title)
  );
  await idbPut(IDB_STORES.DOCS_META, record);
  emitAppEvent("library_changed", { scope: "docs" });
  return record;
}

export async function saveTextCardDocument(
  input: SaveTextCardInput
): Promise<LocalDocumentMeta> {
  const title = input.title.trim().toUpperCase().slice(0, 80);
  const cardBody = input.cardBody
    .replace(/\r\n/g, "\n")
    .trim()
    .toUpperCase()
    .slice(0, 4_000);
  if (!title || !cardBody) {
    throw new Error("TITLE AND QUICK REF CARD TEXT ARE REQUIRED");
  }

  const effectivity = normalizeEffectivity(input.isGeneral, input.effectivity);
  if (!input.isGeneral && effectivity.length === 0) {
    throw new Error("SELECT GENERAL OR AT LEAST ONE FLEET");
  }

  const id = input.id || makeId("doc");
  const existing = docsCache.find((d) => d.id === id);
  if (existing?.opfsPath) {
    await deleteLocalBinary(existing.opfsPath);
  }

  const bodyBytes = new TextEncoder().encode(cardBody);
  const digest = await sha256Hex(bodyBytes);
  const now = Date.now();

  const record: LocalDocumentMeta = {
    id,
    kind: "card",
    title,
    ataChapter: normalizeAta(input.ataChapter),
    isGeneral: input.isGeneral,
    effectivity,
    notes: (input.notes ?? "").trim().toUpperCase().slice(0, 240),
    cardBody,
    fileName: "",
    mimeType: "text/plain",
    fileSize: bodyBytes.byteLength,
    sha256: digest,
    opfsPath: "",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };

  docsCache = [...docsCache.filter((d) => d.id !== id), record].sort((a, b) =>
    a.title.localeCompare(b.title)
  );
  await idbPut(IDB_STORES.DOCS_META, record);
  emitAppEvent("library_changed", { scope: "docs" });
  return record;
}

export async function readDocumentBinary(docId: string): Promise<ArrayBuffer | null> {
  const doc = docsCache.find((d) => d.id === docId);
  if (!doc || !doc.opfsPath) return null;
  return readLocalBinary(doc.opfsPath);
}

export async function readDocumentBlob(docId: string): Promise<Blob | null> {
  const doc = docsCache.find((d) => d.id === docId);
  if (!doc) return null;
  if (doc.kind === "card") {
    return new Blob([doc.cardBody], { type: "text/plain;charset=utf-8" });
  }
  if (!doc.opfsPath) return null;
  return readLocalBlob(doc.opfsPath, doc.mimeType);
}

export async function deleteDocument(docId: string): Promise<void> {
  const target = docsCache.find((d) => d.id === docId);
  if (!target) return;
  if (target.opfsPath) {
    await deleteLocalBinary(target.opfsPath);
  }
  docsCache = docsCache.filter((d) => d.id !== docId);
  await idbDelete(IDB_STORES.DOCS_META, docId);
  emitAppEvent("library_changed", { scope: "docs" });
}
