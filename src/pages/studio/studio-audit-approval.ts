import { strFromU8, strToU8, unzipSync } from "fflate";
import { normalizeQuickRefCardBody } from "@entities/docs/folders";
import { isSafeRelativeZipEntryPath } from "@features/backup-io/backup-schemas";
import {
  executeUnzipPass1ManifestSync,
  executeUnzipPass2EntriesSync,
  executeZipBuildSync,
  type ZipBuildEntryInput
} from "@features/backup-io/backup-zip.worker";
import {
  parsePackChangelogJsonStrict,
  serializePackChangelogJson,
  type PackChangelogReleaseEntry
} from "@pages/studio/studio-changelog";
import { verifyStrictBinaryMagicBytes } from "@pages/studio/studio-fs-writer";
import {
  findForbiddenAuthViolation,
  FLEET_ROSTER_FILENAME,
  MASTER_PACK_ZIP_SCHEMA,
  PACK_CHANGELOG_FILENAME,
  PackAuditApprovalSchema,
  parseFleetRosterJsonStrict,
  parseStudioMasterManifestStrict,
  type ValidatedFleetRosterEntry,
  type ValidatedPackAuditApproval,
  type ValidatedStudioMasterManifest
} from "@pages/studio/studio-schemas";
import type { StudioPublishLoadedRecord } from "@pages/studio/studio-state";
import { BACKUP_LIMITS, LIMITS } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";

export const CANONICAL_PACK_DIGEST_SCHEMA =
  "downlock_pack_canonical_digest_v1" as const;

class PackTamperDetectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackTamperDetectedError";
  }
}

function parseJsonStrict(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`INVALID JSON IN ${label}`);
  }
}

export function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  const src = value as Record<string, unknown>;
  const sortedKeys = Object.keys(src).sort();
  const out: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    const v = src[k];
    if (v !== undefined) {
      out[k] = canonicalizeJsonValue(v);
    }
  }
  return out;
}

interface CanonicalBinaryEntryDigest {
  readonly packItemId: string;
  readonly kind: "pdf" | "image" | "card";
  readonly zipEntryPath: string;
  readonly sha256: string;
  readonly byteLength: number;
}

interface InspectedCanonicalPackArchive {
  readonly manifest: ValidatedStudioMasterManifest;
  readonly files: Readonly<Record<string, Uint8Array>>;
  readonly fleetRoster: ValidatedFleetRosterEntry[];
  readonly changelogEntries: PackChangelogReleaseEntry[];
  readonly contentHash: string;
}

function listZipArchiveFileEntriesSync(archiveBytes: Uint8Array): string[] {
  const names: string[] = [];
  unzipSync(archiveBytes, {
    filter: (file) => {
      if (!file.name.endsWith("/")) {
        names.push(file.name);
      }
      return false;
    }
  });
  return names;
}

