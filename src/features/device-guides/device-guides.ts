import { initAircraftStore } from "@entities/aircraft/store";
import { initDocsStore } from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { initShiftRecapsStore } from "@entities/profile/shift-recaps";
import {
  initStorageHealthStore,
  requestSilentPersistentStorage,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import {
  getProfile,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import { initToolLayoutStore } from "@entities/toolkit/store";
import { clearWeatherMemoryCache } from "@entities/weather/store";
import {
  APP_VERSION,
  FAA_SHARDS_CACHE_NAME,
  IDB_STORES
} from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent } from "@shared/lib/events";
import { detectBrowserFamily, detectDevicePlatform } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { idbClear } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";
import { showToast } from "@shared/ui/toast-modal";

export type MediaPermissionLevel = "granted" | "denied" | "prompt";

export interface DevicePermissionSnapshot {
  readonly mic: MediaPermissionLevel;
  readonly camera: MediaPermissionLevel;
  readonly storageQuotaLabel: string;
}

interface BeforeInstallPromptEventLike extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>;
}

let deferredInstallPrompt: BeforeInstallPromptEventLike | null = null;
let lastKnownMicPerm: MediaPermissionLevel = "prompt";
let lastKnownCamPerm: MediaPermissionLevel = "prompt";
let persistenceRequested = false;

export function requestPersistentStorageOnce(): void {
  if (persistenceRequested || typeof navigator === "undefined") return;
  persistenceRequested = true;
  void requestSilentPersistentStorage();
}

export function initDeviceGuidesFeature(): void {
  if (typeof window === "undefined") return;

  window.addEventListener("beforeinstallprompt", (ev: Event) => {
    ev.preventDefault();
    deferredInstallPrompt = ev as BeforeInstallPromptEventLike;
    emitAppEvent("pwa_install_available", { available: true });
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    emitAppEvent("pwa_install_available", { available: false });
    showToast("DOWNLOCK HUD INSTALLED", "success");
  });

  window.addEventListener(
    "pointerdown",
    () => {
      requestPersistentStorageOnce();
    },
    { once: true }
  );
}

export function hasDeferredInstallPrompt(): boolean {
  return deferredInstallPrompt !== null;
}

export function getPermanentPermissionGuideSteps(): {
  readonly osTitle: string;
  readonly osPrimary: string;
  readonly osSecondary: string;
  readonly steps: readonly string[];
} {
  const platform = detectDevicePlatform();
  const browser = detectBrowserFamily();
  const osSecondary = "PERMANENT CAMERA & MIC ACCESS";

  const makeResult = (
    osPrimary: string,
    steps: readonly string[]
  ): {
    readonly osTitle: string;
    readonly osPrimary: string;
    readonly osSecondary: string;
    readonly steps: readonly string[];
  } => ({
    osTitle: `${osPrimary} ${osSecondary}`,
    osPrimary,
    osSecondary,
    steps
  });

  if (platform.isIpad || platform.isIos) {
    return makeResult("IPADOS / IOS SAFARI", [
      "Tap the Page Menu or 'aA' icon in the Safari address bar.",
      "Select 'Website Settings' from the menu.",
      "Set both 'Camera' and 'Microphone' to 'Allow' (instead of 'Ask') so your device does not re-prompt mid-shift."
    ]);
  }

  if (browser === "samsung") {
    return makeResult("SAMSUNG INTERNET", [
      "Tap the menu icon (≡) in Samsung Internet -> 'Settings' -> 'Sites and downloads' -> 'Site permissions'.",
      "Open both 'Camera' and 'Microphone', turn them on, and ensure downlockhud.app is allowed (or tap the lock icon in the address bar -> 'Permissions').",
      "If blocked by your phone, open Samsung 'Settings' -> 'Apps' -> 'Samsung Internet' -> 'Permissions' and set 'Camera' & 'Microphone' to 'Allow only while using the app'."
    ]);
  }

  if (platform.isAndroid) {
    if (browser === "firefox") {
      return makeResult("ANDROID FIREFOX", [
        "Tap the lock icon next to downlockhud.app in the Firefox address bar (or menu ⋮ -> 'Settings' -> 'Site permissions').",
        "Allow both 'Camera' and 'Microphone' and check 'Remember decision for this site' when prompted.",
        "If blocked by Android, open 'Settings' -> 'Apps' -> 'Firefox' -> 'Permissions' -> allow 'Camera' & 'Microphone'."
      ]);
    }

    if (browser === "edge" || browser === "brave" || browser === "chrome") {
      const appName =
        browser === "edge" ? "Edge" : browser === "brave" ? "Brave" : "Chrome";
      return makeResult(`ANDROID ${appName.toUpperCase()}`, [
        `Tap the tune / lock icon to the left of downlockhud.app in the ${appName} address bar -> 'Permissions'.`,
        "Set both 'Camera' and 'Microphone' to 'Allow'.",
        `If blocked by Android, open 'Settings' -> 'Apps' -> '${appName}' -> 'Permissions' -> allow 'Camera' & 'Microphone'.`
      ]);
    }

    return makeResult("ANDROID BROWSER", [
      "Tap the lock / site icon in your browser address bar (or browser menu -> 'Settings' -> 'Site permissions').",
      "Allow both 'Camera' and 'Microphone' for downlockhud.app.",
      "In Android 'Settings' -> 'Apps' -> select your browser -> 'Permissions' -> allow 'Camera' & 'Microphone'."
    ]);
  }

  if (browser === "safari") {
    return makeResult("MACOS SAFARI", [
      "Open 'Safari' -> 'Settings for downlockhud.app...' (or right-click the address bar).",
      "Set both 'Camera' and 'Microphone' to 'Allow' so Safari does not re-prompt."
    ]);
  }

  return makeResult("DESKTOP BROWSER", [
    "Click the tune / lock icon next to downlockhud.app in the address bar.",
    "Set both 'Camera' and 'Microphone' to 'Allow', then refresh once if previously blocked."
  ]);
}

