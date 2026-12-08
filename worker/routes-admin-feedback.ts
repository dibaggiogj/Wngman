import {
  checkEdgeRateLimit,
  isAllowedAdminEmail,
  signWngmanToken,
  verifyAdminPasswordPbkdf2,
  verifyAdminRequest,
  verifyTotpCode
} from "./auth";
import {
  AdminApiSettingsUpdateSchema,
  AdminCreateGroupSchema,
  AdminRotateGroupSchema,
  AdminSendTemplateSchema,
  AdminUpdateGroupSchema,
  invalidateGroupPolicyCache
} from "./crew-groups";
import { invalidateApiSettingsCache } from "./flight-settings-cache";
import {
  errorJson,
  getAdminDoStub,
  jsonResponse,
  type AdminCrewGroupRecord,
  type WorkerEnv
} from "./types";

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

interface InviteMetaDto {
  readonly groupId?: string;
  readonly version: number;
  readonly rotatedAt: string;
}

async function attachSignedGroupCrewToken(
  group: AdminCrewGroupRecord,
  jwtSecret: string
): Promise<AdminCrewGroupRecord & { readonly crewToken: string }> {
  const crewToken = await signWngmanToken(
    {
      role: "crew",
      g: group.groupId,
      v: group.activeVersion,
      iat: Date.now()
    },
    jwtSecret
  );
  return { ...group, crewToken };
}

export async function handlePublicFeedbackRoute(
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  if (request.method !== "POST") {
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!checkEdgeRateLimit(`feedback:${ip}`, 10, 60_000)) {
    return errorJson("FEEDBACK RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return errorJson("INVALID JSON PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
  }

  const rawCat = String(body.category ?? "FEEDBACK").trim().toUpperCase();
  if (rawCat !== "FEEDBACK" && rawCat !== "BUG" && rawCat !== "FEATURE") {
    return errorJson("INVALID FEEDBACK CATEGORY", "INVALID_CATEGORY", 400, request, env.APP_ENV);
  }

  const title = String(body.title ?? "").trim().slice(0, 120);
  const message = String(body.message ?? "").trim().slice(0, 2_500);
  const diagnostics = String(body.diagnostics ?? "").trim().slice(0, 4_000);
  const station = String(body.station ?? "---")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z-]/g, "")
    .slice(0, 4);
  const appVersion = String(body.appVersion ?? "2.0.0").trim().slice(0, 16);
  const severity = String(body.severity ?? "").trim().toUpperCase().slice(0, 12);

  const ratingsRaw =
    body.ratings && typeof body.ratings === "object"
      ? (body.ratings as Record<string, unknown>)
      : {};
  const cleanRatings: Record<string, number> = {};
  let hasRating = false;
  for (const [k, v] of Object.entries(ratingsRaw)) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 1 && n <= 5) {
      cleanRatings[k.slice(0, 24)] = Math.round(n);
      hasRating = true;
    }
  }

  if (!message && !title && !hasRating) {
    return errorJson(
      "SUBMISSION CANNOT BE EMPTY",
      "EMPTY_FEEDBACK",
      400,
      request,
      env.APP_ENV
    );
  }

  const adminStub = getAdminDoStub(env);
  const doRes = await adminStub.fetch("https://internal/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      category: rawCat,
      station: station || "---",
      appVersion,
      title,
      message,
      ...(severity ? { severity } : {}),
      ...(diagnostics ? { diagnostics } : {}),
      ...(hasRating ? { ratings: cleanRatings } : {})
    })
  });

  return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
}