async function inspectPackZipForCanonicalDigest(
  archiveBytes: Uint8Array
): Promise<InspectedCanonicalPackArchive> {
  if (archiveBytes.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY CAP");
  }

  const manifestBytes = executeUnzipPass1ManifestSync(archiveBytes);
  const rawObj = parseJsonStrict(strFromU8(manifestBytes), "MANIFEST.JSON");
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    throw new Error("INVALID .ZIP MANIFEST STRUCTURE");
  }
  const schemaVal = String((rawObj as Record<string, unknown>).schema ?? "");
  if (schemaVal !== MASTER_PACK_ZIP_SCHEMA) {
    throw new Error("UNSUPPORTED .ZIP SCHEMA FOR DOWNLOCK STUDIO");
  }

  const manifest = parseStudioMasterManifestStrict(rawObj);
  const allowedPaths: string[] = [];
  const addAllowedPath = (p: string): void => {
    if (p !== PACK_CHANGELOG_FILENAME && !isSafeRelativeZipEntryPath(p)) {
      throw new Error("UNSAFE FILE PATH IN .ZIP MANIFEST BLOCKED");
    }
    allowedPaths.push(p);
  };

  if (manifest.fleetRosterFile === FLEET_ROSTER_FILENAME) {
    addAllowedPath(FLEET_ROSTER_FILENAME);
  }
  if (manifest.changelogFile === PACK_CHANGELOG_FILENAME) {
    addAllowedPath(PACK_CHANGELOG_FILENAME);
  }
  for (const doc of manifest.documents) {
    if (doc.meta.kind !== "card" && doc.zipEntryPath) {
      addAllowedPath(doc.zipEntryPath);
    }
  }

  const uniqueAllowedPaths = Array.from(new Set(allowedPaths));
  const expectedArchiveEntries = new Set<string>([
    "manifest.json",
    ...uniqueAllowedPaths
  ]);
  const actualArchiveEntries = listZipArchiveFileEntriesSync(archiveBytes);
  for (const entryName of actualArchiveEntries) {
    if (!expectedArchiveEntries.has(entryName)) {
      throw new PackTamperDetectedError(
        `UNEXPECTED ARCHIVE ENTRY "${entryName}" DETECTED IN .ZIP`
      );
    }
  }

  const files =
    uniqueAllowedPaths.length > 0
      ? executeUnzipPass2EntriesSync(archiveBytes, uniqueAllowedPaths)
      : {};

  const binaryDigests: CanonicalBinaryEntryDigest[] = [];
  for (const doc of manifest.documents) {
    if (doc.meta.kind === "card") {
      const normalizedBody = normalizeQuickRefCardBody(doc.meta.cardBody, 40_000);
      const rawBytes = strToU8(doc.meta.cardBody);
      const normBytes = strToU8(normalizedBody);
      const [rawSha, normSha] = await Promise.all([
        sha256Hex(rawBytes),
        sha256Hex(normBytes)
      ]);
      if (rawSha !== doc.sha256 && normSha !== doc.sha256) {
        throw new PackTamperDetectedError(
          `CHECKSUM MISMATCH FOR CARD "${doc.meta.title}"`
        );
      }
      binaryDigests.push({
        packItemId: doc.packItemId,
        kind: "card",
        zipEntryPath: "",
        sha256: normSha,
        byteLength: normBytes.byteLength
      });
      continue;
    }

    const bytes = doc.zipEntryPath ? files[doc.zipEntryPath] : undefined;
    if (!bytes || bytes.byteLength === 0) {
      throw new PackTamperDetectedError(
        `MISSING BINARY PAYLOAD FOR "${doc.meta.title}"`
      );
    }
    if (bytes.byteLength > LIMITS.MAX_DOC_BYTES) {
      throw new Error("DOCUMENT IN .ZIP EXCEEDS 15 MB PER-FILE SAFETY LIMIT");
    }
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== doc.sha256) {
      throw new PackTamperDetectedError(
        `CHECKSUM MISMATCH FOR "${doc.meta.title}"`
      );
    }
    verifyStrictBinaryMagicBytes(bytes);
    binaryDigests.push({
      packItemId: doc.packItemId,
      kind: doc.meta.kind,
      zipEntryPath: doc.zipEntryPath,
      sha256: actualSha,
      byteLength: bytes.byteLength
    });
  }

  binaryDigests.sort((a, b) => a.packItemId.localeCompare(b.packItemId));

  let fleetRoster: ValidatedFleetRosterEntry[] = [];
  if (manifest.fleetRosterFile === FLEET_ROSTER_FILENAME) {
    const rosterBytes = files[FLEET_ROSTER_FILENAME];
    if (
      !rosterBytes ||
      rosterBytes.byteLength === 0 ||
      rosterBytes.byteLength > BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES
    ) {
      throw new PackTamperDetectedError(
        "MISSING OR OVERSIZED FLEET-ROSTER.JSON IN MASTER PACK"
      );
    }
    const actualRosterSha = await sha256Hex(rosterBytes);
    if (
      manifest.fleetRosterSha256 &&
      actualRosterSha !== manifest.fleetRosterSha256
    ) {
      throw new PackTamperDetectedError(
        "CHECKSUM MISMATCH FOR FLEET-ROSTER.JSON"
      );
    }
    fleetRoster = parseFleetRosterJsonStrict(
      parseJsonStrict(strFromU8(rosterBytes), "FLEET-ROSTER.JSON")
    );
  }

  let changelogEntries: PackChangelogReleaseEntry[] = [];
  if (manifest.changelogFile === PACK_CHANGELOG_FILENAME) {
    const clBytes = files[PACK_CHANGELOG_FILENAME];
    if (
      !clBytes ||
      clBytes.byteLength === 0 ||
      clBytes.byteLength > BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES
    ) {
      throw new PackTamperDetectedError(
        "MISSING OR OVERSIZED CHANGELOG.JSON IN MASTER PACK"
      );
    }
    const actualClSha = await sha256Hex(clBytes);
    if (manifest.changelogSha256 && actualClSha !== manifest.changelogSha256) {
      throw new PackTamperDetectedError("CHECKSUM MISMATCH FOR CHANGELOG.JSON");
    }
    changelogEntries = parsePackChangelogJsonStrict(
      parseJsonStrict(strFromU8(clBytes), "CHANGELOG.JSON")
    );
  }

  const {
    auditApproval: _manifestApproval,
    changelogSha256: _changelogSha,
    ...manifestCore
  } = manifest;

  const changelogForDigest = changelogEntries.map((entry, idx) => {
    if (idx !== 0) return entry;
    const { auditApproval: _entryApproval, ...rest } = entry;
    return rest;
  });

  const canonicalPayload = canonicalizeJsonValue({
    schema: CANONICAL_PACK_DIGEST_SCHEMA,
    manifest: manifestCore,
    binaries: binaryDigests,
    fleetRoster,
    changelog: changelogForDigest
  });
  const contentHash = await sha256Hex(
    strToU8(JSON.stringify(canonicalPayload))
  );

  return {
    manifest,
    files,
    fleetRoster,
    changelogEntries,
    contentHash
  };
}

