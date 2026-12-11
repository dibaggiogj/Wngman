import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetchJson, fetchSameOriginJson } from "@shared/lib/http";

describe("Build Queue #25 — Q25.7.5 http.ts Same-Origin Backslash/Origin & INVALID_JSON_RESPONSE Guards", () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it("rejects backslash host-confusion paths and /api/.. path traversal before fetch()", async () => {
    const spy = vi.fn();
    globalThis.fetch = spy as unknown as typeof fetch;

    await expect(apiFetchJson("/\\evil.example.com/api/health")).rejects.toMatchObject({
      code: "EXTERNAL_URL_FORBIDDEN"
    });
    await expect(apiFetchJson("/api/\\evil.example.com")).rejects.toMatchObject({
      code: "EXTERNAL_URL_FORBIDDEN"
    });
    await expect(fetchSameOriginJson("/\\evil.example.com/faa/index.json")).rejects.toMatchObject({
      code: "EXTERNAL_URL_FORBIDDEN"
    });
    await expect(apiFetchJson("/api/../manifest.webmanifest")).rejects.toMatchObject({
      code: "NON_API_PATH_FORBIDDEN"
    });

    expect(spy).not.toHaveBeenCalled();
  });

  it("emits INVALID_JSON_RESPONSE while preserving HTTP status on truncated 502/200 JSON instead of NETWORK_OFFLINE", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response('{"ok":false,"error":"truncated', {
        status: 502,
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });
    }) as unknown as typeof fetch;

    let caught: unknown = null;
    try {
      await apiFetchJson("/api/health");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const apiErr = caught as ApiError;
    expect(apiErr.code).toBe("INVALID_JSON_RESPONSE");
    expect(apiErr.status).toBe(502);
    expect(apiErr.retryable).toBe(true);
  });
});