export async function handleAdminRoutes(
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "");

  // 1. 3-Factor Owner Login (Email Allowlist + PBKDF2 Password + 6-Digit TOTP)
  if (path === "/api/admin/login" && request.method === "POST") {
    const ip = request.headers.get("CF-Connecting-IP") ?? "local";
    if (!checkEdgeRateLimit(`admin-login:${ip}`, 5, 60_000)) {
      return errorJson(
        "TOO MANY ADMIN LOGIN ATTEMPTS — WAIT 1 MINUTE",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }

    const jwtSecret = (env.JWT_SECRET ?? "").trim();
    const passHash = (env.ADMIN_PASSWORD_HASH ?? "").trim();
    const totpSecret = (env.ADMIN_TOTP_SECRET ?? "").trim();

    if (
      jwtSecret.length < 16 ||
      !env.ADMIN_EMAILS?.trim() ||
      !passHash ||
      !totpSecret
    ) {
      return errorJson(
        "OWNER ADMIN SECRETS NOT CONFIGURED",
        "ADMIN_UNCONFIGURED",
        503,
        request,
        env.APP_ENV
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      email?: unknown;
      password?: unknown;
      totpCode?: unknown;
    };

    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const totpCode = String(body.totpCode ?? "").trim();

    const [emailOk, passwordOk, totpOk] = await Promise.all([
      Promise.resolve(isAllowedAdminEmail(email, env)),
      verifyAdminPasswordPbkdf2(password, passHash),
      verifyTotpCode(totpCode, totpSecret)
    ]);

    if (!emailOk || !passwordOk || !totpOk) {
      return errorJson(
        "INVALID OWNER CREDENTIALS OR AUTHENTICATOR CODE",
        "ADMIN_AUTH_FAILED",
        403,
        request,
        env.APP_ENV
      );
    }

    const now = Date.now();
    const adminToken = await signWngmanToken(
      {
        role: "admin",
        email,
        iat: now,
        exp: now + ADMIN_SESSION_TTL_MS
      },
      jwtSecret
    );

    return jsonResponse(
      { ok: true, adminToken, email },
      200,
      request,
      env.APP_ENV
    );
  }

  // All remaining /api/admin/* endpoints require a verified Owner Admin session
  const adminCheck = await verifyAdminRequest(request, env);
  if (!adminCheck.ok) {
    return errorJson(
      adminCheck.error,
      adminCheck.code,
      adminCheck.status,
      request,
      env.APP_ENV
    );
  }

  const stub = getAdminDoStub(env);
  const jwtSecret = (env.JWT_SECRET ?? "").trim();

  if (path === "/api/admin/summary" && request.method === "GET") {
    const r = await stub.fetch("https://internal/summary");
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/feedback") {
    const targetUrl = `https://internal/feedback${url.search}`;
    const init: RequestInit = { method: request.method };
    if (request.method === "PUT") {
      init.headers = { "Content-Type": "application/json" };
      init.body = await request.text();
    }
    const r = await stub.fetch(targetUrl, init);
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/api-settings") {
    if (request.method === "GET") {
      const r = await stub.fetch("https://internal/api-settings");
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    if (request.method === "PUT" || request.method === "POST") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminApiSettingsUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID API SETTINGS", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch("https://internal/api-settings", {
        method: request.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      if (r.ok) {
        await invalidateApiSettingsCache();
      }
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
  }

  if (path === "/api/admin/costs" && request.method === "GET") {
    const r = await stub.fetch("https://internal/costs");
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/costs/entry") {
    const targetUrl = `https://internal/costs/entry${url.search}`;
    const init: RequestInit = { method: request.method };
    if (request.method === "POST") {
      const rawBody = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify({ ...rawBody, created_by: adminCheck.email });
    }
    const r = await stub.fetch(targetUrl, init);
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  // Multi-Group Crew QR & Security Management (3FA Admin Only)
  if (path === "/api/admin/crew-groups" && request.method === "GET") {
    const r = await stub.fetch("https://internal/groups");
    const data = (await r.json()) as { groups?: readonly AdminCrewGroupRecord[] };
    const withTokens = await Promise.all(
      (data.groups ?? []).map((g) => attachSignedGroupCrewToken(g, jwtSecret))
    );
    return jsonResponse({ groups: withTokens }, 200, request, env.APP_ENV);
  }

  if (path === "/api/admin/crew-groups" && request.method === "POST") {
    const raw = await request.json().catch(() => null);
    const parsed = AdminCreateGroupSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID GROUP PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch("https://internal/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data)
    });
    const resData = (await r.json()) as {
      ok?: boolean;
      group?: AdminCrewGroupRecord;
      error?: string;
      code?: string;
    };
    if (!r.ok || !resData.group) {
      return errorJson(
        resData.error ?? "CREATE GROUP FAILED",
        resData.code ?? "BAD_REQUEST",
        r.status,
        request,
        env.APP_ENV
      );
    }
    await invalidateGroupPolicyCache();
    return jsonResponse(
      { ok: true, group: await attachSignedGroupCrewToken(resData.group, jwtSecret) },
      200,
      request,
      env.APP_ENV
    );
  }

  const groupRouteMatch =
    /^\/api\/admin\/crew-groups\/([A-Za-z0-9_-]{2,24})(?:\/(rotate|end-grace))?$/.exec(
      path
    );
  if (groupRouteMatch) {
    const groupId = groupRouteMatch[1]!.toUpperCase();
    const subAction = groupRouteMatch[2];

    if (!subAction && request.method === "PUT") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminUpdateGroupSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID GROUP SETTINGS", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch(`https://internal/groups/${groupId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      const resData = (await r.json()) as {
        group?: AdminCrewGroupRecord;
        error?: string;
        code?: string;
      };
      if (!r.ok || !resData.group) {
        return errorJson(
          resData.error ?? "UPDATE GROUP FAILED",
          resData.code ?? "BAD_REQUEST",
          r.status,
          request,
          env.APP_ENV
        );
      }
      await invalidateGroupPolicyCache();
      return jsonResponse(
        { ok: true, group: await attachSignedGroupCrewToken(resData.group, jwtSecret) },
        200,
        request,
        env.APP_ENV
      );
    }

    if (subAction === "rotate" && request.method === "POST") {
      const raw = await request.json().catch(() => ({}));
      const parsed = AdminRotateGroupSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID ROTATE OPTIONS", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch(`https://internal/groups/${groupId}/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      const resData = (await r.json()) as {
        group?: AdminCrewGroupRecord;
        error?: string;
        code?: string;
      };
      if (!r.ok || !resData.group) {
        return errorJson(
          resData.error ?? "ROTATE FAILED",
          resData.code ?? "GROUP_NOT_FOUND",
          r.status,
          request,
          env.APP_ENV
        );
      }
      await invalidateGroupPolicyCache();
      return jsonResponse(
        { ok: true, group: await attachSignedGroupCrewToken(resData.group, jwtSecret) },
        200,
        request,
        env.APP_ENV
      );
    }

    if (subAction === "end-grace" && request.method === "POST") {
      const r = await stub.fetch(`https://internal/groups/${groupId}/end-grace`, {
        method: "POST"
      });
      const resData = (await r.json()) as {
        group?: AdminCrewGroupRecord;
        error?: string;
        code?: string;
      };
      if (!r.ok || !resData.group) {
        return errorJson(
          resData.error ?? "END GRACE FAILED",
          resData.code ?? "GROUP_NOT_FOUND",
          r.status,
          request,
          env.APP_ENV
        );
      }
      await invalidateGroupPolicyCache();
      return jsonResponse(
        { ok: true, group: await attachSignedGroupCrewToken(resData.group, jwtSecret) },
        200,
        request,
        env.APP_ENV
      );
    }
  }

  if (path === "/api/admin/send-template") {
    if (request.method === "GET") {
      const r = await stub.fetch("https://internal/send-template");
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    if (request.method === "PUT" || request.method === "POST") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminSendTemplateSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID SEND TEMPLATE", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch("https://internal/send-template", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
  }

  if (path === "/api/admin/crew-qr" && request.method === "GET") {
    const r = await stub.fetch("https://internal/invite-version");
    const meta = (await r.json()) as InviteMetaDto;
    const crewToken = await signWngmanToken(
      {
        role: "crew",
        ...(meta.groupId ? { g: meta.groupId } : {}),
        v: meta.version,
        iat: Date.now()
      },
      jwtSecret
    );
    return jsonResponse(
      {
        inviteVersion: meta.version,
        rotatedAt: meta.rotatedAt,
        crewToken
      },
      200,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/admin/rotate-crew" && request.method === "POST") {
    const r = await stub.fetch("https://internal/rotate-invite", {
      method: "POST"
    });
    const meta = (await r.json()) as InviteMetaDto;
    await invalidateGroupPolicyCache();
    const crewToken = await signWngmanToken(
      {
        role: "crew",
        ...(meta.groupId ? { g: meta.groupId } : {}),
        v: meta.version,
        iat: Date.now()
      },
      jwtSecret
    );
    return jsonResponse(
      {
        inviteVersion: meta.version,
        rotatedAt: meta.rotatedAt,
        crewToken
      },
      200,
      request,
      env.APP_ENV
    );
  }

  return errorJson("ADMIN ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