export async function computeMasterPackCanonicalContentHash(
  archiveBytes: Uint8Array
): Promise<string> {
  const inspected = await inspectPackZipForCanonicalDigest(archiveBytes);
  return inspected.contentHash;
}

export interface EmbedAuditApprovalInput {
  readonly auditedBy: string;
  readonly auditedAt?: string;
  readonly findings?: string;
  readonly signature?: string;
  readonly keyId?: string;
  readonly orgId?: string;
}

export interface EmbeddedApprovedPackArtifact {
  readonly zipBytes: Uint8Array;
  readonly auditApproval: ValidatedPackAuditApproval;
  readonly manifest: ValidatedStudioMasterManifest;
  readonly changelogEntries: PackChangelogReleaseEntry[];
  readonly latestReleaseNotes: string;
}

export async function embedAuditApprovalIntoPackZip(
  archiveBytes: Uint8Array,
  input: EmbedAuditApprovalInput
): Promise<EmbeddedApprovedPackArtifact> {
  const inspected = await inspectPackZipForCanonicalDigest(archiveBytes);
  const auditedAt = input.auditedAt ?? new Date().toISOString();

  const rawApproval = {
    status: "passed" as const,
    contentHash: inspected.contentHash,
    auditedBy: input.auditedBy,
    auditedAt,
    ...(input.findings ? { findings: input.findings } : {}),
    ...(input.signature ? { signature: input.signature } : {}),
    ...(input.keyId ? { keyId: input.keyId } : {}),
    ...(input.orgId ? { orgId: input.orgId } : {})
  };

  const authViolation = findForbiddenAuthViolation(rawApproval);
  if (authViolation) {
    throw new Error(authViolation);
  }
  const auditApproval = PackAuditApprovalSchema.parse(rawApproval);

  const zipEntries: ZipBuildEntryInput[] = [];
  for (const doc of inspected.manifest.documents) {
    if (doc.meta.kind === "card" || !doc.zipEntryPath) continue;
    const binBytes = inspected.files[doc.zipEntryPath];
    if (!binBytes) {
      throw new Error(`MISSING BINARY PAYLOAD FOR "${doc.meta.title}"`);
    }
    zipEntries.push({
      path: doc.zipEntryPath,
      data: binBytes,
      compress: false
    });
  }

  if (inspected.manifest.fleetRosterFile === FLEET_ROSTER_FILENAME) {
    const rosterBytes = inspected.files[FLEET_ROSTER_FILENAME];
    if (!rosterBytes) {
      throw new Error("MISSING FLEET-ROSTER.JSON IN MASTER PACK");
    }
    zipEntries.push({
      path: FLEET_ROSTER_FILENAME,
      data: rosterBytes,
      compress: true
    });
  }

  let updatedChangelogEntries = inspected.changelogEntries;
  let updatedChangelogSha256 = inspected.manifest.changelogSha256;

  if (inspected.manifest.changelogFile === PACK_CHANGELOG_FILENAME) {
    if (inspected.changelogEntries.length > 0) {
      updatedChangelogEntries = [
        {
          ...inspected.changelogEntries[0]!,
          auditApproval
        },
        ...inspected.changelogEntries.slice(1)
      ];
      const clBytes = strToU8(
        serializePackChangelogJson(
          inspected.manifest.packId,
          updatedChangelogEntries
        )
      );
      updatedChangelogSha256 = await sha256Hex(clBytes);
      zipEntries.push({
        path: PACK_CHANGELOG_FILENAME,
        data: clBytes,
        compress: true
      });
    } else {
      const existingClBytes = inspected.files[PACK_CHANGELOG_FILENAME];
      if (!existingClBytes) {
        throw new Error("MISSING CHANGELOG.JSON IN MASTER PACK");
      }
      updatedChangelogSha256 = await sha256Hex(existingClBytes);
      zipEntries.push({
        path: PACK_CHANGELOG_FILENAME,
        data: existingClBytes,
        compress: true
      });
    }
  }

  const updatedRawManifest = {
    ...inspected.manifest,
    ...(updatedChangelogSha256
      ? { changelogSha256: updatedChangelogSha256 }
      : {}),
    auditApproval
  };
  const validatedManifest = parseStudioMasterManifestStrict(updatedRawManifest);
  const manifestBytes = strToU8(JSON.stringify(validatedManifest, null, 2));
  if (manifestBytes.byteLength > BACKUP_LIMITS.MAX_ZIP_MANIFEST_BYTES) {
    throw new Error("PACK MANIFEST.JSON EXCEEDS 1 MB SAFETY CAP");
  }

  zipEntries.push({
    path: "manifest.json",
    data: manifestBytes,
    compress: true
  });

  const zipBytes = executeZipBuildSync(zipEntries);

  return {
    zipBytes,
    auditApproval,
    manifest: validatedManifest,
    changelogEntries: updatedChangelogEntries,
    latestReleaseNotes: updatedChangelogEntries[0]?.releaseNotes ?? ""
  };
}

