import { z } from "zod";
import {
  PublicFeedbackRatingsSchema,
  RATING_KEYS
} from "./do-admin-helpers";

export const MAX_FEEDBACK_BODY_BYTES = 12_288;
export const FEEDBACK_RETENTION_CAP = 150;
export const REPORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const FEEDBACK_AREA_ENUM = [
  "HOME",
  "AIRCRAFT",
  "CREW COMMS",
  "LIBRARY",
  "WEATHER",
  "TOOL BOX",
  "BACKUP / PACK",
  "PROFILE / OTHER"
] as const;

const SERVER_SCRUB_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bdl_[A-Za-z0-9._~+/=-]{4,}/gi,
  /\bDL[A-Z]{3,6}1:[^\s"'`,;)\]]+/gi,
  /\bDL-[A-Z0-9]{4,6}-[A-Z0-9]{4,6}\b/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /\bN[1-9](?:\d{2,4}[A-Z]{0,2}|\d{0,3}[A-Z]{1,2})\b/g,
  /\b(?:C-[FG][A-Z]{3}|[0-9A-Z]{1,2}-[A-Z]{3,4}|[GDFB]-[0-9A-Z]{4}|JA\d{3}[0-9A-Z]|HL\d{4})\b/g
];

export function scrubServerFeedbackText(raw: string, maxLen = 2_000): string {
  let out = raw;
  for (const re of SERVER_SCRUB_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out.trim().slice(0, maxLen);
}

export function generateFeedbackReportCode(): string {
  const rand = new Uint8Array(4);
  crypto.getRandomValues(rand);
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    suffix += REPORT_CODE_ALPHABET[rand[i]! % REPORT_CODE_ALPHABET.length]!;
  }
  return `DL-${suffix}`;
}

const DiagnosticBreadcrumbSchema = z
  .object({
    event: z.string().max(160),
    atUtc: z.string().max(24)
  })
  .strict();

const DiagnosticErrorSchema = z
  .object({
    scope: z.string().max(40),
    code: z.string().max(64),
    detail: z.string().max(160).optional(),
    status: z.number().int().min(0).max(999).optional(),
    atUtc: z.string().max(24)
  })
  .strict();

const ApiCorrelationSchema = z
  .object({
    path: z.string().max(120),
    status: z.number().int().min(0).max(999),
    cfRay: z.string().max(64).nullable(),
    requestId: z.string().max(64).nullable(),
    atUtc: z.string().max(24)
  })
  .strict();

export const StructuredDiagnosticsSchema = z
  .object({
    build: z.string().max(32),
    env: z.enum(["prod", "staging"]),
    swState: z.enum(["active", "waiting", "none"]),
    swCacheVersion: z.string().max(32),
    platform: z.string().max(64),
    displayMode: z.enum(["STANDALONE", "BROWSER_TAB"]).optional(),
    viewport: z.string().max(48),
    uiScale: z.number().min(50).max(200),
    theme: z.enum(["dark", "light", "stealth"]),
    online: z.boolean(),
    storageBackend: z.enum(["opfs", "idb_fallback"]),
    storagePersisted: z.boolean().nullable(),
    quotaPct: z.number().min(0).max(100).nullable(),
    usedMb: z.string().max(24).optional(),
    privateMode: z.boolean(),
    lastBackupDaysAgo: z.number().int().min(0).max(100_000).nullable(),
    activePage: z.string().max(40),
    activeModal: z.string().max(48).nullable(),
    openTailsCount: z.number().int().min(0).max(64),
    libraryDocsCount: z.number().int().min(0).max(100_000),
    tasksCount: z.number().int().min(0).max(100_000),
    pendingOutboxCount: z.number().int().min(0).max(10_000),
    commsState: z.enum(["locked", "offline", "live"]),
    voiceMode: z.enum(["idle", "ptt", "hotmic", "pocket-lock"]),
    companyPackInstalled: z.boolean(),
    companyPackSchemaVersion: z.number().int().min(1).max(99).nullable(),
    etopsEnabled: z.boolean(),
    breadcrumbs: z.array(DiagnosticBreadcrumbSchema).max(25),
    errors: z.array(DiagnosticErrorSchema).max(15),
    apiCorrelation: ApiCorrelationSchema.nullable()
  })
  .strict();

