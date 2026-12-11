import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent } from "@shared/lib/events";
import { isSterileCockpitActive } from "@shared/lib/sterile-cockpit";

let boundSwRegistration: ServiceWorkerRegistration | null = null;
let preloadListenerBound = false;

export function registerSwRegistrationForLazyChunks(
  reg: ServiceWorkerRegistration | null
): void {
  boundSwRegistration = reg;
}

export function isLikelyStaleChunkLoadError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === "string"
        ? err
        : "";
  return /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|chunkloaderror|unable to preload css/i.test(
    msg
  );
}

export function surfaceStaleChunkUpdatePrompt(scope: string): void {
  recordDiagnosticError("LAZY", scope);
  if (boundSwRegistration) {
    void boundSwRegistration.update().catch(() => {
      // Ignore offline SW update poll failure
    });
  }
  if (typeof document !== "undefined" && !isSterileCockpitActive()) {
    const bannerEl = document.getElementById("sw-update-banner");
    bannerEl?.classList.remove("hidden");
  }
  emitAppEvent("sw_update_ready", { buildHash: "stale-chunk" });
}

export function bindVitePreloadErrorHandler(): void {
  if (preloadListenerBound || typeof window === "undefined") return;
  preloadListenerBound = true;
  window.addEventListener("vite:preloadError", (ev: Event) => {
    ev.preventDefault();
    surfaceStaleChunkUpdatePrompt("VITE_PRELOAD_ERR");
  });
}

export async function loadLazyChunk<T>(
  scope: string,
  loader: () => Promise<T>
): Promise<T> {
  try {
    return await loader();
  } catch (err: unknown) {
    if (isLikelyStaleChunkLoadError(err)) {
      surfaceStaleChunkUpdatePrompt(scope);
    } else {
      recordDiagnosticError("LAZY", scope);
    }
    throw err;
  }
}
