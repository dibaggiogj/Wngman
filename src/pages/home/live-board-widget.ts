import { openOrFocusAircraftTab } from "@entities/aircraft/store";
import {
  loadCachedLiveBoardSnapshot,
  normalizeLiveBoardEntry,
  saveCachedLiveBoardSnapshot,
  type LiveBoardEntry
} from "@entities/live-board/model";
import { onCompanyPackPrefsChange } from "@entities/profile/company-pack-prefs";
import {
  getHomeStationIcao,
  getProfile,
  isCrewUnlocked,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import { handleRevokedCrewTokenError } from "@features/crew-comms/ac-sync";
import { isPagesPreviewHostname } from "@features/crew-comms/reconnect-guard";
import { renderLiveBoardDom } from "@pages/home/live-board-rows";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { apiFetchJson } from "@shared/lib/http";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createDomEl } from "@shared/ui/dom";
import { showToast } from "@shared/ui/toast-modal";

interface LiveBoardApiResponse {
  readonly aircraft?: readonly Partial<LiveBoardEntry>[];
  readonly serverNow?: number;
  readonly isGrace?: boolean;
  readonly graceExpiresAt?: number | null;
}

export interface LiveBoardPanelOptions {
  readonly onEntryCountChange?: (count: number) => void;
}

export interface LiveBoardPanelHandle {
  readonly rootEl: HTMLElement;
  readonly setActive: (active: boolean) => void;
  readonly refresh: (forceNetwork?: boolean) => void;
  readonly destroy: () => void;
}

const LIVE_BOARD_REFRESH_BASE_MS = 15_000;
const LIVE_BOARD_REFRESH_JITTER_MS = 5_000;
const LIVE_BOARD_STALE_MS = 15 * 60_000;

