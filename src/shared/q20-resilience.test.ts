import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import { normalizeStation3, toIcaoStation } from "@shared/lib/format";
import {
  isLikelyStaleChunkLoadError,
  loadLazyChunk,
  registerSwRegistrationForLazyChunks
} from "@shared/lib/lazy-chunk";
import {
  sniffBinaryMediaFormat,
  truncateFileNamePreservingExt
} from "@shared/lib/media-file";
import {
  closeAndResetIdb,
  idbClear,
  idbGet,
  idbPut,
  openDownLockDb
} from "@shared/storage/idb";
import {
  isQuotaExceededError,
  resetOpfsClientForTests,
  writeLocalBinary
} from "@shared/storage/opfs";
import {
  closeAllModals,
  hasOpenModal,
  openCustomModal,
  registerDismissibleOverlay
} from "@shared/ui/toast-modal";

describe("Q20.3 — Non-US ICAO/Fleet Normalizers, Modal Stack Identity, IDB Reconnect, OPFS Quota & Media Sniffing", () => {
  beforeEach(() => {
    closeAllModals();
  });

  afterEach(() => {
    closeAllModals();
    registerSwRegistrationForLazyChunks(null);
    resetOpfsClientForTests();
    vi.restoreAllMocks();
  });

  it("preserves non-US 4-letter ICAO codes (CYYZ, EGLL) and anchors B737 / MD-11 / DC-10 / MD-88 fleet normalizers", () => {
    expect(toIcaoStation("CYYZ")).toBe("CYYZ");
    expect(toIcaoStation("EGLL")).toBe("EGLL");
    expect(toIcaoStation(normalizeStation3("CYYZ"))).toBe("CYYZ");
    expect(toIcaoStation(normalizeStation3("EGLL"))).toBe("EGLL");
    expect(toIcaoStation("KDAL")).toBe("KDAL");
    expect(toIcaoStation(normalizeStation3("KDAL"))).toBe("KDAL");

    expect(normalizeFleetCode("B737")).toBe("737-700");
    expect(normalizeFleetCode("B738")).toBe("737-800");
    expect(normalizeFleetCode("737-800 (B737 NG)")).toBe("737-800");
    expect(normalizeFleetCode("737-924ER (B737)")).toBe("737-900");
    expect(normalizeFleetCode("737-3H4 (B737)")).toBe("737-CLASSIC");
    expect(normalizeFleetCode("MD11")).toBe("MD-11");
    expect(normalizeFleetCode("MD-11F")).toBe("MD-11");
    expect(normalizeFleetCode("DC10")).toBe("DC-10");
    expect(normalizeFleetCode("DC-10-30")).toBe("DC-10");
    expect(normalizeFleetCode("MD88")).toBe("MD-80");
    expect(normalizeFleetCode("MD-88")).toBe("MD-80");
  });

  it("replaces duplicate fixed-ID modals cleanly by object identity and never spins infinitely in closeAllModals()", () => {
    const closedOrder: string[] = [];
    const first = openCustomModal({
      id: "modal_fixed_timers",
      title: "TIMERS 1",
      onClose: () => closedOrder.push("first"),
      render: () => {}
    });
    const second = openCustomModal({
      id: "modal_fixed_timers",
      title: "TIMERS 2",
      onClose: () => closedOrder.push("second"),
      render: () => {}
    });

    expect(closedOrder).toEqual(["first"]);
    expect(
      document.querySelectorAll('[data-modal-id="modal_fixed_timers"]')
    ).toHaveLength(1);

    // Closing the already-replaced first handle must NEVER accidentally splice the second handle!
    first.close();
    expect(hasOpenModal()).toBe(true);
    second.close();
    expect(hasOpenModal()).toBe(false);
    expect(closedOrder).toEqual(["first", "second"]);

    // Even if a custom overlay callback throws or fails, closeAllModals() terminates in O(N) without infinite spin
    registerDismissibleOverlay("overlay_stub", () => {});
    expect(hasOpenModal()).toBe(true);
    closeAllModals();
    expect(hasOpenModal()).toBe(false);
  });

  it("reconnects transparently when WebKit closes an idle IDBDatabase connection (InvalidStateError)", async () => {
    const db = await openDownLockDb();
    let threwDisconnectedOnce = false;
    const origTx = db.transaction.bind(db);
    vi.spyOn(db, "transaction").mockImplementation(((...args: Parameters<IDBDatabase["transaction"]>) => {
      if (!threwDisconnectedOnce) {
        threwDisconnectedOnce = true;
        throw new DOMException("Connection is closing", "InvalidStateError");
      }
      return origTx(...args);
    }) as IDBDatabase["transaction"]);

    await idbPut(IDB_STORES.KNOWN_TAILS, {
      tail: "N901WN",
      etops: true,
      fleetOverride: "737-800",
      updatedAt: 123
    });
    const loaded = await idbGet<{ readonly tail: string; readonly etops: boolean }>(
      IDB_STORES.KNOWN_TAILS,
      "N901WN"
    );
    expect(threwDisconnectedOnce).toBe(true);
    expect(loaded?.etops).toBe(true);
    await closeAndResetIdb();
  });

  it("propagates OPFS QuotaExceededError without double-writing into IDB_STORES.OPFS_FALLBACK", async () => {
    await idbClear(IDB_STORES.OPFS_FALLBACK);
    const origWorker = globalThis.Worker;
    const origStorage = navigator.storage;

    class MockQuotaOpfsWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage(msg: { readonly id: string; readonly op: string }): void {
        queueMicrotask(() => {
          if (msg.op === "ping") {
            this.onmessage?.({
              data: { id: msg.id, ok: true, exists: true }
            } as MessageEvent);
          } else if (msg.op === "write") {
            this.onmessage?.({
              data: {
                id: msg.id,
                ok: false,
                code: "QUOTA_EXCEEDED",
                message: "QuotaExceededError"
              }
            } as MessageEvent);
          }
        });
      }
      terminate(): void {}
    }

    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: MockQuotaOpfsWorker
    });
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        ...origStorage,
        getDirectory: async () => ({})
      }
    });

    try {
      resetOpfsClientForTests();
      let caughtErr: unknown = null;
      try {
        await writeLocalBinary("downlock/library-docs/full.pdf", new Uint8Array([1, 2, 3, 4]));
      } catch (err: unknown) {
        caughtErr = err;
      }
      expect(isQuotaExceededError(caughtErr)).toBe(true);
      const fallbackEntry = await idbGet(
        IDB_STORES.OPFS_FALLBACK,
        "downlock/library-docs/full.pdf"
      );
      expect(fallbackEntry).toBeUndefined();
    } finally {
      Object.defineProperty(globalThis, "Worker", {
        configurable: true,
        value: origWorker
      });
      Object.defineProperty(navigator, "storage", {
        configurable: true,
        value: origStorage
      });
      resetOpfsClientForTests();
    }
  });

  it("sniffs %PDF-, JPEG, PNG, and WEBP magic bytes accurately and preserves .ext on >64-char filename truncation", () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.7 diagram");
    expect(sniffBinaryMediaFormat(pdfBytes, "extensionless_manual", "image/jpeg")).toEqual({
      kind: "pdf",
      ext: "pdf",
      mimeType: "application/pdf"
    });

    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(sniffBinaryMediaFormat(jpegBytes, "diagram-123.webp", "image/webp")).toEqual({
      kind: "image",
      ext: "jpg",
      mimeType: "image/jpeg"
    });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(sniffBinaryMediaFormat(pngBytes, "shot.bin", "application/octet-stream")).toEqual({
      kind: "image",
      ext: "png",
      mimeType: "image/png"
    });

    const webpBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50
    ]);
    expect(sniffBinaryMediaFormat(webpBytes, "photo.jpg", "image/jpeg")).toEqual({
      kind: "image",
      ext: "webp",
      mimeType: "image/webp"
    });

    const longName = `${"a".repeat(85)}-hydraulic-schematic.pdf`;
    const truncated = truncateFileNamePreservingExt(longName, "pdf", 64);
    expect(truncated.length).toBe(64);
    expect(truncated.endsWith(".pdf")).toBe(true);
  });

  it("detects stale post-deploy dynamic chunk errors in loadLazyChunk(), polls swRegistration.update(), and reveals #sw-update-banner", async () => {
    const banner = document.createElement("div");
    banner.id = "sw-update-banner";
    banner.className = "hidden";
    document.body.appendChild(banner);

    const updateSpy = vi.fn().mockResolvedValue(undefined);
    registerSwRegistrationForLazyChunks({
      update: updateSpy
    } as unknown as ServiceWorkerRegistration);

    const staleErr = new TypeError(
      "Failed to fetch dynamically imported module: https://downlockhud.app/assets/weather-page-old.js"
    );
    expect(isLikelyStaleChunkLoadError(staleErr)).toBe(true);

    await expect(
      loadLazyChunk("WEATHER_CHUNK_ERR", async () => {
        throw staleErr;
      })
    ).rejects.toThrow("Failed to fetch dynamically imported module");

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(banner.classList.contains("hidden")).toBe(false);
    banner.remove();
  });
});
