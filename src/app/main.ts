import "@shared/styles/tokens.css";
import "@shared/styles/shell.css";
import "@shared/styles/workspace.css";
import "@shared/styles/library-weather.css";
import "@shared/styles/comms-profile-admin.css";
import "@shared/styles/profile-admin.css";
import "@shared/styles/smart-workflows.css";
import "@shared/styles/toolkit.css";
import "@shared/styles/toolkit-tools.css";

import { getActivePageId, initRouterAndShell } from "@app/router-shell";
import { initAircraftStore } from "@entities/aircraft/store";
import { initDocsStore } from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { initCompanyPackPrefsStore } from "@entities/profile/company-pack-prefs";
import { initShiftRecapsStore } from "@entities/profile/shift-recaps";
import {
  initStorageHealthStore,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import {
  getHomeStationIcao,
  initProfileStore,
  isProfileUnlocked
} from "@entities/profile/store";
import { initWorkScreenTipsStore } from "@entities/profile/work-tips";
import { initTasksStore } from "@entities/tasks/store";
import { initToolLayoutStore } from "@entities/toolkit/store";
import { initWeatherStore } from "@entities/weather/store";
import { initCrewCommsFeature } from "@features/crew-comms/comms-client";
import {
  getVoiceSnapshot,
  onVoiceStateChange
} from "@features/crew-comms/sfu-voice";
import { initDeviceGuidesFeature } from "@features/device-guides/device-guides";
import { mountLotoPage } from "@pages/aircraft/loto-page";
import { mountOverviewPage } from "@pages/aircraft/overview-page";
import { mountHomePage } from "@pages/home/home-page";
import { mountProfilePage } from "@pages/profile/profile-page";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent, type PageId } from "@shared/lib/events";
import { isStudioHashRoute } from "@shared/lib/format";
import {
  bindVitePreloadErrorHandler,
  loadLazyChunk,
  registerSwRegistrationForLazyChunks
} from "@shared/lib/lazy-chunk";
import {
  initMultiTabSyncChannel,
  registerTabSyncRehydrator
} from "@shared/lib/tab-sync";
import {
  isSterileCockpitActive,
  notifySterileVoiceStateMayHaveChanged,
  registerSterileVoiceStateProvider
} from "@shared/lib/sterile-cockpit";
import { initResponsivePlaceholders } from "@shared/ui/responsive-placeholder";
import { initReturnToTopControl } from "@shared/ui/return-to-top";
import { openCustomModal } from "@shared/ui/toast-modal";

function mountIfPresent(
  elementId: string,
  mountFn: (el: HTMLElement) => void
): void {
  const el = document.getElementById(elementId);
  if (el) {
    mountFn(el);
  }
}

async function safeInitStore(
  code: string,
  fn: () => Promise<unknown>
): Promise<void> {
  try {
    await fn();
  } catch {
    recordDiagnosticError("BOOT", code);
  }
}

let versionChangePromptOpen = false;
function bindGlobalDatabaseAndRejectionHooks(): void {
  if (typeof window !== "undefined") {
    window.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      const errCode =
        reason instanceof Error && reason.name
          ? reason.name.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase().slice(0, 24)
          : "UNHANDLED_REJECTION";
      recordDiagnosticError("PROMISE", errCode || "UNHANDLED_REJECTION");
    });
  }

  onAppEvent("idb_version_change", () => {
    if (versionChangePromptOpen || typeof document === "undefined") return;
    versionChangePromptOpen = true;
    openCustomModal({
      id: "modal_idb_version_reload",
      title: "DATABASE UPDATED — RELOAD TO CONTINUE",
      size: "sm",
      closeOnBackdrop: false,
      pageScoped: false,
      render: (bodyEl) => {
        const msg = document.createElement("div");
        msg.className = "confirm-modal-msg";
        msg.textContent =
          "ANOTHER DOWNLOCK HUD TAB UPDATED ON-DEVICE DATABASE SCHEMA. RELOAD THIS WINDOW TO KEEP OPEN AIRCRAFT AND LOTO DATA IN SYNC.";

        const actions = document.createElement("div");
        actions.className = "modal-actions";
        const reloadBtn = document.createElement("button");
        reloadBtn.type = "button";
        reloadBtn.className = "btn-primary btn-full";
        reloadBtn.textContent = "RELOAD APP";
        reloadBtn.addEventListener("click", () => {
          window.location.reload();
        });
        actions.appendChild(reloadBtn);
        bodyEl.append(msg, actions);
      }
    });
  });
}

function registerPoliteServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }

  const isLocalhost =
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";
  if (window.location.protocol !== "https:" && !isLocalhost) {
    return;
  }

  const bannerEl = document.getElementById("sw-update-banner");
  const refreshBtn = document.getElementById("btn-sw-refresh");
  const hadInitialController = Boolean(navigator.serviceWorker.controller);
  let waitingWorker: ServiceWorker | null = null;
  let refreshRequested = false;
  let reloadingForUpdate = false;
  let lastSwUpdateCheckAt = 0;
  let swUpdateReadyPending = false;

  const syncSwBannerSterileState = (): void => {
    if (!swUpdateReadyPending || !bannerEl) return;
    if (isSterileCockpitActive()) {
      if (!bannerEl.classList.contains("hidden")) {
        bannerEl.classList.add("is-sterile-inhibited");
        bannerEl.setAttribute("aria-hidden", "true");
      }
      return;
    }
    bannerEl.classList.remove("is-sterile-inhibited");
    bannerEl.removeAttribute("aria-hidden");
    bannerEl.classList.remove("hidden");
  };

  onAppEvent("sterile_cockpit_changed", syncSwBannerSterileState);
  onAppEvent("navigate", syncSwBannerSterileState);

  const revealUpdateBanner = (worker: ServiceWorker | null): void => {
    if (worker) waitingWorker = worker;
    swUpdateReadyPending = true;
    syncSwBannerSterileState();
    emitAppEvent("sw_update_ready", { buildHash: "next" });
  };

  refreshBtn?.addEventListener("click", () => {
    refreshRequested = true;
    if (waitingWorker) {
      waitingWorker.postMessage({ type: "SKIP_WAITING" });
    } else {
      reloadingForUpdate = true;
      window.location.reload();
    }
  });

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadingForUpdate) return;
    if (!refreshRequested) {
      // Background / Split-View tabs must NEVER force-reload an active maintenance screen
      if (hadInitialController) {
        revealUpdateBanner(null);
      }
      return;
    }
    reloadingForUpdate = true;
    window.location.reload();
  });

  const startSwRegistration = (): void => {
    void (async () => {
      try {
        const reg = await navigator.serviceWorker.register("/sw.js", {
          scope: "/"
        });
        registerSwRegistrationForLazyChunks(reg);

        const triggerThrottledUpdateCheck = (): void => {
          const now = Date.now();
          if (now - lastSwUpdateCheckAt < 60_000) return;
          if (typeof navigator !== "undefined" && navigator.onLine === false) {
            return;
          }
          lastSwUpdateCheckAt = now;
          void reg.update().catch(() => {
            // Ignore offline SW update poll failure
          });
        };

        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            triggerThrottledUpdateCheck();
          }
        });
        window.addEventListener("online", triggerThrottledUpdateCheck);

        if (reg.waiting && navigator.serviceWorker.controller) {
          revealUpdateBanner(reg.waiting);
        }
        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (
              installing.state === "installed" &&
              navigator.serviceWorker.controller
            ) {
              revealUpdateBanner(installing);
            }
          });
        });
      } catch {
        recordDiagnosticError("SW", "REGISTER_SKIPPED");
      }
    })();
  };

  if (document.readyState === "complete") {
    startSwRegistration();
  } else {
    window.addEventListener("load", startSwRegistration, { once: true });
  }
}

let mechanicAppBootstrapped = false;
let hashRouteListenerBound = false;
let activeStudioCtrl: { readonly unmount: () => void } | null = null;

