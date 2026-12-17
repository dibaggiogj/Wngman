export type LatencyBucket = "<50ms" | "50-200ms" | "200-1000ms" | ">1000ms";

export type ObservedDoClass =
  | "CrewRoomDO"
  | "StationHubDO"
  | "GlobalAdminDO"
  | "CrewSpaceDO"
  | null;

export interface WorkerErrorLogEvent {
  readonly event: "worker_error";
  readonly route: string;
  readonly status: number;
  readonly errorCode: string;
  readonly latencyBucket: LatencyBucket;
  readonly doClass: ObservedDoClass;
  readonly requestId: string;
}

const EXACT_ALLOWED_ROUTES = new Set<string>([
  "/",
  "/api/health",
  "/api/flight",
  "/api/weather",
  "/api/feedback",
  "/api/crew/unlock",
  "/api/crew/checkin",
  "/api/room/ws",
  "/api/room/status",
  "/api/room/ws-ticket",
  "/api/lobbies/status",
  "/api/lobbies/create",
  "/api/aircraft/board",
  "/api/aircraft/watch",
  "/api/aircraft/watch-ticket",
  "/api/aircraft/join",
  "/api/aircraft/sync",
  "/api/aircraft/leave",
  "/api/aircraft/update",
  "/api/aircraft/close",
  "/api/voice/turn",
  "/api/voice/turn-credentials",
  "/api/voice/sfu/session",
  "/api/voice/sfu/tracks",
  "/api/voice/sfu/tracks/new",
  "/api/voice/sfu/renegotiate",
  "/api/voice/sfu/tracks/close",
  "/api/voice/sfu/close",
  "/api/admin/login",
  "/api/admin/logout",
  "/api/admin/summary",
  "/api/admin/feedback",
  "/api/admin/api-settings",
  "/api/admin/costs",
  "/api/admin/costs/entry",
  "/api/admin/crew-groups",
  "/api/admin/send-template",
  "/api/admin/crew-qr",
  "/api/admin/rotate-crew",
  "/api/admin/trial-settings",
  "/api/admin/orgs",
  "/api/portal/login",
  "/api/portal/logout",
  "/api/portal/auth/discover",
  "/api/portal/auth/sso/login",
  "/api/portal/auth/sso/start",
  "/api/portal/auth/sso/callback",
  "/api/portal/auth/sso/exchange",
  "/api/portal/sso/config",
  "/api/portal/sso/domains/challenge",
  "/api/portal/sso/domains/verify",
  "/api/portal/sso/domains/remove",
  "/api/portal/sso/test-connection",
  "/api/portal/invite/inspect",
  "/api/portal/invite/accept",
  "/api/portal/bootstrap",
  "/api/portal/send-template",
  "/api/portal/users/invite",
  "/api/portal/governance",
  "/api/portal/keys/rotate",
  "/api/portal/audit-sign",
  "/api/portal/audit-log",
  "/api/pass/challenge",
  "/api/pass/trial",
  "/api/pass/rehydrate",
  "/api/pass/link-device",
  "/api/pass/refresh",
  "/api/spaces/create",
  "/api/spaces/join",
  "/api/spaces/rotate",
  "/api/spaces/leave"
]);

const SYNTHETIC_INTERNAL_ROUTES = new Set<string>([
  "scheduled:gridpoint_refresh",
  "do:crew_room",
  "do:station_hub",
  "do:global_admin",
  "do:crew_space"
]);

