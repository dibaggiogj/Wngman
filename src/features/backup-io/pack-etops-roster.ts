import { z } from "zod";
import {
  sanitizeProseDescription,
  sanitizeUpperTitleField
} from "@entities/docs/phone-links-validators";
import { normalizeAircraftLaunchTail } from "@entities/aircraft/store-helpers";
import { sanitizeCarrierFilterCodes } from "@shared/config/carriers";
import {
  ALL_KNOWN_FLEETS,
  normalizeFleetCode,
  sortFleetCodes
} from "@shared/config/fleets";
import {
  DEFAULT_ETOPS_ATA_PRESET,
  extractLeadingAtaChapterCodes,
  findMatchedEtopsAtaChapter,
  isDefaultAllEtopsScope,
  normalizeEtopsAtaChapterCode,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  resolveTaskEtopsSignificant
} from "@shared/lib/etops-rules";

export {
  DEFAULT_ETOPS_ATA_PRESET,
  extractLeadingAtaChapterCodes,
  findMatchedEtopsAtaChapter,
  isDefaultAllEtopsScope,
  normalizeEtopsAtaChapterCode,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  resolveTaskEtopsSignificant
};

export const FLEET_ROSTER_FILENAME = "fleet-roster.json" as const;
export const FLEET_ROSTER_SCHEMA = "downlock_fleet_roster_v1" as const;
export const PACK_CHANGELOG_FILENAME = "changelog.json" as const;
export const PACK_CHANGELOG_SCHEMA = "downlock_pack_changelog_v1" as const;
export const MAX_PACK_CHANGELOG_RELEASES = 12;
export const PACK_DELTA_SECTIONS = [
  "company_profile",
  "documents",
  "tasks",
  "tail_roster",
  "loto_config",
  "phone_links"
] as const;
export type PackDeltaSectionId = (typeof PACK_DELTA_SECTIONS)[number];
export type PackDeltaChangeKind = "added" | "updated" | "retired";

const FORBIDDEN_ROSTER_AUTH_KEY_NORM = new Set<string>([
  "crewtoken",
  "crewinvite",
  "crewsession",
  "crewgroupid",
  "crewsharepayload",
  "crewgraceexpiresat",
  "invitetoken",
  "admintoken",
  "adminsession",
  "backupcode",
  "deviceid",
  "password",
  "totp",
  "totpcode",
  "jwt",
  "jwtsecret",
  "bearertoken",
  "accesstoken",
  "refreshtoken",
  "authorization"
]);

const FORBIDDEN_ROSTER_TOKEN_VALUE_RE =
  /(?:DLCREW1:|DLSPACE1:|\bdl_(?:eyJ[A-Za-z0-9_.-]+|[A-Za-z0-9_-]{12,}))/i;