function ensureStudioHostElement(): HTMLElement {
  let el = document.getElementById("studio-root");
  if (!el) {
    el = document.createElement("div");
    el.id = "studio-root";
    el.className = "studio-root hidden";
    document.body.appendChild(el);
  }
  return el;
}

async function bootstrapMechanicWorkspace(): Promise<void> {
  if (mechanicAppBootstrapped) return;
  mechanicAppBootstrapped = true;

  bindGlobalDatabaseAndRejectionHooks();

  await safeInitStore("PROFILE_INIT_ERR", () => initProfileStore());
  await Promise.all([
    safeInitStore("STORAGE_HEALTH_INIT_ERR", () => initStorageHealthStore()),
    safeInitStore("COMPANY_PACK_PREFS_INIT_ERR", () =>
      initCompanyPackPrefsStore()
    ),
    safeInitStore("SHIFT_RECAPS_INIT_ERR", () => initShiftRecapsStore()),
    safeInitStore("WORK_TIPS_INIT_ERR", () => initWorkScreenTipsStore()),
    safeInitStore("KNOWN_TAILS_INIT_ERR", () => initKnownTailsStore()),
    safeInitStore("LOTO_CFG_INIT_ERR", () => initLotoConfigStore()),
    safeInitStore("HOME_WS_INIT_ERR", () => initHomeWorkspaceStore()),
    safeInitStore("TASKS_INIT_ERR", () => initTasksStore()),
    safeInitStore("TOOLKIT_INIT_ERR", () => initToolLayoutStore()),
    safeInitStore("DOCS_INIT_ERR", () => initDocsStore())
  ]);
  await safeInitStore("AIRCRAFT_INIT_ERR", () => initAircraftStore());
  await safeInitStore("WEATHER_INIT_ERR", () =>
    initWeatherStore(getHomeStationIcao())
  );

  initDeviceGuidesFeature();
  initResponsivePlaceholders();

  mountIfPresent("page-home", mountHomePage);
  mountIfPresent("page-overview", mountOverviewPage);
  mountIfPresent("page-loto", mountLotoPage);
  mountIfPresent("page-profile", mountProfilePage);

  let cachedMountWeatherPage: ((el: HTMLElement) => void) | null = null;
  let weatherPrewarmPromise: Promise<{
    readonly mountWeatherPage: (el: HTMLElement) => void;
  }> | null = null;
  const prewarmWeatherModuleAfterUnlock = (): void => {
    if (weatherPrewarmPromise || !isProfileUnlocked()) return;
    weatherPrewarmPromise = loadLazyChunk("WEATHER_CHUNK_ERR", () =>
      import("@pages/weather/weather-page")
    )
      .then((mod) => {
        cachedMountWeatherPage = mod.mountWeatherPage;
        return mod;
      })
      .catch((err: unknown) => {
        weatherPrewarmPromise = null;
        throw err;
      });
  };

  let lobbiesMountedReady = false;
  const lazyPageMounts = new Map<PageId, Promise<void>>();
  const ensureLazyPageMounted = (page: PageId): void => {
    if (lazyPageMounts.has(page)) return;
    let loader: (() => Promise<void>) | null = null;
    if (page === "weather") {
      if (cachedMountWeatherPage) {
        mountIfPresent("page-weather", cachedMountWeatherPage);
        lazyPageMounts.set(page, Promise.resolve());
        return;
      }
      loader = () => {
        const p =
          weatherPrewarmPromise ??
          loadLazyChunk("WEATHER_CHUNK_ERR", () =>
            import("@pages/weather/weather-page")
          );
        return p.then(({ mountWeatherPage }) => {
          cachedMountWeatherPage = mountWeatherPage;
          mountIfPresent("page-weather", mountWeatherPage);
        });
      };
    } else if (
      page === "cowls" ||
      page === "routines" ||
      page === "quickref" ||
      page === "overview"
    ) {
      if (lazyPageMounts.has("routines")) return;
      loader = () =>
        loadLazyChunk("TASKS_QUICKREF_CHUNK_ERR", () =>
          import("@pages/aircraft/tasks-quickref-pages")
        ).then(({ mountCowlsPage, mountTasksPage, mountQuickRefPage }) => {
          mountIfPresent("page-cowls", mountCowlsPage);
          mountIfPresent("page-routines", mountTasksPage);
          mountIfPresent("page-quickref", mountQuickRefPage);
        });
      const p = loader().catch(() => {
        lazyPageMounts.delete("cowls");
        lazyPageMounts.delete("routines");
        lazyPageMounts.delete("quickref");
      });
      lazyPageMounts.set("cowls", p);
      lazyPageMounts.set("routines", p);
      lazyPageMounts.set("quickref", p);
      return;
    } else if (page === "library") {
      loader = () =>
        loadLazyChunk("LIBRARY_CHUNK_ERR", () =>
          import("@pages/library/library-page")
        ).then(({ mountLibraryPage }) => {
          mountIfPresent("page-library", mountLibraryPage);
        });
    } else if (page === "lobbies") {
      loader = () =>
        loadLazyChunk("LOBBIES_CHUNK_ERR", () =>
          import("@pages/comms/comms-lazy-entry")
        ).then(({ mountLobbiesPage }) => {
          mountIfPresent("page-lobbies", mountLobbiesPage);
          lobbiesMountedReady = true;
        });
    } else if (page === "comms") {
      loader = () =>
        loadLazyChunk("COMMS_CHUNK_ERR", () =>
          import("@pages/comms/comms-lazy-entry")
        ).then(({ mountCommsPage }) => {
          mountIfPresent("page-comms", mountCommsPage);
        });
    } else if (page === "feedback") {
      loader = () =>
        loadLazyChunk("FEEDBACK_CHUNK_ERR", () =>
          import("@pages/feedback/feedback-page")
        ).then(({ mountFeedbackPage }) => {
          mountIfPresent("page-feedback", mountFeedbackPage);
        });
    } else if (page === "admin") {
      loader = () =>
        loadLazyChunk("ADMIN_CHUNK_ERR", () =>
          import("@pages/admin/admin-page")
        ).then(({ mountAdminPage }) => {
          mountIfPresent("page-admin", mountAdminPage);
        });
    }
    if (!loader) return;
    const p = loader().catch(() => {
      lazyPageMounts.delete(page);
    });
    lazyPageMounts.set(page, p);
  };

  onAppEvent("navigate", ({ page }) => {
    ensureLazyPageMounted(page);
  });

  onAppEvent("open_crew_access_handoff", () => {
    if (lobbiesMountedReady) return;
    ensureLazyPageMounted("lobbies");
    const pending = lazyPageMounts.get("lobbies");
    if (pending) {
      void pending
        .then(() => {
          if (lobbiesMountedReady) {
            emitAppEvent("open_crew_access_handoff", {});
          }
        })
        .catch(() => {});
    }
  });

  // Pre-warm lazy rail pages on finger/cursor contact (`pointerdown` / `pointerenter` / `focus`)
  // so cold boot stays < 120 KB gz while first tap mounts with zero async flicker.
  document
    .querySelectorAll<HTMLButtonElement>(".left-rail .rail-btn[data-nav]")
    .forEach((btn) => {
      const prewarm = (): void => {
        const target = btn.dataset.nav as PageId | undefined;
        if (target) ensureLazyPageMounted(target);
      };
      btn.addEventListener("pointerenter", prewarm, { passive: true });
      btn.addEventListener("pointerdown", prewarm, { passive: true });
      btn.addEventListener("focus", prewarm, { passive: true });
    });

  registerSterileVoiceStateProvider(() => {
    const voice = getVoiceSnapshot();
    return voice.joined || voice.desiredJoined;
  });
  onVoiceStateChange(notifySterileVoiceStateMayHaveChanged);

  initRouterAndShell();
  initReturnToTopControl();
  ensureLazyPageMounted(getActivePageId());
  prewarmWeatherModuleAfterUnlock();
  onAppEvent("profile_changed", () => {
    prewarmWeatherModuleAfterUnlock();
  });
  const loadQrModals = () =>
    loadLazyChunk("QR_MODALS_CALC", () => import("@features/qr-sync/qr-modals"));
  onAppEvent("open_custom_calc_qr_share", ({ calcId }) => {
    void loadQrModals().then((m) => m.openShareFormulaQrById(calcId)).catch(() => {});
  });
  onAppEvent("open_custom_calc_qr_scanner", () => {
    void loadQrModals().then((m) => m.openQrScannerModal({ title: "SCAN FORMULA QR" })).catch(() => {});
  });
  initCrewCommsFeature();

  registerTabSyncRehydrator("profile", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initProfileStore();
      await initCompanyPackPrefsStore();
      await initWorkScreenTipsStore();
      await initStorageHealthStore();
      await initShiftRecapsStore();
    })
  );
  registerTabSyncRehydrator("aircraft", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initAircraftStore();
    })
  );
  registerTabSyncRehydrator("docs", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initDocsStore();
      emitAppEvent("library_changed", { scope: "docs" });
    })
  );
  registerTabSyncRehydrator("tasks", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initTasksStore();
      emitAppEvent("library_changed", { scope: "tasks" });
    })
  );
  registerTabSyncRehydrator("loto_config", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initLotoConfigStore();
      emitAppEvent("library_changed", { scope: "loto_config" });
    })
  );
  registerTabSyncRehydrator("known_tails", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initKnownTailsStore();
    })
  );
  registerTabSyncRehydrator("home_workspace", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initHomeWorkspaceStore();
    })
  );
  registerTabSyncRehydrator("toolkit", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initToolLayoutStore();
      emitAppEvent("library_changed", { scope: "toolkit" });
    })
  );
  initMultiTabSyncChannel();

  registerPoliteServiceWorker();
}

