import { z } from "zod";
import { errorJson, jsonResponse } from "./types";

export const RATING_KEYS = [
  "overall",
  "safety",
  "voice",
  "library",
  "speed"
] as const;

const RatingScoreSchema = z.number().int().min(1).max(5);

export const PublicFeedbackRatingsSchema = z
  .object({
    overall: RatingScoreSchema.optional(),
    safety: RatingScoreSchema.optional(),
    voice: RatingScoreSchema.optional(),
    library: RatingScoreSchema.optional(),
    speed: RatingScoreSchema.optional()
  })
  .strict();

export const PublicFeedbackBodySchema = z.object({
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
});

export const AdminFeedbackStatusUpdateSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(3)
      .max(96)
      .regex(/^[A-Za-z0-9_-]+$/),
    status: z
      .string()
      .trim()
      .transform((s) => s.toUpperCase())
      .refine(
        (s) =>
          s === "OPEN" ||
          s === "IN_PROGRESS" ||
          s === "RESOLVED" ||
          s === "ARCHIVED",
        { message: "INVALID FEEDBACK STATUS" }
      )
  })
  .strict();

export const AdminCostEntryBodySchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{3,96}$/)
      .optional(),
    billing_month: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}$/)
      .optional(),
    vendor: z.string().trim().min(1).max(64),
    billing_date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    invoice_ref: z.string().trim().max(64).optional(),
    amount: z.number().finite().min(0).max(1_000_000),
    status: z
      .string()
      .trim()
      .transform((s) => s.toUpperCase())
      .refine(
        (s) =>
          s === "UNSUBMITTED" ||
          s === "SUBMITTED" ||
          s === "REIMBURSED" ||
          s === "PAID",
        { message: "INVALID COST STATUS" }
      )
      .optional(),
    notes: z.string().max(240).optional()
  })
  .strict();

export interface AdminDoSecurityState {
  sessionVersion: number;
  lastTotpStep: number;
  failCount: number;
  lockedUntil: number;
}

const ADMIN_SECURITY_KV_KEY = "admin_3fa_security_v1";
const ADMIN_LOCKOUT_MAX_FAILS = 5;
const ADMIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export function readAdminSecurityState(
  getKv: <T>(key: string, fallback: T) => T
): AdminDoSecurityState {
  const raw = getKv<Partial<AdminDoSecurityState>>(ADMIN_SECURITY_KV_KEY, {});
  return {
    sessionVersion: Math.max(1, Math.floor(Number(raw.sessionVersion) || 1)),
    lastTotpStep: Math.max(0, Math.floor(Number(raw.lastTotpStep) || 0)),
    failCount: Math.max(0, Math.floor(Number(raw.failCount) || 0)),
    lockedUntil: Math.max(0, Math.floor(Number(raw.lockedUntil) || 0))
  };
}

export async function handleAdminDoAuthSubroute(
  path: string,
  request: Request,
  getKv: <T>(key: string, fallback: T) => T,
  setKv: (key: string, value: unknown) => void
): Promise<Response | null> {
  if (!path.startsWith("/admin-auth/")) return null;
  const now = Date.now();
  const state = readAdminSecurityState(getKv);

  if (path === "/admin-auth/state" && request.method === "GET") {
    return jsonResponse({
      sessionVersion: state.sessionVersion,
      lockedUntil: state.lockedUntil > now ? state.lockedUntil : 0
    });
  }

  if (path === "/admin-auth/record-failure" && request.method === "POST") {
    if (state.lockedUntil > now) {
      return errorJson(
        "TOO MANY ADMIN LOGIN FAILURES — WAIT 15 MINUTES",
        "RATE_LIMITED",
        429
      );
    }
    const nextFails = state.failCount + 1;
    const nextLockedUntil =
      nextFails >= ADMIN_LOCKOUT_MAX_FAILS ? now + ADMIN_LOCKOUT_WINDOW_MS : 0;
    const updated: AdminDoSecurityState = {
      ...state,
      failCount: nextLockedUntil > 0 ? 0 : nextFails,
      lockedUntil: nextLockedUntil
    };
    setKv(ADMIN_SECURITY_KV_KEY, updated);
    if (nextLockedUntil > 0) {
      return errorJson(
        "TOO MANY ADMIN LOGIN FAILURES — WAIT 15 MINUTES",
        "RATE_LIMITED",
        429
      );
    }
    return jsonResponse({ ok: true, failCount: nextFails });
  }

  if (path === "/admin-auth/complete-login" && request.method === "POST") {
    if (state.lockedUntil > now) {
      return errorJson(
        "TOO MANY ADMIN LOGIN FAILURES — WAIT 15 MINUTES",
        "RATE_LIMITED",
        429
      );
    }
    const body = (await request.json().catch(() => ({}))) as {
      totpStep?: unknown;
    };
    const totpStep = Math.floor(Number(body.totpStep) || 0);
    if (totpStep <= 0 || totpStep <= state.lastTotpStep) {
      return errorJson(
        "AUTHENTICATOR CODE ALREADY USED — WAIT FOR NEXT 30S CODE",
        "ADMIN_TOTP_REPLAYED",
        403
      );
    }
    const updated: AdminDoSecurityState = {
      sessionVersion: state.sessionVersion,
      lastTotpStep: totpStep,
      failCount: 0,
      lockedUntil: 0
    };
    setKv(ADMIN_SECURITY_KV_KEY, updated);
    return jsonResponse({
      ok: true,
      sessionVersion: updated.sessionVersion
    });
  }

  if (path === "/admin-auth/logout" && request.method === "POST") {
    const updated: AdminDoSecurityState = {
      ...state,
      sessionVersion: state.sessionVersion + 1
    };
    setKv(ADMIN_SECURITY_KV_KEY, updated);
    return jsonResponse({
      ok: true,
      sessionVersion: updated.sessionVersion
    });
  }

  return errorJson("NOT_FOUND", "NOT_FOUND", 404);
}