async function formatLocalQuotaSummary(): Promise<string> {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.estimate !== "function"
  ) {
    return "STORAGE QUOTA: LOCAL ON-DEVICE";
  }

  try {
    const est = await navigator.storage.estimate();
    if (typeof est.usage === "number" && typeof est.quota === "number" && est.quota > 0) {
      const usedMb = (est.usage / (1024 * 1024)).toFixed(1);
      const pct = ((est.usage / est.quota) * 100).toFixed(1);
      return `LOCAL STORAGE USED: ${usedMb} MB (${pct}%)`;
    }
  } catch {
    // Ignore storage estimate quirks
  }
  return "STORAGE QUOTA: LOCAL ON-DEVICE";
}

export async function queryPassiveMediaPermissions(): Promise<DevicePermissionSnapshot> {
  if (typeof navigator !== "undefined" && "permissions" in navigator && navigator.permissions?.query) {
    const checkOne = async (
      name: "microphone" | "camera",
      fallback: MediaPermissionLevel
    ): Promise<MediaPermissionLevel> => {
      try {
        const res = await navigator.permissions.query({
          name: name as PermissionName
        });
        if (res.state === "granted" || res.state === "denied" || res.state === "prompt") {
          return res.state;
        }
      } catch {
        // Safari may reject camera/microphone in permissions.query before first prompt
      }
      return fallback;
    };

    const [mic, cam] = await Promise.all([
      checkOne("microphone", lastKnownMicPerm),
      checkOne("camera", lastKnownCamPerm)
    ]);
    lastKnownMicPerm = mic;
    lastKnownCamPerm = cam;
  }

  return {
    mic: lastKnownMicPerm,
    camera: lastKnownCamPerm,
    storageQuotaLabel: await formatLocalQuotaSummary()
  };
}

export async function runExplicitMicCameraPrecheck(): Promise<DevicePermissionSnapshot> {
  requestPersistentStorageOnce();

  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    showToast("MEDIA DEVICES API UNAVAILABLE IN THIS BROWSER", "error");
    return queryPassiveMediaPermissions();
  }

  try {
    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false
    });
    micStream.getTracks().forEach((t) => t.stop());
    lastKnownMicPerm = "granted";
  } catch {
    lastKnownMicPerm = "denied";
  }

  try {
    const camStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" } }
    });
    camStream.getTracks().forEach((t) => t.stop());
    lastKnownCamPerm = "granted";
  } catch {
    lastKnownCamPerm = "denied";
  }

  if (lastKnownMicPerm === "granted" && lastKnownCamPerm === "granted") {
    showToast("MIC & CAMERA VERIFIED AND RELEASED", "success");
  } else {
    showToast("PERMISSION BLOCKED — FOLLOW DEVICE RECOVERY STEPS BELOW", "error");
  }

  return {
    mic: lastKnownMicPerm,
    camera: lastKnownCamPerm,
    storageQuotaLabel: await formatLocalQuotaSummary()
  };
}