export async function bootstrapDownLockApp(): Promise<void> {
  bindVitePreloadErrorHandler();

  const enterStudioRoute = async (): Promise<void> => {
    const appShell = document.querySelector<HTMLElement>(".app-shell");
    appShell?.classList.add("hidden");
    const hostEl = ensureStudioHostElement();
    hostEl.classList.remove("hidden");
    if (activeStudioCtrl) return;
    const { mountStudioPage } = await loadLazyChunk("STUDIO_CHUNK_ERR", () =>
      import("@pages/studio/desktop-studio-page")
    );
    if (!isStudioHashRoute(window.location.hash)) {
      hostEl.classList.add("hidden");
      appShell?.classList.remove("hidden");
      return;
    }
    activeStudioCtrl = mountStudioPage({
      hostEl,
      onExitToMechanicApp: () => {
        void exitStudioRoute();
      }
    });
  };

  const exitStudioRoute = async (): Promise<void> => {
    if (activeStudioCtrl) {
      const ctrl = activeStudioCtrl;
      activeStudioCtrl = null;
      ctrl.unmount();
    }
    const hostEl = document.getElementById("studio-root");
    hostEl?.classList.add("hidden");
    const appShell = document.querySelector<HTMLElement>(".app-shell");
    appShell?.classList.remove("hidden");
    if (
      typeof window !== "undefined" &&
      isStudioHashRoute(window.location.hash) &&
      window.history?.replaceState
    ) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`
      );
    }
    await bootstrapMechanicWorkspace();
  };

  if (!hashRouteListenerBound && typeof window !== "undefined") {
    hashRouteListenerBound = true;
    window.addEventListener("hashchange", () => {
      if (isStudioHashRoute(window.location.hash)) {
        void enterStudioRoute().catch(() => {});
      } else if (activeStudioCtrl) {
        void exitStudioRoute().catch(() => {});
      }
    });
  }

  if (
    typeof window !== "undefined" &&
    isStudioHashRoute(window.location.hash)
  ) {
    await enterStudioRoute();
    return;
  }

  await bootstrapMechanicWorkspace();
}

if (typeof document !== "undefined") {
  void bootstrapDownLockApp();
}
