import {
  importHmacSigningKey,
  signDownLockToken,
  signDownLockTokenWithKey
} from "./auth";
import {
  AdminCreateGroupSchema,
  AdminRotateGroupSchema,
  AdminSendTemplateSchema,
  AdminUpdateGroupSchema,
  invalidateGroupPolicyCache
} from "./crew-groups";
import {
  errorJson,
  jsonResponse,
  normalizeAppEnv,
  type AdminCrewGroupRecord,
  type WorkerEnv
} from "./types";

export interface InviteMetaDto {
  readonly groupId?: string;
  readonly version: number;
  readonly rotatedAt: string;
}

export async function attachSignedGroupCrewToken(
  group: AdminCrewGroupRecord,
  jwtSecret: string,
  appEnv?: string
): Promise<AdminCrewGroupRecord & { readonly crewToken: string }> {
  const crewToken = await signDownLockToken(
    {
      role: "crew",
      typ: "crew_invite",
      env: normalizeAppEnv(appEnv),
      g: group.groupId,
      v: group.activeVersion,
      iat: Date.now()
    },
    jwtSecret
  );
  return { ...group, crewToken };
}

export async function handleAdminCrewGroupSubroutes(params: {
  readonly path: string;
  readonly request: Request;
  readonly env: WorkerEnv;
  readonly stub: DurableObjectStub;
  readonly jwtSecret: string;
}): Promise<Response | null> {
  const { path, request, env, stub, jwtSecret } = params;

  if (path === "/api/admin/crew-groups" && request.method === "GET") {
    const r = await stub.fetch("https://internal/groups");
    const data = (await r.json()) as { groups?: readonly AdminCrewGroupRecord[] };
    const signingKey = await importHmacSigningKey(jwtSecret);
    const safeEnv = normalizeAppEnv(env.APP_ENV);
    const now = Date.now();
    const withTokens = await Promise.all(
      (data.groups ?? []).map(async (g) => ({
        ...g,
        crewToken: await signDownLockTokenWithKey(
          {
            role: "crew",
            typ: "crew_invite",
            env: safeEnv,
            g: g.groupId,
            v: g.activeVersion,
            iat: now
          },
          signingKey
        )
      }))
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
    await invalidateGroupPolicyCache(env.APP_ENV);
    return jsonResponse(
      {
        ok: true,
        group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
      },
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
      await invalidateGroupPolicyCache(env.APP_ENV);
      return jsonResponse(
        {
          ok: true,
          group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
        },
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
      await invalidateGroupPolicyCache(env.APP_ENV);
      return jsonResponse(
        {
          ok: true,
          group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
        },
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
      await invalidateGroupPolicyCache(env.APP_ENV);
      return jsonResponse(
        {
          ok: true,
          group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
        },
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
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
  }

  if (path === "/api/admin/crew-qr" && request.method === "GET") {
    const r = await stub.fetch("https://internal/invite-version");
    const meta = (await r.json()) as InviteMetaDto;
    const crewToken = await signDownLockToken(
      {
        role: "crew",
        typ: "crew_invite",
        env: normalizeAppEnv(env.APP_ENV),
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
    await invalidateGroupPolicyCache(env.APP_ENV);
    const crewToken = await signDownLockToken(
      {
        role: "crew",
        typ: "crew_invite",
        env: normalizeAppEnv(env.APP_ENV),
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

  return null;
}