export function createLiveBoardPanel(
  options: LiveBoardPanelOptions = {}
): LiveBoardPanelHandle {
  const rootEl = createDomEl("div", "live-board-panel");
  rootEl.id = "live-board-panel";

  let isPanelActive = false;
  let fetchInFlight = false;
  let fetchRequestSeq = 0;
  let inFlightContextKey = "";
  let activeAbortController: AbortController | null = null;
  let statusDetailLoading = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let currentEntries: readonly LiveBoardEntry[] = [];
  let currentFetchedAt = 0;
  let usingOfflineCache = false;
  let hydratedKey = "";
  const unsubs: (() => void)[] = [];

  const isHomeVisible = (): boolean => {
    if (typeof document === "undefined" || document.hidden) return false;
    const homeEl = document.getElementById("page-home");
    return Boolean(homeEl && !homeEl.classList.contains("hidden"));
  };

  const openTailIntoLeftRail = (tail: string): void => {
    void (async () => {
      const res = await openOrFocusAircraftTab(tail);
      if (!res.ok) {
        showToast(res.error ?? "COULD NOT OPEN AIRCRAFT", "error");
        return;
      }
      emitAppEvent("navigate", { page: "overview" });
    })();
  };

  const openStatusDetailLazy = (entry: LiveBoardEntry): void => {
    if (statusDetailLoading) return;
    statusDetailLoading = true;
    void loadLazyChunk("STATUS_DETAIL_CHUNK_ERR", () =>
      import("@pages/home/status-detail-modal")
    )
      .then(({ openLiveBoardStatusDetailModal }) => {
        openLiveBoardStatusDetailModal(entry, openTailIntoLeftRail);
      })
      .catch(() => {})
      .finally(() => {
        statusDetailLoading = false;
      });
  };

  const renderDom = (): void => {
    renderLiveBoardDom(rootEl, {
      currentEntries,
      currentFetchedAt,
      usingOfflineCache,
      fetchInFlight,
      staleMs: LIVE_BOARD_STALE_MS,
      ...(options.onEntryCountChange
        ? { onEntryCountChange: options.onEntryCountChange }
        : {}),
      onManualRefresh: () => {
        void fetchLiveBoardFromHub(true);
      },
      onOpenTail: openTailIntoLeftRail,
      onOpenStatusDetail: openStatusDetailLazy
    });
  };

  const hydrateFromIdb = async (): Promise<void> => {
    if (!isCrewUnlocked()) {
      currentEntries = [];
      currentFetchedAt = 0;
      hydratedKey = "";
      renderDom();
      return;
    }
    const prof = getProfile();
    const groupId = prof.crewGroupId || "DEFAULT";
    const stationIcao = getHomeStationIcao() || "KDAL";
    const nextKey = `${groupId}:${stationIcao}`;
    const snap = await loadCachedLiveBoardSnapshot(groupId, stationIcao);
    if (snap) {
      currentEntries = snap.aircraft;
      currentFetchedAt = snap.fetchedAt;
    } else if (hydratedKey !== nextKey) {
      currentEntries = [];
      currentFetchedAt = 0;
    }
    hydratedKey = nextKey;
    renderDom();
  };

  const stopPollTimer = (): void => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const scheduleNextForegroundRefresh = (): void => {
    stopPollTimer();
    if (
      !isPanelActive ||
      !isHomeVisible() ||
      !isProfileUnlocked() ||
      !isCrewUnlocked() ||
      isPagesPreviewHostname()
    ) {
      return;
    }
    const delay =
      LIVE_BOARD_REFRESH_BASE_MS +
      Math.floor(Math.random() * LIVE_BOARD_REFRESH_JITTER_MS);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void fetchLiveBoardFromHub(false).finally(() => {
        scheduleNextForegroundRefresh();
      });
    }, delay);
  };

  const fetchLiveBoardFromHub = async (manualTap: boolean): Promise<void> => {
    if (!isProfileUnlocked() || !isCrewUnlocked()) {
      renderDom();
      return;
    }
    if (
      (typeof navigator !== "undefined" && !navigator.onLine) ||
      isPagesPreviewHostname()
    ) {
      usingOfflineCache = true;
      await hydrateFromIdb();
      if (manualTap) {
        showToast("OFFLINE — SHOWING LAST CACHED LIVE BOARD", "info");
      }
      return;
    }
    const stationIcao = getHomeStationIcao() || "KDAL";
    const prof = getProfile();
    const groupId = prof.crewGroupId || "DEFAULT";
    const contextKey = `${groupId}:${stationIcao}`;

    if (fetchInFlight && inFlightContextKey === contextKey && !manualTap) {
      return;
    }
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }

    fetchRequestSeq += 1;
    const seq = fetchRequestSeq;
    const controller = new AbortController();
    activeAbortController = controller;
    inFlightContextKey = contextKey;
    fetchInFlight = true;
    renderDom();

    try {
      const res = await apiFetchJson<LiveBoardApiResponse>(
        `/api/aircraft/board?station=${encodeURIComponent(stationIcao)}`,
        {
          auth: "crew",
          signal: controller.signal,
          diagnosticScope: "LIVE_BOARD"
        }
      );

      if (
        seq !== fetchRequestSeq ||
        (getProfile().crewGroupId || "DEFAULT") !== groupId ||
        (getHomeStationIcao() || "KDAL") !== stationIcao
      ) {
        return;
      }

      const nextGraceExp =
        res.isGrace && typeof res.graceExpiresAt === "number"
          ? res.graceExpiresAt
          : null;
      if (prof.crewGraceExpiresAt !== nextGraceExp) {
        await updateProfile({
          crewGraceExpiresAt: nextGraceExp,
          ...(nextGraceExp ? { crewSharePayload: "" } : {})
        });
      }

      const normalized = (res.aircraft ?? [])
        .map((item) => normalizeLiveBoardEntry(item))
        .filter((item): item is LiveBoardEntry => item !== null);
      const nowTs = Date.now();
      currentEntries = normalized;
      currentFetchedAt = nowTs;
      usingOfflineCache = false;
      hydratedKey = contextKey;
      try {
        await saveCachedLiveBoardSnapshot({
          groupId,
          stationIcao,
          aircraft: normalized,
          fetchedAt: nowTs
        });
      } catch {
        recordDiagnosticError("LIVE_BOARD", "IDB_CACHE_WRITE_ERR");
      }
    } catch (err: unknown) {
      if (seq !== fetchRequestSeq || controller.signal.aborted) {
        return;
      }
      const wasRevoked = await handleRevokedCrewTokenError(err);
      if (wasRevoked) {
        currentEntries = [];
        currentFetchedAt = 0;
        usingOfflineCache = false;
      } else {
        usingOfflineCache = true;
        if (currentFetchedAt === 0) {
          await hydrateFromIdb();
        }
      }
    } finally {
      if (seq === fetchRequestSeq) {
        if (activeAbortController === controller) {
          activeAbortController = null;
        }
        fetchInFlight = false;
        inFlightContextKey = "";
        renderDom();
      }
    }
  };

  const refresh = (forceNetwork = false): void => {
    void hydrateFromIdb().then(() => {
      if (isPanelActive && (forceNetwork || isHomeVisible())) {
        void fetchLiveBoardFromHub(false);
        scheduleNextForegroundRefresh();
      }
    });
  };

  const setActive = (active: boolean): void => {
    const changed = isPanelActive !== active;
    isPanelActive = active;
    if (!active) {
      stopPollTimer();
      return;
    }
    if (changed) {
      refresh(true);
    } else {
      renderDom();
      scheduleNextForegroundRefresh();
    }
  };

  unsubs.push(
    onCompanyPackPrefsChange(renderDom),
    onAppEvent("aircraft_changed", () => {
      if (isPanelActive) renderDom();
    }),
    onAppEvent("live_board_changed", () => {
      if (isPanelActive) {
        void fetchLiveBoardFromHub(false);
      } else if (isCrewUnlocked()) {
        void hydrateFromIdb();
      }
    }),
    onAppEvent("profile_changed", () => {
      refresh(isPanelActive);
    }),
    onAppEvent("crew_group_switched", () => {
      activeAbortController?.abort();
      activeAbortController = null;
      fetchRequestSeq += 1;
      fetchInFlight = false;
      inFlightContextKey = "";
      currentEntries = [];
      currentFetchedAt = 0;
      hydratedKey = "";
      refresh(isPanelActive);
    }),
    onAppEvent("navigate", ({ page }) => {
      if (page === "home" && isPanelActive) {
        refresh(true);
      } else {
        stopPollTimer();
      }
    })
  );

  if (typeof window !== "undefined") {
    const onOnline = (): void => {
      usingOfflineCache = false;
      if (isPanelActive && isHomeVisible()) {
        void fetchLiveBoardFromHub(false);
        scheduleNextForegroundRefresh();
      } else {
        renderDom();
      }
    };
    const onOffline = (): void => {
      usingOfflineCache = true;
      stopPollTimer();
      renderDom();
    };
    const onResize = (): void => {
      if (isPanelActive) renderDom();
    };
    const onVisibility = (): void => {
      if (
        document.visibilityState === "visible" &&
        isPanelActive &&
        isHomeVisible()
      ) {
        void fetchLiveBoardFromHub(false);
        scheduleNextForegroundRefresh();
      } else if (document.visibilityState === "hidden") {
        stopPollTimer();
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);

    unsubs.push(() => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  }

  return {
    rootEl,
    setActive,
    refresh,
    destroy: (): void => {
      stopPollTimer();
      activeAbortController?.abort();
      activeAbortController = null;
      for (const fn of unsubs) fn();
      unsubs.length = 0;
    }
  };
}
