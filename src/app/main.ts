import "leaflet/dist/leaflet.css";
import "@shared/styles/tokens.css";
import "@shared/styles/shell.css";
import "@shared/styles/workspace.css";
import "@shared/styles/library-weather.css";
import "@shared/styles/comms-profile-admin.css";
import "@shared/styles/profile-admin.css";
import "@shared/styles/smart-workflows.css";
import "@shared/styles/toolkit.css";

import { initRouterAndShell } from "@app/router-shell";
import { initAircraftStore } from "@entities/aircraft/store";
import { initDocsStore } from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import {
  initStorageHealthStore,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import {
  getHomeStationIcao,
  initProfileStore
} from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import { initToolLayoutStore } from "@entities/toolkit/store";
import { initWeatherStore } from "@entities/weather/store";
import { initCrewCommsFeature } from "@features/crew-comms/comms-client";
import { initDeviceGuidesFeature } from "@features/device-guides/device-guides";
import { mountCowlsPage } from "@pages/aircraft/cowls-page";
import { mountLotoPage } from "@pages/aircraft/loto-page";
import { mountOverviewPage } from "@pages/aircraft/overview-page";
import {
  mountQuickRefPage,
  mountTasksPage
} from "@pages/aircraft/tasks-quickref-pages";
import { mountCommsPage } from "@pages/comms/comms-page";
import { mountLobbiesPage } from "@pages/comms/lobbies-page";
import { mountHomePage } from "@pages/home/home-page";
import { mountLibraryPage } from "@pages/library/library-page";
import { mountProfilePage } from "@pages/profile/profile-page";
import { mountWeatherPage } from "@pages/weather/weather-page";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import {
  initMultiTabSyncChannel,
  registerTabSyncRehydrator
} from "@shared/lib/tab-sync";
import { initResponsivePlaceholders } from "@shared/ui/responsive-placeholder";

function mountIfPresent(
  elementId: string,
  mountFn: (el: HTMLElement) => void
): void {
  const el = document.getElementById(elementId);
  if (el) {
    mountFn(el);
  }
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

  const revealUpdateBanner = (worker: ServiceWorker): void => {
    waitingWorker = worker;
    bannerEl?.classList.remove("hidden");
    emitAppEvent("sw_update_ready", { buildHash: "next" });
  };

  refreshBtn?.addEventListener("click", () => {
    refreshRequested = true;
    if (waitingWorker) {
      waitingWorker.postMessage({ type: "SKIP_WAITING" });
    } else {
      window.location.reload();
    }
  });

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadingForUpdate) return;
    if (!hadInitialController && !refreshRequested) return;
    reloadingForUpdate = true;
    window.location.reload();
  });

  const startSwRegistration = (): void => {
    void (async () => {
      try {
        const reg = await navigator.serviceWorker.register("/sw.js", {
          scope: "/"
        });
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

export async function bootstrapWngmanApp(): Promise<void> {
  try {
    await initProfileStore();
    await Promise.all([
      initStorageHealthStore(),
      initKnownTailsStore(),
      initLotoConfigStore(),
      initHomeWorkspaceStore(),
      initTasksStore(),
      initToolLayoutStore(),
      initDocsStore()
    ]);
    await initAircraftStore();
    await initWeatherStore(getHomeStationIcao());
  } catch {
    recordDiagnosticError("BOOT", "STORE_INIT_PARTIAL");
  }

  initDeviceGuidesFeature();
  initResponsivePlaceholders();

  mountIfPresent("page-home", mountHomePage);
  mountIfPresent("page-overview", mountOverviewPage);
  mountIfPresent("page-cowls", mountCowlsPage);
  mountIfPresent("page-loto", mountLotoPage);
  mountIfPresent("page-routines", mountTasksPage);
  mountIfPresent("page-quickref", mountQuickRefPage);
  mountIfPresent("page-weather", mountWeatherPage);
  mountIfPresent("page-lobbies", mountLobbiesPage);
  mountIfPresent("page-comms", mountCommsPage);
  mountIfPresent("page-library", mountLibraryPage);
  mountIfPresent("page-profile", mountProfilePage);

  let feedbackMountPromise: Promise<void> | null = null;
  let adminMountPromise: Promise<void> | null = null;

  const ensureFeedbackMounted = (): Promise<void> => {
    if (!feedbackMountPromise) {
      feedbackMountPromise = import("@pages/feedback/feedback-page")
        .then(({ mountFeedbackPage }) => {
          mountIfPresent("page-feedback", mountFeedbackPage);
        })
        .catch(() => {
          feedbackMountPromise = null;
          recordDiagnosticError("LAZY", "FEEDBACK_CHUNK_ERR");
        });
    }
    return feedbackMountPromise;
  };

  const ensureAdminMounted = (): Promise<void> => {
    if (!adminMountPromise) {
      adminMountPromise = import("@pages/admin/admin-page")
        .then(({ mountAdminPage }) => {
          mountIfPresent("page-admin", mountAdminPage);
        })
        .catch(() => {
          adminMountPromise = null;
          recordDiagnosticError("LAZY", "ADMIN_CHUNK_ERR");
        });
    }
    return adminMountPromise;
  };

  onAppEvent("navigate", ({ page }) => {
    if (page === "feedback") void ensureFeedbackMounted();
    else if (page === "admin") void ensureAdminMounted();
  });

  initRouterAndShell();
  initCrewCommsFeature();

  registerTabSyncRehydrator("profile", () =>
    runWithUnsavedTrackingSuspended(async () => {
      await initProfileStore();
      await initStorageHealthStore();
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

if (typeof document !== "undefined") {
  void bootstrapWngmanApp();
}