export function findPackAuthViolation(value: unknown, depth = 0): string | null {
  if (depth > 16 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (FORBIDDEN_ROSTER_TOKEN_VALUE_RE.test(trimmed)) {
      return "LIVE CREW ACCESS TOKEN VALUE IS FORBIDDEN IN COMPANY PACKS";
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findPackAuthViolation(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return null;
    for (const key of Object.getOwnPropertyNames(value)) {
      if (
        key === "__proto__" ||
        key === "constructor" ||
        key === "prototype" ||
        FORBIDDEN_ROSTER_AUTH_KEY_NORM.has(
          key.trim().toLowerCase().replace(/_/g, "")
        )
      ) {
        return `FORBIDDEN CREDENTIAL FIELD "${key}" BLOCKED IN COMPANY PACK`;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && "value" in desc) {
        const hit = findPackAuthViolation(desc.value, depth + 1);
        if (hit) return hit;
      }
    }
  }
  return null;
}

export function sanitizeKnownCompanyFleets(
  list: readonly string[] | undefined
): string[] {
  return sortFleetCodes(
    (list ?? []).map((f) => normalizeFleetCode(f)).filter((f) => ALL_KNOWN_FLEETS.includes(f))
  );
}

export const PackCompanyProfileSchema = z
  .object({
    companyFleets: z
      .array(z.string().trim().min(1).max(32))
      .max(128)
      .optional()
      .default([])
      .transform(sanitizeKnownCompanyFleets),
    carrierFilter: z
      .string()
      .trim()
      .max(16)
      .nullable()
      .optional()
      .default(null)
      .transform((val) => (val ? (sanitizeCarrierFilterCodes([val])[0] ?? null) : null))
  })
  .strict();

export type ValidatedPackCompanyProfile = z.infer<
  typeof PackCompanyProfileSchema
>;

export const PackEtopsConfigSchema = z
  .object({
    mode: z.enum(["none", "by_tail"]),
    etopsAtaChapters: z
      .array(
        z
          .string()
          .trim()
          .refine((v) => normalizeEtopsAtaChapterCode(v) !== null, {
            message: "ETOPS ATA CHAPTER MUST BE A 2-DIGIT CODE (01–99)"
          })
      )
      .max(99)
      .optional()
      .default([])
      .transform((list) => normalizeEtopsAtaChaptersList(list))
  })
  .strict();

export type ValidatedPackEtopsConfig = z.infer<typeof PackEtopsConfigSchema>;

export const FleetRosterEntrySchema = z
  .object({
    tail: z.string().trim().min(2).max(16),
    nose: z.string().trim().max(12).optional(),
    fleet: z.string().trim().min(1).max(32),
    etops: z.boolean().optional().default(false)
  })
  .strict()
  .superRefine((entry, ctx) => {
    const normTail = normalizeAircraftLaunchTail(entry.tail);
    if (!normTail || !/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(normTail)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `INVALID TAIL NUMBER "${entry.tail}"`
      });
    }
    if (entry.nose !== undefined && entry.nose.trim() !== "") {
      if (!/^[A-Z0-9][A-Z0-9-]{0,11}$/i.test(entry.nose.trim())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `INVALID NOSE NUMBER "${entry.nose}" FOR "${entry.tail}"`
        });
      }
    }
    const normFleet = normalizeFleetCode(entry.fleet);
    if (!normFleet || !ALL_KNOWN_FLEETS.includes(normFleet)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `UNKNOWN FLEET TYPE "${entry.fleet}" FOR "${entry.tail}"`
      });
    }
  })
  .transform((entry) => {
    const noseClean = entry.nose?.trim().toUpperCase() ?? "";
    return {
      tail: normalizeAircraftLaunchTail(entry.tail),
      ...(noseClean ? { nose: noseClean } : {}),
      fleet: normalizeFleetCode(entry.fleet),
      etops: Boolean(entry.etops)
    };
  });

export type ValidatedFleetRosterEntry = z.infer<typeof FleetRosterEntrySchema>;

const FleetRosterFileObjectSchema = z
  .object({
    schema: z.literal(FLEET_ROSTER_SCHEMA).optional(),
    entries: z.array(FleetRosterEntrySchema).max(10_000).default([])
  })
  .strict();

export function dedupeAndSortFleetRoster(
  entries: readonly ValidatedFleetRosterEntry[]
): ValidatedFleetRosterEntry[] {
  const byTail = new Map<string, ValidatedFleetRosterEntry>();
  for (const item of entries) {
    if (item.tail) byTail.set(item.tail, item);
  }
  return Array.from(byTail.values()).sort((a, b) =>
    a.tail.localeCompare(b.tail)
  );
}

export function parseFleetRosterJsonStrict(
  rawInput: unknown
): ValidatedFleetRosterEntry[] {
  const authViolation = findPackAuthViolation(rawInput);
  if (authViolation) {
    throw new Error(authViolation);
  }
  const parsed = Array.isArray(rawInput)
    ? z.array(FleetRosterEntrySchema).max(10_000).safeParse(rawInput)
    : FleetRosterFileObjectSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues[0]?.message || "INVALID FLEET-ROSTER.JSON FILE"
    );
  }
  const list = Array.isArray(parsed.data) ? parsed.data : parsed.data.entries;
  return dedupeAndSortFleetRoster(list);
}

