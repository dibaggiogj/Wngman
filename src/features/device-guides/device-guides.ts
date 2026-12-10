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
      "TAP THE PAGE MENU OR 'AA' ICON IN THE SAFARI ADDRESS BAR.",
      "SELECT 'WEBSITE SETTINGS' FROM THE MENU.",
      "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW' (INSTEAD OF 'ASK') SO YOUR DEVICE DOES NOT RE-PROMPT MID-SHIFT."
    ]);
  }

  if (browser === "samsung") {
    return makeResult("SAMSUNG INTERNET", [
      "TAP THE MENU ICON (≡) IN SAMSUNG INTERNET -> 'SETTINGS' -> 'SITES AND DOWNLOADS' -> 'SITE PERMISSIONS'.",
      "OPEN BOTH 'CAMERA' AND 'MICROPHONE', TURN THEM ON, AND ENSURE DOWNLOCKHUD.APP IS ALLOWED (OR TAP THE LOCK ICON IN THE ADDRESS BAR -> 'PERMISSIONS').",
      "IF BLOCKED BY YOUR PHONE, OPEN SAMSUNG 'SETTINGS' -> 'APPS' -> 'SAMSUNG INTERNET' -> 'PERMISSIONS' AND SET 'CAMERA' & 'MICROPHONE' TO 'ALLOW ONLY WHILE USING THE APP'."
    ]);
  }

  if (platform.isAndroid) {
    if (browser === "firefox") {
      return makeResult("ANDROID FIREFOX", [
        "TAP THE LOCK ICON NEXT TO DOWNLOCKHUD.APP IN THE FIREFOX ADDRESS BAR (OR MENU ⋮ -> 'SETTINGS' -> 'SITE PERMISSIONS').",
        "ALLOW BOTH 'CAMERA' AND 'MICROPHONE' AND CHECK 'REMEMBER DECISION FOR THIS SITE' WHEN PROMPTED.",
        "IF BLOCKED BY ANDROID, OPEN 'SETTINGS' -> 'APPS' -> 'FIREFOX' -> 'PERMISSIONS' -> ALLOW 'CAMERA' & 'MICROPHONE'."
      ]);
    }

    if (browser === "edge" || browser === "brave" || browser === "chrome") {
      const appName =
        browser === "edge" ? "EDGE" : browser === "brave" ? "BRAVE" : "CHROME";
      return makeResult(`ANDROID ${appName}`, [
        `TAP THE TUNE / LOCK ICON TO THE LEFT OF DOWNLOCKHUD.APP IN THE ${appName} ADDRESS BAR -> 'PERMISSIONS'.`,
        "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW'.",
        `IF BLOCKED BY ANDROID, OPEN 'SETTINGS' -> 'APPS' -> '${appName}' -> 'PERMISSIONS' -> ALLOW 'CAMERA' & 'MICROPHONE'.`
      ]);
    }

    return makeResult("ANDROID BROWSER", [
      "TAP THE LOCK / SITE ICON IN YOUR BROWSER ADDRESS BAR (OR BROWSER MENU -> 'SETTINGS' -> 'SITE PERMISSIONS').",
      "ALLOW BOTH 'CAMERA' AND 'MICROPHONE' FOR DOWNLOCKHUD.APP.",
      "IN ANDROID 'SETTINGS' -> 'APPS' -> SELECT YOUR BROWSER -> 'PERMISSIONS' -> ALLOW 'CAMERA' & 'MICROPHONE'."
    ]);
  }

  if (browser === "safari") {
    return makeResult("MACOS SAFARI", [
      "OPEN 'SAFARI' -> 'SETTINGS FOR DOWNLOCKHUD.APP...' (OR RIGHT-CLICK THE ADDRESS BAR).",
      "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW' SO SAFARI DOES NOT RE-PROMPT."
    ]);
  }

  return makeResult("DESKTOP BROWSER", [
    "CLICK THE TUNE / LOCK ICON NEXT TO DOWNLOCKHUD.APP IN THE ADDRESS BAR.",
    "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW', THEN REFRESH ONCE IF PREVIOUSLY BLOCKED."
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
  void import("./guide-modals")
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
  void import("./guide-modals")
    .then((m) => m.openSplitScreenGuideModal())
    .catch(() => {
      recordDiagnosticError("LAZY", "GUIDE_MODAL_CHUNK_ERR");
    });
}

export function openIpadNoiseFilterModal(): void {
  void import("./guide-modals")
    .then((m) => m.openIpadNoiseFilterModal())
    .catch(() => {
      recordDiagnosticError("LAZY", "GUIDE_MODAL_CHUNK_ERR");
    });
}

export function openPrivacyAndArchitectureModal(): void {
  void import("./guide-modals")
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
  void import("./guide-modals")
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