const PARAMETERIZED_ROUTE_RULES: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly template: string;
}> = [
  { pattern: /^\/api\/tiles\/.+$/i, template: "/api/tiles/:layer/:z/:x/:y" },
  { pattern: /^\/api\/faa-shard\/[^/]+$/i, template: "/api/faa-shard/:prefix" },
  {
    pattern: /^\/api\/admin\/crew-groups\/[^/]+\/rotate$/i,
    template: "/api/admin/crew-groups/:groupId/rotate"
  },
  {
    pattern: /^\/api\/admin\/crew-groups\/[^/]+\/end-grace$/i,
    template: "/api/admin/crew-groups/:groupId/end-grace"
  },
  {
    pattern: /^\/api\/admin\/crew-groups\/[^/]+\/qr$/i,
    template: "/api/admin/crew-groups/:groupId/qr"
  },
  {
    pattern: /^\/api\/admin\/crew-groups\/[^/]+$/i,
    template: "/api/admin/crew-groups/:groupId"
  },
  {
    pattern: /^\/api\/admin\/feedback\/[^/]+$/i,
    template: "/api/admin/feedback/:id"
  },
  {
    pattern: /^\/api\/admin\/costs\/[^/]+$/i,
    template: "/api/admin/costs/:id"
  },
  {
    pattern: /^\/api\/admin\/orgs\/[^/]+\/users\/[^/]+\/reset$/i,
    template: "/api/admin/orgs/:orgId/users/:userId/reset"
  },
  {
    pattern: /^\/api\/admin\/orgs\/[^/]+\/sso-break-glass$/i,
    template: "/api/admin/orgs/:orgId/sso-break-glass"
  },
  {
    pattern: /^\/api\/admin\/orgs\/[^/]+\/invite$/i,
    template: "/api/admin/orgs/:orgId/invite"
  },
  {
    pattern: /^\/api\/admin\/orgs\/[^/]+$/i,
    template: "/api/admin/orgs/:orgId"
  },
  {
    pattern: /^\/api\/portal\/spaces\/[^/]+\/rotate$/i,
    template: "/api/portal/spaces/:spaceId/rotate"
  },
  {
    pattern: /^\/api\/portal\/spaces\/[^/]+\/end-grace$/i,
    template: "/api/portal/spaces/:spaceId/end-grace"
  },
  {
    pattern: /^\/api\/portal\/spaces\/[^/]+\/freeze$/i,
    template: "/api/portal/spaces/:spaceId/freeze"
  },
  {
    pattern: /^\/api\/portal\/spaces\/[^/]+$/i,
    template: "/api/portal/spaces/:spaceId"
  },
  {
    pattern: /^\/api\/portal\/users\/[^/]+$/i,
    template: "/api/portal/users/:userId"
  },
  {
    pattern: /^\/api\/pass\/[^/]+$/i,
    template: "/api/pass/:action"
  },
  {
    pattern: /^\/api\/spaces\/[^/]+$/i,
    template: "/api/spaces/:action"
  }
];

const KNOWN_SINGLE_WORD_CODES = new Set<string>([
  "UNAUTHORIZED",
  "FORBIDDEN",
  "CONFLICT",
  "LOCKED",
  "EXPIRED",
  "TIMEOUT",
  "UNAVAILABLE"
]);

const CF_RAY_PATTERN = /^[0-9a-f]{8,32}(?:-[A-Z0-9]{3,8})?$/i;
const VALID_X_REQUEST_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|req_[0-9a-f]{16,32})$/i;

const responseErrorCodeTag = new WeakMap<Response, string>();
const responseDoClassTag = new WeakMap<Response, Exclude<ObservedDoClass, null>>();

export function tagObservedErrorResponse(
  response: Response,
  code: string,
  doClass?: Exclude<ObservedDoClass, null>
): Response {
  responseErrorCodeTag.set(response, code);
  if (doClass) {
    responseDoClassTag.set(response, doClass);
  }
  return response;
}

