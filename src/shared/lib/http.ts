import { LIMITS } from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";

export type ApiAuthMode = "public" | "crew" | "admin";

export interface SafeParseSchema<T> {
  safeParse(
    input: unknown
  ): { success: true; data: T } | { success: false; error: unknown };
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
}

export interface AuthTokenProviders {
  readonly getCrewToken?: () => string | null;
  readonly getAdminToken?: () => string | null;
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

  public constructor(
    message: string,
    code: string,
    status = 0,
    retryable = false
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function assertSameOriginPath(path: string, requireApiPrefix: boolean): string {
  const trimmed = path.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /^[a-zA-Z]+:/.test(trimmed)
  ) {
    throw new ApiError(
      "EXTERNAL_REQUEST_BLOCKED",
      "EXTERNAL_URL_FORBIDDEN",
      0,
      false
    );
  }
  const baseOrigin =
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
      ? window.location.origin
      : "https://downlockhud.app";
  let resolved: URL;
  try {
    resolved = new URL(trimmed, baseOrigin);
  } catch {
    throw new ApiError(
      "EXTERNAL_REQUEST_BLOCKED",
      "EXTERNAL_URL_FORBIDDEN",
      0,
      false
    );
  }
  if (resolved.origin !== baseOrigin) {
    throw new ApiError(
      "EXTERNAL_REQUEST_BLOCKED",
      "EXTERNAL_URL_FORBIDDEN",
      0,
      false
    );
  }
  if (
    requireApiPrefix &&
    (!trimmed.startsWith("/api/") || !resolved.pathname.startsWith("/api/"))
  ) {
    throw new ApiError(
      "INVALID_API_ROUTE",
      "NON_API_PATH_FORBIDDEN",
      0,
      false
    );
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

async function executeJsonRequest<T>(
  safePath: string,
  options: ApiRequestOptions<T>
): Promise<T> {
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

  if (auth === "crew") {
    const token = authProviders.getCrewToken?.() ?? "";
    if (!token) {
      throw new ApiError("CREW INVITE REQUIRED", "CREW_TOKEN_MISSING", 401, false);
    }
    headers["X-DownLock-Crew-Token"] = token;
  } else if (auth === "admin") {
    const token = authProviders.getAdminToken?.() ?? "";
    if (!token) {
      throw new ApiError("ADMIN UNLOCK REQUIRED", "ADMIN_TOKEN_MISSING", 401, false);
    }
    headers["X-DownLock-Admin-Token"] = token;
  }

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    serializedBody = JSON.stringify(options.body);
  }

  const { signal, cleanup } = createTimedSignal(timeoutMs, options.signal);

  try {
    const response = await fetch(safePath, {
      method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      credentials: "same-origin",
      cache: "no-store",
      signal
    });

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

    if (contentType.includes("text/html")) {
      recordDiagnosticError(scope, "CAPTIVE_PORTAL_HTML", response.status);
      throw new ApiError(
        "NETWORK INTERCEPTED BY CAPTIVE PORTAL",
        "CAPTIVE_PORTAL_HTML",
        response.status,
        true
      );
    }

    if (!contentType.includes("application/json")) {
      recordDiagnosticError(scope, "NON_JSON_CONTENT_TYPE", response.status);
      throw new ApiError(
        "UNEXPECTED SERVER RESPONSE FORMAT",
        "NON_JSON_RESPONSE",
        response.status,
        response.status >= 500
      );
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      recordDiagnosticError(scope, "INVALID_JSON_RESPONSE", response.status);
      throw new ApiError(
        "MALFORMED SERVER JSON RESPONSE",
        "INVALID_JSON_RESPONSE",
        response.status,
        response.status >= 500
      );
    }

    if (!response.ok) {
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

      recordDiagnosticError(scope, errCode, response.status);
      throw new ApiError(
        errMsg,
        errCode,
        response.status,
        response.status === 429 || response.status >= 500
      );
    }

    if (options.schema) {
      const validated = options.schema.safeParse(parsed);
      if (!validated.success) {
        recordDiagnosticError(scope, "SCHEMA_MISMATCH", 200);
        throw new ApiError(
          "INVALID RESPONSE PAYLOAD",
          "SCHEMA_VALIDATION_FAILED",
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
      err instanceof DOMException &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    const code = isAbort ? "FETCH_TIMEOUT" : "NETWORK_OFFLINE";
    recordDiagnosticError(scope, code);
    throw new ApiError(
      isAbort ? "REQUEST TIMED OUT" : "OFFLINE OR UNREACHABLE",
      code,
      0,
      true
    );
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