export async function verifyApprovedMasterPackZipBytes(
  archiveBytes: Uint8Array,
  fileName: string
): Promise<StudioPublishLoadedRecord> {
  if (archiveBytes.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY CAP");
  }

  const manifestBytes = executeUnzipPass1ManifestSync(archiveBytes);
  const rawObj = parseJsonStrict(strFromU8(manifestBytes), "MANIFEST.JSON");
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    throw new Error("INVALID .ZIP MANIFEST STRUCTURE");
  }
  const schemaVal = String((rawObj as Record<string, unknown>).schema ?? "");
  if (schemaVal !== MASTER_PACK_ZIP_SCHEMA) {
    throw new Error("UNSUPPORTED .ZIP SCHEMA FOR DOWNLOCK STUDIO");
  }

  // Validate auth rules & base manifest shape first before reporting unsigned/tampered status
  let peekManifest: ValidatedStudioMasterManifest;
  const rawRecord = rawObj as Record<string, unknown>;
  const rawAuditVal = rawRecord.auditApproval;
  const hasMalformedApprovalField =
    rawAuditVal !== undefined && !PackAuditApprovalSchema.safeParse(rawAuditVal).success;

  if (hasMalformedApprovalField) {
    const authHit = findForbiddenAuthViolation(rawObj);
    if (authHit) throw new Error(authHit);
    const { auditApproval: _badApproval, ...withoutBadApproval } = rawRecord;
    peekManifest = parseStudioMasterManifestStrict(withoutBadApproval);
    return {
      fileName,
      zipBytes: null,
      gateStatus: "unsigned_draft",
      gateDetail:
        "UNSIGNED DRAFT — MISSING OR INVALID AUDIT APPROVAL RECORD. COMPLETE AUDIT APPROVAL BEFORE PUBLISHING.",
      packName: peekManifest.packName || "UNTITLED PACK",
      packId: peekManifest.packId,
      version: peekManifest.version,
      releaseNotes: "",
      packDownloadUrl: peekManifest.packDownloadUrl ?? "",
      auditApproval: null
    };
  }

  peekManifest = parseStudioMasterManifestStrict(rawObj);

  try {
    const inspected = await inspectPackZipForCanonicalDigest(archiveBytes);
    const approval = inspected.manifest.auditApproval;
    const latestNotes = inspected.changelogEntries[0]?.releaseNotes ?? "";

    if (!approval || approval.status !== "passed") {
      return {
        fileName,
        zipBytes: null,
        gateStatus: "unsigned_draft",
        gateDetail:
          "UNSIGNED DRAFT — THIS MASTER PACK HAS NOT PASSED AUDIT. RUN COMPLETE AUDIT BEFORE PUBLISHING.",
        packName: inspected.manifest.packName || "UNTITLED PACK",
        packId: inspected.manifest.packId,
        version: inspected.manifest.version,
        releaseNotes: latestNotes,
        packDownloadUrl: inspected.manifest.packDownloadUrl ?? "",
        auditApproval: null
      };
    }

    if (inspected.contentHash !== approval.contentHash) {
      return {
        fileName,
        zipBytes: null,
        gateStatus: "tampered",
        gateDetail:
          "MODIFIED AFTER AUDIT (HASH MISMATCH) — ARCHIVE CONTENTS DO NOT MATCH THE SIGNED AUDIT DIGEST. RE-AUDIT IN AUDIT BEFORE PUBLISHING.",
        packName: inspected.manifest.packName || "UNTITLED PACK",
        packId: inspected.manifest.packId,
        version: inspected.manifest.version,
        releaseNotes: latestNotes,
        packDownloadUrl: inspected.manifest.packDownloadUrl ?? "",
        auditApproval: approval
      };
    }

    return {
      fileName,
      zipBytes: archiveBytes,
      gateStatus: "approved",
      gateDetail: "QA AUDIT VERIFIED • CANONICAL SHA-256 INTEGRITY MATCH",
      packName: inspected.manifest.packName || "UNTITLED PACK",
      packId: inspected.manifest.packId,
      version: inspected.manifest.version,
      releaseNotes: latestNotes,
      packDownloadUrl: inspected.manifest.packDownloadUrl ?? "",
      auditApproval: approval
    };
  } catch (err: unknown) {
    if (err instanceof PackTamperDetectedError && peekManifest.auditApproval) {
      return {
        fileName,
        zipBytes: null,
        gateStatus: "tampered",
        gateDetail: `MODIFIED AFTER AUDIT (HASH MISMATCH) — ${err.message}. RE-AUDIT IN AUDIT BEFORE PUBLISHING.`,
        packName: peekManifest.packName || "UNTITLED PACK",
        packId: peekManifest.packId,
        version: peekManifest.version,
        releaseNotes: "",
        packDownloadUrl: peekManifest.packDownloadUrl ?? "",
        auditApproval: peekManifest.auditApproval ?? null
      };
    }
    throw err;
  }
}