export type ValidatedStructuredDiagnostics = z.infer<
  typeof StructuredDiagnosticsSchema
>;

export function scrubStructuredDiagnostics(
  diag: ValidatedStructuredDiagnostics
): ValidatedStructuredDiagnostics {
  return {
    ...diag,
    build: scrubServerFeedbackText(diag.build, 32),
    swCacheVersion: scrubServerFeedbackText(diag.swCacheVersion, 32),
    platform: scrubServerFeedbackText(diag.platform, 64),
    viewport: scrubServerFeedbackText(diag.viewport, 48),
    ...(diag.usedMb ? { usedMb: scrubServerFeedbackText(diag.usedMb, 24) } : {}),
    activePage: scrubServerFeedbackText(diag.activePage, 40),
    activeModal: diag.activeModal
      ? scrubServerFeedbackText(diag.activeModal, 48)
      : null,
    breadcrumbs: diag.breadcrumbs.map((b) => ({
      event: scrubServerFeedbackText(b.event, 120),
      atUtc: scrubServerFeedbackText(b.atUtc, 24)
    })),
    errors: diag.errors.map((e) => ({
      scope: scrubServerFeedbackText(e.scope, 32),
      code: scrubServerFeedbackText(e.code, 56),
      ...(e.detail ? { detail: scrubServerFeedbackText(e.detail, 140) } : {}),
      ...(e.status !== undefined ? { status: e.status } : {}),
      atUtc: scrubServerFeedbackText(e.atUtc, 24)
    })),
    apiCorrelation: diag.apiCorrelation
      ? {
          path: scrubServerFeedbackText(diag.apiCorrelation.path, 96),
          status: diag.apiCorrelation.status,
          cfRay: diag.apiCorrelation.cfRay
            ? diag.apiCorrelation.cfRay.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48)
            : null,
          requestId: diag.apiCorrelation.requestId
            ? diag.apiCorrelation.requestId
                .replace(/[^A-Za-z0-9_-]/g, "")
                .slice(0, 48)
            : null,
          atUtc: scrubServerFeedbackText(diag.apiCorrelation.atUtc, 24)
        }
      : null
  };
}

const StructuredFeedbackBodySchema = z
  .object({
    type: z.enum(["bug", "suggestion"]),
    area: z.enum(FEEDBACK_AREA_ENUM).optional(),
    flags: z
      .object({
        offline: z.boolean().optional(),
        always: z.boolean().optional()
      })
      .strict()
      .optional(),
    description: z.string().trim().min(1).max(2_000),
    diagnostics: z
      .union([StructuredDiagnosticsSchema, z.string().max(6_000)])
      .optional(),
    deviceId: z.string().max(64).optional()
  })
  .strict();

const LegacyFeedbackBodySchema = z
  .object({
    category: z
      .string()
      .trim()
      .transform((s) => s.toUpperCase())
      .refine((s) => s === "FEEDBACK" || s === "BUG" || s === "FEATURE", {
        message: "INVALID FEEDBACK CATEGORY"
      })
      .optional(),
    title: z.string().max(200).optional(),
    message: z.string().max(3_000).optional(),
    diagnostics: z.string().max(5_000).optional(),
    station: z.string().max(12).optional(),
    appVersion: z.string().max(24).optional(),
    severity: z.string().max(24).optional(),
    deviceId: z.string().max(64).optional(),
    ratings: PublicFeedbackRatingsSchema.optional()
  })
  .strict();

export type FeedbackParseOutcome =
  | {
      readonly ok: true;
      readonly deviceId: string;
      readonly reportCode: string;
      readonly record: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly status: 400;
      readonly code: string;
      readonly error: string;
    };

