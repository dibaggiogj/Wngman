import { initAircraftStore } from "@entities/aircraft/store";
import { initDocsStore } from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { initProfileStore } from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import {
  appendGuideSteps,
  hasUnseenWhatsNew,
  openIpadNoiseFilterModal,
  openPrivacyAndArchitectureModal,
  openSplitScreenGuideModal,
  openWhatsNewModal
} from "@features/device-guides/guide-modals";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { detectDevicePlatform } from "@shared/lib/format";
import { idbClear } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export {
  hasUnseenWhatsNew,
  openIpadNoiseFilterModal,
  openPrivacyAndArchitectureModal,
  openSplitScreenGuideModal,
  openWhatsNewModal
};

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
  if (navigator.storage && typeof navigator.storage.persist === "function") {
    void navigator.storage.persist().catch(() => {});
  }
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
    showToast("MX WNGMAN INSTALLED", "success");
  });
  window.addEventListener("pointerdown", () => requestPersistentStorageOnce(), { once: true });
}

export function hasDeferredInstallPrompt(): boolean {
  return deferredInstallPrompt !== null;
}

export function getPermanentPermissionGuideSteps(): {
  readonly osTitle: string;
  readonly steps: readonly string[];
} {
  const platform = detectDevicePlatform();
  if (platform.isIpad || platform.isIos) {
    return {
      osTitle: "IPADOS / IOS PERMANENT CAMERA & MIC ACCESS",
      steps: [
        "TAP THE PAGE MENU OR 'AA' ICON IN THE SAFARI ADDRESS BAR.",
        "SELECT 'WEBSITE SETTINGS' FROM THE MENU.",
        "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW' (INSTEAD OF 'ASK') SO YOUR IPAD NEVER RE-PROMPTS MID-SHIFT."
      ]
    };
  }
  if (platform.isAndroid) {
    return {
      osTitle: "ANDROID CHROME PERMANENT CAMERA & MIC ACCESS",
      steps: [
        "TAP THE SITE TUNE / LOCK ICON TO THE LEFT OF WNGMAN.APP IN THE ADDRESS BAR.",
        "TAP 'PERMISSIONS' AND SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW'.",
        "IF PREVIOUSLY BLOCKED, ANDROID SYSTEM SETTINGS -> APPS -> CHROME -> PERMISSIONS -> ALLOW CAMERA & MICROPHONE."
      ]
    };
  }
  return {
    osTitle: "DESKTOP BROWSER PERMANENT CAMERA & MIC ACCESS",
    steps: [
      "CLICK THE LOCK / SITE SETTINGS ICON NEXT TO WNGMAN.APP IN THE ADDRESS BAR.",
      "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW'.",
      "REFRESH ONCE IF CHANGING A PREVIOUSLY BLOCKED PERMISSION."
    ]
  };
}

async function formatLocalQuotaSummary(): Promise<string> {
  if (typeof navigator === "undefined" || !navigator.storage || typeof navigator.storage.estimate !== "function") {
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
        const res = await navigator.permissions.query({ name: name as PermissionName });
        if (res.state === "granted" || res.state === "denied" || res.state === "prompt") return res.state;
      } catch {
        // Safari rejects camera/microphone before prompt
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
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    showToast("MEDIA DEVICES API UNAVAILABLE IN THIS BROWSER", "error");
    return queryPassiveMediaPermissions();
  }
  try {
    const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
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
  const platform = detectDevicePlatform();
  openCustomModal({
    title: "INSTALL FULL SCREEN APP",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      if (platform.isStandalone) {
        const note = document.createElement("div");
        note.className = "modal-message";
        note.textContent = "MX WNGMAN IS ALREADY RUNNING IN FULL-SCREEN STANDALONE APP MODE ON THIS DEVICE.";
        bodyEl.appendChild(note);
      } else if (platform.isIpad || platform.isIos) {
        appendGuideSteps(bodyEl, [
          "OPEN WNGMAN.APP IN SAFARI AND TAP THE SHARE BUTTON (SQUARE WITH UP ARROW) IN THE TOP BAR.",
          "SCROLL DOWN AND TAP 'ADD TO HOME SCREEN' (ENSURE 'OPEN AS WEB APP' IS ENABLED).",
          "TAP 'ADD' — LAUNCH MX WNGMAN FROM YOUR HOME SCREEN ICON FOR FULL-SCREEN OFFLINE PROTECTION.",
          "IMPORTANT: SAFARI TABS AND HOME SCREEN APPS USE SEPARATE ON-DEVICE STORAGE. EXPORT YOUR WORKSPACE OR LIBRARY BEFORE SWITCHING."
        ]);
      } else if (deferredInstallPrompt) {
        appendGuideSteps(bodyEl, [
          "INSTALLING ADDS MX WNGMAN TO YOUR HOME SCREEN / TASKBAR IN FULL-SCREEN STANDALONE MODE.",
          "ALL OFFLINE CACHES, LOCAL PHOTOS, AND PDF DOCUMENTS STAY STORED ON THIS DEVICE.",
          "TAP 'INSTALL' BELOW TO LAUNCH YOUR DEVICE'S NATIVE INSTALL PROMPT."
        ]);
      } else {
        appendGuideSteps(bodyEl, [
          "TAP YOUR BROWSER MENU (⋮ OR ⋯) IN THE TOP-RIGHT CORNER.",
          "SELECT 'INSTALL APP' OR 'ADD TO HOME SCREEN'.",
          "CONFIRM TO LAUNCH MX WNGMAN IN FULL-SCREEN STANDALONE MODE."
        ]);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      if (!platform.isStandalone && deferredInstallPrompt) {
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn-secondary";
        cancelBtn.textContent = "CANCEL";
        cancelBtn.addEventListener("click", handle.close);

        const installBtn = document.createElement("button");
        installBtn.type = "button";
        installBtn.className = "btn-primary";
        installBtn.textContent = "INSTALL";
        installBtn.addEventListener("click", () => {
          const promptEvent = deferredInstallPrompt;
          deferredInstallPrompt = null;
          emitAppEvent("pwa_install_available", { available: false });
          handle.close();
          if (promptEvent) void promptEvent.prompt();
        });
        actions.append(cancelBtn, installBtn);
      } else {
        const doneBtn = document.createElement("button");
        doneBtn.type = "button";
        doneBtn.className = "btn-primary";
        doneBtn.textContent = "DONE";
        doneBtn.addEventListener("click", handle.close);
        actions.appendChild(doneBtn);
      }
      bodyEl.appendChild(actions);
    }
  });
}

export async function purgeAllLocalDeviceStorage(): Promise<void> {
  await deleteLocalPrefix("wngman");
  for (const storeName of Object.values(IDB_STORES)) await idbClear(storeName);
  if (typeof localStorage !== "undefined") localStorage.clear();
  if (typeof sessionStorage !== "undefined") sessionStorage.clear();
  await Promise.all([
    initProfileStore(),
    initKnownTailsStore(),
    initLotoConfigStore(),
    initHomeWorkspaceStore(),
    initTasksStore(),
    initDocsStore(),
    initAircraftStore()
  ]);
}