export function wrapObservedDoStub(
  stub: DurableObjectStub,
  doClass: Exclude<ObservedDoClass, null>
): DurableObjectStub {
  return new Proxy(stub, {
    get(target, prop, receiver) {
      if (prop === "fetch") {
        return async (
          input: RequestInfo | URL,
          init?: RequestInit
        ): Promise<Response> => {
          const res = await target.fetch(input, init);
          if (res.status >= 400) {
            responseDoClassTag.set(res, doClass);
          }
          return res;
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

export function normalizeObservedRoute(rawUrlOrPath: string): string {
  const trimmed = rawUrlOrPath.trim();
  if (SYNTHETIC_INTERNAL_ROUTES.has(trimmed)) {
    return trimmed;
  }

  let pathname = trimmed;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return "/*";
    }
  } else {
    const qIdx = pathname.indexOf("?");
    if (qIdx !== -1) pathname = pathname.slice(0, qIdx);
    const hIdx = pathname.indexOf("#");
    if (hIdx !== -1) pathname = pathname.slice(0, hIdx);
  }

  const normalized = (pathname.replace(/\/+$/, "") || "/").toLowerCase();
  if (EXACT_ALLOWED_ROUTES.has(normalized)) {
    return normalized;
  }
  for (const rule of PARAMETERIZED_ROUTE_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.template;
    }
  }
  if (normalized === "/api" || normalized.startsWith("/api/")) {
    return "/api/*";
  }
  return "/*";
}

export function computeLatencyBucket(elapsedMs: number): LatencyBucket {
  const safeMs = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  if (safeMs < 50) return "<50ms";
  if (safeMs <= 200) return "50-200ms";
  if (safeMs <= 1_000) return "200-1000ms";
  return ">1000ms";
}

function mintServerRequestId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let hex = "req_";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

export function resolveObservedRequestId(request: Request | null): string {
  if (request) {
    const cfRay = (request.headers.get("cf-ray") ?? "").trim();
    if (cfRay && CF_RAY_PATTERN.test(cfRay)) {
      return cfRay;
    }
    const xReqId = (request.headers.get("X-Request-Id") ?? "").trim();
    if (xReqId && VALID_X_REQUEST_ID_PATTERN.test(xReqId)) {
      return xReqId;
    }
  }
  return mintServerRequestId();
}

export function defaultErrorCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 402:
      return "PAYMENT_REQUIRED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 405:
      return "METHOD_NOT_ALLOWED";
    case 409:
      return "CONFLICT";
    case 413:
      return "PAYLOAD_TOO_LARGE";
    case 426:
      return "BAD_UPGRADE";
    case 429:
      return "RATE_LIMITED";
    case 502:
      return "UPSTREAM_ERROR";
    case 503:
      return "SERVICE_UNAVAILABLE";
    case 504:
      return "UPSTREAM_TIMEOUT";
    default:
      return status >= 500 ? "INTERNAL_ERROR" : "CLIENT_ERROR";
  }
}

export function sanitizeObservedErrorCode(
  rawCode: unknown,
  status: number
): string {
  if (typeof rawCode !== "string") {
    return defaultErrorCodeForStatus(status);
  }
  const trimmed = rawCode.trim();
  if (
    !/^[A-Z][A-Z0-9_]{1,47}$/.test(trimmed) ||
    trimmed.startsWith("DL_") ||
    /\d{4,}/.test(trimmed)
  ) {
    return defaultErrorCodeForStatus(status);
  }
  if (!trimmed.includes("_") && !KNOWN_SINGLE_WORD_CODES.has(trimmed)) {
    return defaultErrorCodeForStatus(status);
  }
  return trimmed;
}

export function inferObservedDoClass(
  route: string,
  status: number,
  errorCode: string,
  taggedDoClass?: ObservedDoClass
): ObservedDoClass {
  if (taggedDoClass) return taggedDoClass;
  if (route === "do:crew_room") return "CrewRoomDO";
  if (route === "do:station_hub") return "StationHubDO";
  if (route === "do:global_admin") return "GlobalAdminDO";
  if (route === "do:crew_space") return "CrewSpaceDO";

  if (
    errorCode === "FORBIDDEN_ORIGIN" ||
    errorCode === "ROUTE_NOT_FOUND" ||
    errorCode === "PAYLOAD_TOO_LARGE"
  ) {
    return null;
  }
  if (errorCode === "AUTH_UNAVAILABLE") {
    return "GlobalAdminDO";
  }
  if (
    route.startsWith("/api/admin/") ||
    route.startsWith("/api/portal/") ||
    route.startsWith("/api/pass/") ||
    route === "/api/crew/unlock" ||
    route === "/api/crew/checkin" ||
    (route === "/api/feedback" && status >= 500)
  ) {
    return "GlobalAdminDO";
  }
  if (route.startsWith("/api/spaces/")) {
    return "CrewSpaceDO";
  }
  if (
    route === "/api/room/status" ||
    route === "/api/lobbies/status" ||
    route === "/api/lobbies/create" ||
    route === "/api/aircraft/board"
  ) {
    return "StationHubDO";
  }
  if (
    route === "/api/room/ws" ||
    route === "/api/room/ws-ticket" ||
    route === "/api/aircraft/watch" ||
    route === "/api/aircraft/watch-ticket" ||
    route === "/api/aircraft/join" ||
    route === "/api/aircraft/sync" ||
    route === "/api/aircraft/leave" ||
    route === "/api/aircraft/update" ||
    route === "/api/aircraft/close" ||
    route === "/api/voice/sfu/tracks/new"
  ) {
    return "CrewRoomDO";
  }
  return null;
}

export function emitWorkerErrorLog(params: {
  readonly route: string;
  readonly status: number;
  readonly errorCode: unknown;
  readonly elapsedMs: number;
  readonly doClass?: ObservedDoClass;
  readonly requestId: string;
}): WorkerErrorLogEvent {
  const safeStatus =
    Number.isInteger(params.status) && params.status >= 400 && params.status <= 599
      ? params.status
      : 500;
  const normalizedRoute = normalizeObservedRoute(params.route);
  const safeCode = sanitizeObservedErrorCode(params.errorCode, safeStatus);
  const payload: WorkerErrorLogEvent = {
    event: "worker_error",
    route: normalizedRoute,
    status: safeStatus,
    errorCode: safeCode,
    latencyBucket: computeLatencyBucket(params.elapsedMs),
    doClass: inferObservedDoClass(
      normalizedRoute,
      safeStatus,
      safeCode,
      params.doClass ?? null
    ),
    requestId: params.requestId
  };
  // eslint-disable-next-line no-console
  console.error(JSON.stringify(payload));
  return payload;
}

export function attachObservedRequestIdHeader(
  response: Response,
  requestId: string
): Response {
  const withWs = response as Response & { readonly webSocket?: unknown };
  if (response.status === 101 || Boolean(withWs.webSocket)) {
    return response;
  }
  try {
    response.headers.set("X-Request-Id", requestId);
    const existingExpose = response.headers.get("Access-Control-Expose-Headers");
    if (!existingExpose) {
      response.headers.set("Access-Control-Expose-Headers", "X-Request-Id");
    } else if (!/\bX-Request-Id\b/i.test(existingExpose)) {
      response.headers.set(
        "Access-Control-Expose-Headers",
        `${existingExpose}, X-Request-Id`
      );
    }
    return response;
  } catch {
    const clonedHeaders = new Headers(response.headers);
    clonedHeaders.set("X-Request-Id", requestId);
    const existingExpose = clonedHeaders.get("Access-Control-Expose-Headers");
    if (!existingExpose) {
      clonedHeaders.set("Access-Control-Expose-Headers", "X-Request-Id");
    } else if (!/\bX-Request-Id\b/i.test(existingExpose)) {
      clonedHeaders.set(
        "Access-Control-Expose-Headers",
        `${existingExpose}, X-Request-Id`
      );
    }
    const next = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: clonedHeaders
    });
    const code = responseErrorCodeTag.get(response);
    if (code) responseErrorCodeTag.set(next, code);
    const doTag = responseDoClassTag.get(response);
    if (doTag) responseDoClassTag.set(next, doTag);
    return next;
  }
}