export function parseAndNormalizePublicFeedback(
  rawBody: unknown
): FeedbackParseOutcome {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return {
      ok: false,
      status: 400,
      code: "BAD_REQUEST",
      error: "INVALID FEEDBACK PAYLOAD"
    };
  }

  const obj = rawBody as Record<string, unknown>;
  if ("type" in obj) {
    const parsed = StructuredFeedbackBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return {
        ok: false,
        status: 400,
        code: "BAD_REQUEST",
        error: "INVALID FEEDBACK PAYLOAD"
      };
    }
    const data = parsed.data;
    const reportCode = generateFeedbackReportCode();
    const description = scrubServerFeedbackText(data.description, 2_000);
    if (!description) {
      return {
        ok: false,
        status: 400,
        code: "EMPTY_FEEDBACK",
        error: "SUBMISSION CANNOT BE EMPTY"
      };
    }
    const scrubbedDiag =
      data.diagnostics === undefined
        ? undefined
        : typeof data.diagnostics === "string"
          ? scrubServerFeedbackText(data.diagnostics, 4_000)
          : scrubStructuredDiagnostics(data.diagnostics);
    const buildId =
      typeof scrubbedDiag === "object" && scrubbedDiag?.build
        ? scrubbedDiag.build
        : "2.0.0";
    const flags =
      data.flags && (data.flags.offline || data.flags.always)
        ? {
            ...(data.flags.offline ? { offline: true } : {}),
            ...(data.flags.always ? { always: true } : {})
          }
        : undefined;

    return {
      ok: true,
      deviceId: (data.deviceId ?? "").trim().slice(0, 48),
      reportCode,
      record: {
        reportCode,
        type: data.type,
        category: data.type === "bug" ? "BUG" : "FEATURE",
        ...(data.area ? { area: data.area } : {}),
        ...(flags ? { flags } : {}),
        description,
        message: description,
        appVersion: buildId,
        ...(scrubbedDiag !== undefined ? { diagnostics: scrubbedDiag } : {})
      }
    };
  }

  const legacy = LegacyFeedbackBodySchema.safeParse(rawBody);
  if (!legacy.success) {
    const issueMsg = legacy.error.issues[0]?.message ?? "";
    const isCatErr = issueMsg.includes("CATEGORY");
    return {
      ok: false,
      status: 400,
      code: isCatErr ? "INVALID_CATEGORY" : "BAD_REQUEST",
      error: isCatErr ? "INVALID FEEDBACK CATEGORY" : "INVALID FEEDBACK PAYLOAD"
    };
  }

  const body = legacy.data;
  const rawCat = body.category ?? "FEEDBACK";
  const title = scrubServerFeedbackText(body.title ?? "", 120);
  const message = scrubServerFeedbackText(body.message ?? "", 2_500);
  const diagnostics = scrubServerFeedbackText(body.diagnostics ?? "", 4_000);
  const appVersion = scrubServerFeedbackText(body.appVersion ?? "2.0.0", 24);
  const severity = (body.severity ?? "").trim().toUpperCase().slice(0, 12);

  const cleanRatings: Record<string, number> = {};
  let hasRating = false;
  if (body.ratings) {
    for (const k of RATING_KEYS) {
      const n = body.ratings[k];
      if (typeof n === "number" && n >= 1 && n <= 5) {
        cleanRatings[k] = n;
        hasRating = true;
      }
    }
  }
  if (!message && !title && !hasRating) {
    return {
      ok: false,
      status: 400,
      code: "EMPTY_FEEDBACK",
      error: "SUBMISSION CANNOT BE EMPTY"
    };
  }

  const reportCode = generateFeedbackReportCode();
  return {
    ok: true,
    deviceId: (body.deviceId ?? "").trim().slice(0, 48),
    reportCode,
    record: {
      reportCode,
      category: rawCat,
      type: rawCat === "BUG" ? "bug" : "suggestion",
      appVersion,
      ...(title ? { title } : {}),
      ...(message ? { description: message, message } : {}),
      ...(severity ? { severity } : {}),
      ...(diagnostics ? { diagnostics } : {}),
      ...(hasRating ? { ratings: cleanRatings } : {})
    }
  };
}