export function serializeFleetRosterJson(
  entries: readonly ValidatedFleetRosterEntry[]
): string {
  const clean = dedupeAndSortFleetRoster(entries).map((e) => ({
    tail: e.tail,
    ...(e.nose ? { nose: e.nose } : {}),
    fleet: e.fleet,
    etops: Boolean(e.etops)
  }));
  return JSON.stringify(
    {
      schema: FLEET_ROSTER_SCHEMA,
      entries: clean
    },
    null,
    2
  );
}

const trimStr = (max: number, min = 1) => z.string().trim().min(min).max(max);
const countInt = z.number().int().nonnegative().max(50_000);
const auditSha256Hex = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-f]{64}$/);

export const PackAuditApprovalSchema = z
  .object({
    status: z.literal("passed"),
    contentHash: auditSha256Hex,
    auditedBy: trimStr(80)
      .transform((s) => sanitizeUpperTitleField(s, 80))
      .refine((s) => s.length > 0, { message: "AUDITED BY IS REQUIRED" }),
    auditedAt: trimStr(64),
    findings: z
      .string()
      .max(2_000)
      .optional()
      .transform((s) => sanitizeProseDescription(s, 1_000) || undefined),
    signature: trimStr(1_024).optional(),
    keyId: trimStr(128).optional(),
    orgId: trimStr(128).optional()
  })
  .strict()
  .transform((a) => ({
    status: a.status,
    contentHash: a.contentHash,
    auditedBy: a.auditedBy,
    auditedAt: a.auditedAt,
    ...(a.findings ? { findings: a.findings } : {}),
    ...(a.signature ? { signature: a.signature } : {}),
    ...(a.keyId ? { keyId: a.keyId } : {}),
    ...(a.orgId ? { orgId: a.orgId } : {})
  }));

export type ValidatedPackAuditApproval = z.infer<typeof PackAuditApprovalSchema>;

const PackChangelogEntrySchema = z
  .object({
    version: trimStr(32),
    compiledAt: trimStr(64),
    previousVersion: trimStr(32).nullable().default(null),
    releaseNotes: z
      .string()
      .max(2_000)
      .optional()
      .transform((s) => sanitizeProseDescription(s, 600) || undefined),
    auditApproval: PackAuditApprovalSchema.optional(),
    counts: z.object({ added: countInt, updated: countInt, retired: countInt }).strict(),
    items: z
      .array(
        z
          .object({
            id: trimStr(120),
            change: z.enum(["added", "updated", "retired"]),
            category: z.enum(PACK_DELTA_SECTIONS),
            label: trimStr(120).transform((s) => sanitizeUpperTitleField(s, 120) || "ITEM"),
            detail: trimStr(200, 0)
              .optional()
              .transform((s) => (s ? sanitizeUpperTitleField(s, 200) : undefined)),
            fleets: z.array(trimStr(32)).max(128).optional(),
            stations: z.array(trimStr(8, 2)).max(200).optional()
          })
          .strict()
      )
      .max(300)
      .default([])
  })
  .strict();

const PackChangelogEnvelopeSchema = z
  .object({
    schema: z.literal(PACK_CHANGELOG_SCHEMA),
    packId: trimStr(64),
    entries: z.array(PackChangelogEntrySchema).max(MAX_PACK_CHANGELOG_RELEASES)
  })
  .strict();

export type ValidatedPackChangelogEntry = z.infer<typeof PackChangelogEntrySchema>;

export function parsePackChangelogStrict(
  rawInput: unknown
): ValidatedPackChangelogEntry[] {
  const authViolation = findPackAuthViolation(rawInput);
  if (authViolation) throw new Error(authViolation);
  const parsed = PackChangelogEnvelopeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || "INVALID CHANGELOG.JSON");
  }
  return parsed.data.entries;
}
