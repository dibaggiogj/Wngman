import { openOrFocusAircraftTab } from "@entities/aircraft/store";
import {
  formatLiveBoardCrewSummary,
  formatLiveBoardGateRonEta,
  formatUtcHhMmZ,
  loadCachedLiveBoardSnapshot,
  normalizeLiveBoardEntry,
  partitionAndSortLiveBoard,
  saveCachedLiveBoardSnapshot,
  type AircraftArea,
  type LiveBoardEntry
} from "@entities/live-board/model";
import {
  getHomeStation3,
  getHomeStationIcao,
  getProfile,
  isCrewUnlocked,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import { handleRevokedCrewTokenError } from "@features/crew-comms/ac-sync";
import { isPagesPreviewHostname } from "@features/crew-comms/reconnect-guard";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { apiFetchJson } from "@shared/lib/http";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createStatusSilhouette, setButtonIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

interface LiveBoardApiResponse {
  readonly aircraft?: readonly Partial<LiveBoardEntry>[];
  readonly serverNow?: number;
  readonly isGrace?: boolean;
  readonly graceExpiresAt?: number | null;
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

export function createLiveBoardPanel(): LiveBoardPanelHandle {
  const rootEl = document.createElement("div");
  rootEl.className = "live-board-panel";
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

  const isNarrowDisplay = (): boolean =>
    typeof window !== "undefined" &&
    (typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 480px)").matches
      : window.innerWidth <= 480);

  const isHomeVisible = (): boolean => {
    if (typeof document === "undefined") return false;
    if (document.hidden) return false;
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

  const renderSection = (
    areaLabel: AircraftArea,
    rows: readonly LiveBoardEntry[],
    narrow: boolean
  ): HTMLElement => {
    const sec = document.createElement("div");
    sec.className = "live-board-section";
    sec.dataset.boardArea = areaLabel;

    const head = document.createElement("div");
    head.className = "live-board-section-head";
    head.textContent = `${areaLabel} (${rows.length})`;
    sec.appendChild(head);

    const list = document.createElement("div");
    list.className = "live-board-list";

    for (const entry of rows) {
      const row = document.createElement("div");
      row.className = `live-board-row is-${entry.status.toLowerCase()}`;
      row.dataset.tail = entry.tail;
      row.dataset.status = entry.status;

      const isException = entry.status === "OTS" || entry.status === "HELP";
      let statusBtn: HTMLButtonElement | null = null;
      if (isException) {
        statusBtn = document.createElement("button");
        statusBtn.type = "button";
        statusBtn.className = `live-board-status-btn is-${entry.status.toLowerCase()}`;
        statusBtn.setAttribute(
          "aria-label",
          entry.statusReason
            ? `${entry.tail} STATUS ${entry.status} — ${entry.statusReason}`
            : `${entry.tail} STATUS ${entry.status}`
        );

        statusBtn.appendChild(
          entry.status === "OTS"
            ? createStatusSilhouette("warning", { cutoutBang: narrow })
            : createStatusSilhouette("caution")
        );

        const codeSpan = document.createElement("span");
        codeSpan.className = "live-board-status-code";
        codeSpan.textContent = entry.status;
        statusBtn.appendChild(codeSpan);

        if (entry.statusReason) {
          const inlineReason = document.createElement("span");
          inlineReason.className = "live-board-inline-reason";
          inlineReason.textContent = `• ${entry.statusReason}`;

          const dotSpan = document.createElement("span");
          dotSpan.className = "live-board-reason-dot";
          dotSpan.setAttribute("aria-hidden", "true");
          statusBtn.append(inlineReason, dotSpan);
        }

        statusBtn.addEventListener("click", (ev: MouseEvent) => {
          ev.stopPropagation();
          if (isNarrowDisplay()) {
            openStatusDetailLazy(entry);
          } else {
            openTailIntoLeftRail(entry.tail);
          }
        });
      }

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "live-board-open-btn";
      openBtn.setAttribute("aria-label", `OPEN ${entry.tail}`);

      const primaryLine = document.createElement("div");
      primaryLine.className = "live-board-row-primary";

      const tailFleetWrap = document.createElement("div");
      tailFleetWrap.className = "live-board-tail-wrap";

      const tailSpan = document.createElement("span");
      tailSpan.className = "live-board-tail";
      tailSpan.textContent = entry.tail;
      tailFleetWrap.appendChild(tailSpan);

      if (entry.fleet) {
        const fleetSpan = document.createElement("span");
        fleetSpan.className = "live-board-fleet";
        fleetSpan.textContent = entry.fleet;
        tailFleetWrap.appendChild(fleetSpan);
      }

      const flightMetaSpan = document.createElement("span");
      flightMetaSpan.className = "live-board-flight-meta";
      flightMetaSpan.textContent = formatLiveBoardGateRonEta(entry, narrow);

      primaryLine.append(tailFleetWrap, flightMetaSpan);

      const crewLine = document.createElement("div");
      crewLine.className = "live-board-crew-box";
      crewLine.textContent = formatLiveBoardCrewSummary(
        entry.crewNames,
        entry.crewCount,
        narrow ? 2 : 3
      );

      openBtn.append(primaryLine, crewLine);
      openBtn.addEventListener("click", () => {
        openTailIntoLeftRail(entry.tail);
      });

      if (statusBtn) {
        row.append(statusBtn, openBtn);
      } else {
        row.appendChild(openBtn);
      }
      list.appendChild(row);
    }

    sec.appendChild(list);
    return sec;
  };

  const renderDom = (): void => {
    rootEl.innerHTML = "";

    if (!isCrewUnlocked()) {
      const promptBox = document.createElement("div");
      promptBox.className = "empty-note live-board-unlock-prompt";
      promptBox.id = "live-board-unlock-prompt";

      const msgEl = document.createElement("div");
      setTwoDisplayHeading(
        msgEl,
        "UNLOCK CREW ACCESS",
        "TO VIEW LIVE BOARD",
        " "
      );

      const goLobbiesBtn = document.createElement("button");
      goLobbiesBtn.type = "button";
      goLobbiesBtn.className = "btn-secondary btn-xs live-board-unlock-btn";
      goLobbiesBtn.id = "btn-live-board-go-lobbies";
      setNonDanglingText(goLobbiesBtn, "OPEN CREW LOBBIES");
      goLobbiesBtn.addEventListener("click", () => {
        emitAppEvent("navigate", { page: "lobbies" });
      });

      promptBox.append(msgEl, goLobbiesBtn);
      rootEl.appendChild(promptBox);
      return;
    }

    const sta3 = getHomeStation3() || "STA";
    const offlineNow =
      (typeof navigator !== "undefined" && !navigator.onLine) ||
      usingOfflineCache;

    const topBar = document.createElement("div");
    topBar.className = "live-board-topbar";

    const statusBadge = document.createElement("div");
    const isOfflineStale =
      offlineNow &&
      currentFetchedAt > 0 &&
      Date.now() - currentFetchedAt > LIVE_BOARD_STALE_MS;
    statusBadge.className = offlineNow
      ? isOfflineStale
        ? "live-board-sync-badge is-offline is-stale"
        : "live-board-sync-badge is-offline"
      : "live-board-sync-badge is-live";
    statusBadge.id = "live-board-sync-badge";

    if (offlineNow) {
      if (currentFetchedAt > 0) {
        setTwoDisplayHeading(
          statusBadge,
          "OFFLINE",
          `LAST UPDATED ${formatUtcHhMmZ(currentFetchedAt)}`,
          " — "
        );
      } else {
        setTwoDisplayHeading(
          statusBadge,
          "OFFLINE",
          "NO CACHED BOARD YET",
          " — "
        );
      }
    } else {
      const suffix =
        currentFetchedAt > 0
          ? ` • ${formatUtcHhMmZ(currentFetchedAt)}`
          : "";
      setNonDanglingText(statusBadge, `LIVE • ${sta3}${suffix}`);
    }

    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = fetchInFlight
      ? "btn-icon-refresh spinning"
      : "btn-icon-refresh";
    refreshBtn.id = "btn-live-board-refresh";
    refreshBtn.disabled = fetchInFlight;
    setButtonIcon(refreshBtn, "refresh", "REFRESH LIVE BOARD");
    refreshBtn.addEventListener("click", () => {
      void fetchLiveBoardFromHub(true);
    });

    topBar.append(statusBadge, refreshBtn);
    rootEl.appendChild(topBar);

    const narrow = isNarrowDisplay();
    const { line, hgr } = partitionAndSortLiveBoard(currentEntries);

    if (line.length === 0 && hgr.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "empty-note live-board-empty";
      setTwoDisplayHeading(
        emptyEl,
        `NO ACTIVE AIRCRAFT AT ${sta3}`,
        "ADD AN AIRCRAFT TO POPULATE LIVE BOARD",
        " — "
      );
      rootEl.appendChild(emptyEl);
      return;
    }

    if (line.length > 0) {
      rootEl.appendChild(renderSection("LINE", line, narrow));
    }
    if (hgr.length > 0) {
      rootEl.appendChild(renderSection("HGR", hgr, narrow));
    }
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
    onAppEvent("live_board_changed", () => {
      if (isPanelActive) {
        void fetchLiveBoardFromHub(false);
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
      if (isPanelActive) {
        renderDom();
      }
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "visible" && isPanelActive && isHomeVisible()) {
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