export function observeHttpResponseIfError(
  request: Request,
  response: Response,
  startedAtMs: number,
  requestId: string
): Response {
  const taggedCode = responseErrorCodeTag.get(response);
  const taggedDoClass = responseDoClassTag.get(response) ?? null;
  if (response.status >= 400) {
    emitWorkerErrorLog({
      route: request.url,
      status: response.status,
      errorCode: taggedCode,
      elapsedMs: Date.now() - startedAtMs,
      doClass: taggedDoClass,
      requestId
    });
  }
  return attachObservedRequestIdHeader(response, requestId);
}

const DO_SYNTHETIC_ROUTE: Readonly<
  Record<Exclude<ObservedDoClass, null>, string>
> = {
  CrewRoomDO: "do:crew_room",
  StationHubDO: "do:station_hub",
  GlobalAdminDO: "do:global_admin",
  CrewSpaceDO: "do:crew_space"
};

export async function runObservedDoFetch(
  doClass: Exclude<ObservedDoClass, null>,
  request: Request,
  fn: () => Promise<Response>
): Promise<Response> {
  const startedAt = Date.now();
  try {
    return await fn();
  } catch (err) {
    emitWorkerErrorLog({
      route: DO_SYNTHETIC_ROUTE[doClass],
      status: 500,
      errorCode: "DO_UNHANDLED_EXCEPTION",
      elapsedMs: Date.now() - startedAt,
      doClass,
      requestId: resolveObservedRequestId(request)
    });
    throw err;
  }
}

export async function runObservedDoTask(
  doClass: Exclude<ObservedDoClass, null>,
  fn: () => Promise<void>
): Promise<void> {
  const startedAt = Date.now();
  try {
    await fn();
  } catch (err) {
    emitWorkerErrorLog({
      route: DO_SYNTHETIC_ROUTE[doClass],
      status: 500,
      errorCode: "DO_UNHANDLED_EXCEPTION",
      elapsedMs: Date.now() - startedAt,
      doClass,
      requestId: resolveObservedRequestId(null)
    });
    throw err;
  }
}
