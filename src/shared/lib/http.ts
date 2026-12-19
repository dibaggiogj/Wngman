import { LIMITS } from "@shared/config/constants";
import {
  normalizeDiagnosticPath,
  recordApiCorrelation,
  recordBreadcrumb,
  recordDiagnosticError
} from "@shared/lib/diagnostics";

export type ApiAuthMode = "public" | "crew" | "admin" | "portal";

export interface SafeParseSchema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: unknown };
}

export interface ApiRequestOptions<T> {
  readonly method?: "GET" | "POST" | "PUT" | "DELETE";
  readonly auth?: ApiAuthMode;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly schema?: SafeParseSchema<T>;
  readonly diagnosticScope?: string;
  readonly ignoreErrorStatuses?: readonly number[];
}

export interface AuthTokenProviders {
  readonly getCrewToken?: () => string | null;
  readonly getAdminToken?: () => string | null;
  readonly getPortalToken?: () => string | null;
  readonly getDeviceId?: () => string | null;
}

let authProviders: AuthTokenProviders = {};

export function registerAuthTokenProviders(providers: AuthTokenProviders): void {
  authProviders = { ...authProviders, ...providers };
}

export class ApiError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly retryable: boolean;

  public constructor(message: string, code: string, status = 0, retryable = false) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function assertSameOriginPath(path: string, requireApiPrefix: boolean): string {
  const trimmed = path.trim();
  const blockExternal = (): never => {
    throw new ApiError("EXTERNAL_REQUEST_BLOCKED", "EXTERNAL_URL_FORBIDDEN", 0, false);
  };
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /^[a-zA-Z]+:/.test(trimmed)
  ) {
    blockExternal();
  }
  const baseOrigin =
    typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : "https://downlockhud.app";
  let resolved: URL;
  try {
    resolved = new URL(trimmed, baseOrigin);
  } catch {
    return blockExternal();
  }
  if (resolved.origin !== baseOrigin) {
    blockExternal();
  }
  if (
    requireApiPrefix &&
    (!trimmed.startsWith("/api/") || !resolved.pathname.startsWith("/api/"))
  ) {
    throw new ApiError("INVALID_API_ROUTE", "NON_API_PATH_FORBIDDEN", 0, false);
  }
  return trimmed;
}

function createTimedSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException("Request timed out", "TimeoutError"));
  }, timeoutMs);

  const onCallerAbort = (): void => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: (): void => {
      clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }
  };
}