export function openInstallAppModal(): void {
  const browser = detectBrowserFamily();
  void loadLazyChunk("INSTALL_MODAL_CHUNK_ERR", () => import("./guide-modals"))
    .then((m) =>
      m.openInstallAppModalBody({
        isSamsung: browser === "samsung",
        canTriggerNativeInstall: Boolean(deferredInstallPrompt),
        onTriggerNativeInstall: () => {
          const promptEvent = deferredInstallPrompt;
          deferredInstallPrompt = null;
          emitAppEvent("pwa_install_available", { available: false });
          if (promptEvent) {
            void promptEvent.prompt();
          }
        }
      })
    )
    .catch(() => {
      recordDiagnosticError("LAZY", "INSTALL_MODAL_CHUNK_ERR");
    });
}

export function openSplitScreenGuideModal(): void {
  void loadLazyChunk("GUIDE_MODAL_CHUNK_ERR", () => import("./guide-modals"))
    .then((m) => m.openSplitScreenGuideModal())
    .catch(() => {
      recordDiagnosticError("LAZY", "GUIDE_MODAL_CHUNK_ERR");
    });
}

export function openIpadNoiseFilterModal(): void {
  void loadLazyChunk("GUIDE_MODAL_CHUNK_ERR", () => import("./guide-modals"))
    .then((m) => m.openIpadNoiseFilterModal())
    .catch(() => {
      recordDiagnosticError("LAZY", "GUIDE_MODAL_CHUNK_ERR");
    });
}

export function openPrivacyAndArchitectureModal(): void {
  void loadLazyChunk("GUIDE_MODAL_CHUNK_ERR", () => import("./guide-modals"))
    .then((m) => m.openPrivacyAndArchitectureModal())
    .catch(() => {
      recordDiagnosticError("LAZY", "GUIDE_MODAL_CHUNK_ERR");
    });
}

export function hasUnseenWhatsNew(): boolean {
  return getProfile().lastSeenWhatsNew !== APP_VERSION;
}

export function openWhatsNewModal(): void {
  if (hasUnseenWhatsNew()) {
    void updateProfile({ lastSeenWhatsNew: APP_VERSION });
  }
  void loadLazyChunk("WHATS_NEW_MODAL_CHUNK_ERR", () =>
    import("./guide-modals")
  )
    .then((m) => m.openWhatsNewModalBody())
    .catch(() => {
      recordDiagnosticError("LAZY", "WHATS_NEW_MODAL_CHUNK_ERR");
    });
}

export async function purgeAllLocalDeviceStorage(): Promise<void> {
  emitAppEvent("storage_reset_pre_teardown", {});
  clearWeatherMemoryCache();

  if (typeof caches !== "undefined" && typeof caches.delete === "function") {
    try {
      await caches.delete(FAA_SHARDS_CACHE_NAME);
    } catch {
      // Ignore CacheStorage errors in restricted browser contexts
    }
  }

  await runWithUnsavedTrackingSuspended(async () => {
    await deleteLocalPrefix("wngman");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    try {
      if (typeof localStorage !== "undefined") localStorage.clear();
    } catch {
      // Ignore Web Storage access errors in private/restricted modes
    }
    try {
      if (typeof sessionStorage !== "undefined") sessionStorage.clear();
    } catch {
      // Ignore sessionStorage access errors
    }

    await initProfileStore();
    await Promise.all([
      initStorageHealthStore(),
      initShiftRecapsStore(),
      initKnownTailsStore(),
      initLotoConfigStore(),
      initHomeWorkspaceStore(),
      initTasksStore(),
      initToolLayoutStore(),
      initDocsStore(),
      initAircraftStore()
    ]);
  });
}