async function executeJsonRequest<T>(safePath: string, options: ApiRequestOptions<T>): Promise<T> {
  const scope = options.diagnosticScope ?? "HTTP";
  const method = options.method ?? "GET";
  const auth = options.auth ?? "public";
  const timeoutMs = options.timeoutMs ?? LIMITS.FETCH_TIMEOUT_MS;

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(options.headers ?? {})
  };

  if (safePath.startsWith("/api/")) {
    const devId = authProviders.getDeviceId?.()?.trim() ?? "";
    if (devId && !headers["X-DownLock-Device-Id"]) {
      headers["X-DownLock-Device-Id"] = devId;
    }
  }

  const authMap = {
    crew: [
      authProviders.getCrewToken,
      "X-DownLock-Crew-Token",
      "CREW INVITE REQUIRED",
      "CREW_TOKEN_MISSING"
    ],
    admin: [
      authProviders.getAdminToken,
      "X-DownLock-Admin-Token",
      "ADMIN UNLOCK REQUIRED",
      "ADMIN_TOKEN_MISSING"
    ],
    portal: [
      authProviders.getPortalToken,
      "X-DownLock-Portal-Token",
      "PORTAL SIGN-IN REQUIRED",
      "PORTAL_TOKEN_MISSING"
    ]
  } as const;
  if (auth !== "public") {
    const [getter, hdr, msg, errCode] = authMap[auth];
    const token = getter?.() ?? "";
    if (!token) throw new ApiError(msg, errCode, 401, false);
    headers[hdr] = token;
  }

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    serializedBody = JSON.stringify(options.body);
  }

  const { signal, cleanup } = createTimedSignal(timeoutMs, options.signal);
  const startedAt = Date.now();
  const normPath = normalizeDiagnosticPath(safePath);
  const failRes = (
    res: Response | null,
    diagCode: string,
    apiCode: string,
    msg: string,
    status: number,
    retryable: boolean
  ): never => {
    if (res && safePath.startsWith("/api/")) {
      recordApiCorrelation({
        path: normPath,
        status: res.status,
        cfRay: res.headers.get("cf-ray"),
        requestId: res.headers.get("x-request-id")
      });
    }
    recordDiagnosticError(scope, diagCode, status);
    throw new ApiError(msg, apiCode, status, retryable);
  };

  try {
    const response = await fetch(safePath, {
      method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      credentials: "same-origin",
      cache: "no-store",
      signal
    });
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    recordBreadcrumb(`HTTP:${method} ${normPath} -> ${response.status} (${elapsedMs}ms)`);

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

    if (contentType.includes("text/html")) {
      return failRes(
        response,
        "CAPTIVE_PORTAL_HTML",
        "CAPTIVE_PORTAL_HTML",
        "NETWORK INTERCEPTED BY CAPTIVE PORTAL",
        response.status,
        true
      );
    }

    if (!contentType.includes("application/json")) {
      return failRes(
        response,
        "NON_JSON_CONTENT_TYPE",
        "NON_JSON_RESPONSE",
        "UNEXPECTED SERVER RESPONSE FORMAT",
        response.status,
        response.status >= 500
      );
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      return failRes(
        response,
        "INVALID_JSON_RESPONSE",
        "INVALID_JSON_RESPONSE",
        "MALFORMED SERVER JSON RESPONSE",
        response.status,
        response.status >= 500
      );
    }

    if (!response.ok) {
      if (options.ignoreErrorStatuses?.includes(response.status)) {
        return parsed as T;
      }
      const errObj =
        parsed && typeof parsed === "object"
          ? (parsed as {
              error?: unknown;
              code?: unknown;
              errorDescription?: unknown;
              errorCode?: unknown;
            })
          : {};
      const errCode =
        typeof errObj.code === "string"
          ? errObj.code
          : typeof errObj.errorCode === "string"
            ? errObj.errorCode
            : `HTTP_${response.status}`;
      const errMsg =
        typeof errObj.error === "string"
          ? errObj.error
          : typeof errObj.errorDescription === "string"
            ? errObj.errorDescription
            : `REQUEST FAILED (${response.status})`;

      return failRes(
        response,
        errCode,
        errCode,
        errMsg,
        response.status,
        response.status === 429 || response.status >= 500
      );
    }

    if (options.schema) {
      const validated = options.schema.safeParse(parsed);
      if (!validated.success) {
        return failRes(
          null,
          "SCHEMA_MISMATCH",
          "SCHEMA_VALIDATION_FAILED",
          "INVALID RESPONSE PAYLOAD",
          200,
          false
        );
      }
      return validated.data;
    }

    return parsed as T;
  } catch (err: unknown) {
    if (err instanceof ApiError) {
      throw err;
    }
    const isAbort =
      err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError");
    const code = isAbort ? "FETCH_TIMEOUT" : "NETWORK_OFFLINE";
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    recordBreadcrumb(`HTTP:${method} ${normPath} -> ${code} (${elapsedMs}ms)`);
    recordDiagnosticError(scope, code);
    throw new ApiError(isAbort ? "REQUEST TIMED OUT" : "OFFLINE OR UNREACHABLE", code, 0, true);
  } finally {
    cleanup();
  }
}

export async function apiFetchJson<T>(
  apiPath: string,
  options: ApiRequestOptions<T> = {}
): Promise<T> {
  const safePath = assertSameOriginPath(apiPath, true);
  return executeJsonRequest<T>(safePath, options);
}

export async function fetchSameOriginJson<T>(
  assetPath: string,
  options: Omit<ApiRequestOptions<T>, "auth" | "method" | "body"> = {}
): Promise<T> {
  const safePath = assertSameOriginPath(assetPath, false);
  return executeJsonRequest<T>(safePath, { ...options, method: "GET", auth: "public" });
}
