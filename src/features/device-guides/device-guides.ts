import { initAircraftStore } from "@entities/aircraft/store";
import { initDocsStore } from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import {
  getProfile,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import { initToolLayoutStore } from "@entities/toolkit/store";
import {
  APP_NAME,
  APP_VERSION,
  IDB_STORES,
  WHATS_NEW_RELEASES
} from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { detectDevicePlatform } from "@shared/lib/format";
import { idbClear } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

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

type DetectedBrowserFamily =
  | "samsung"
  | "firefox"
  | "edge"
  | "brave"
  | "chrome"
  | "safari"
  | "generic";

let deferredInstallPrompt: BeforeInstallPromptEventLike | null = null;
let lastKnownMicPerm: MediaPermissionLevel = "prompt";
let lastKnownCamPerm: MediaPermissionLevel = "prompt";
let persistenceRequested = false;

function detectBrowserFamily(): DetectedBrowserFamily {
  if (typeof navigator === "undefined") return "generic";
  const ua = navigator.userAgent || "";
  const navWithBrave = navigator as Navigator & { brave?: unknown };

  if (/SamsungBrowser/i.test(ua)) return "samsung";
  if (/Firefox|FxiOS/i.test(ua)) return "firefox";
  if (/EdgA|EdgiOS|Edg\//i.test(ua)) return "edge";
  if (Boolean(navWithBrave.brave) || /Brave/i.test(ua)) return "brave";
  if (/Chrome|Chromium|CriOS/i.test(ua)) return "chrome";
  if (/Safari/i.test(ua)) return "safari";
  return "generic";
}

function appendGuideSteps(
  parent: HTMLElement,
  steps: readonly string[]
): void {
  const list = document.createElement("div");
  list.className = "guide-steps-list";

  steps.forEach((stepText, idx) => {
    const row = document.createElement("div");
    row.className = "guide-step";

    const num = document.createElement("span");
    num.className = "guide-step-num";
    num.textContent = String(idx + 1);

    const copy = document.createElement("span");
    copy.textContent = stepText;

    row.append(num, copy);
    list.appendChild(row);
  });

  parent.appendChild(list);
}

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
      "OPEN BOTH 'CAMERA' AND 'MICROPHONE', TURN THEM ON, AND ENSURE WNGMAN.APP IS ALLOWED (OR TAP THE LOCK ICON IN THE ADDRESS BAR -> 'PERMISSIONS').",
      "IF BLOCKED BY YOUR PHONE, OPEN SAMSUNG 'SETTINGS' -> 'APPS' -> 'SAMSUNG INTERNET' -> 'PERMISSIONS' AND SET 'CAMERA' & 'MICROPHONE' TO 'ALLOW ONLY WHILE USING THE APP'."
    ]);
  }

  if (platform.isAndroid) {
    if (browser === "firefox") {
      return makeResult("ANDROID FIREFOX", [
        "TAP THE LOCK ICON NEXT TO WNGMAN.APP IN THE FIREFOX ADDRESS BAR (OR MENU ⋮ -> 'SETTINGS' -> 'SITE PERMISSIONS').",
        "ALLOW BOTH 'CAMERA' AND 'MICROPHONE' AND CHECK 'REMEMBER DECISION FOR THIS SITE' WHEN PROMPTED.",
        "IF BLOCKED BY ANDROID, OPEN 'SETTINGS' -> 'APPS' -> 'FIREFOX' -> 'PERMISSIONS' -> ALLOW 'CAMERA' & 'MICROPHONE'."
      ]);
    }

    if (browser === "edge" || browser === "brave" || browser === "chrome") {
      const appName =
        browser === "edge" ? "EDGE" : browser === "brave" ? "BRAVE" : "CHROME";
      return makeResult(`ANDROID ${appName}`, [
        `TAP THE TUNE / LOCK ICON TO THE LEFT OF WNGMAN.APP IN THE ${appName} ADDRESS BAR -> 'PERMISSIONS'.`,
        "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW'.",
        `IF BLOCKED BY ANDROID, OPEN 'SETTINGS' -> 'APPS' -> '${appName}' -> 'PERMISSIONS' -> ALLOW 'CAMERA' & 'MICROPHONE'.`
      ]);
    }

    return makeResult("ANDROID BROWSER", [
      "TAP THE LOCK / SITE ICON IN YOUR BROWSER ADDRESS BAR (OR BROWSER MENU -> 'SETTINGS' -> 'SITE PERMISSIONS').",
      "ALLOW BOTH 'CAMERA' AND 'MICROPHONE' FOR WNGMAN.APP.",
      "IN ANDROID 'SETTINGS' -> 'APPS' -> SELECT YOUR BROWSER -> 'PERMISSIONS' -> ALLOW 'CAMERA' & 'MICROPHONE'."
    ]);
  }

  if (browser === "safari") {
    return makeResult("MACOS SAFARI", [
      "OPEN 'SAFARI' -> 'SETTINGS FOR WNGMAN.APP...' (OR RIGHT-CLICK THE ADDRESS BAR).",
      "SET BOTH 'CAMERA' AND 'MICROPHONE' TO 'ALLOW' SO SAFARI DOES NOT RE-PROMPT."
    ]);
  }

  return makeResult("DESKTOP BROWSER", [
    "CLICK THE TUNE / LOCK ICON NEXT TO WNGMAN.APP IN THE ADDRESS BAR.",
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
  const platform = detectDevicePlatform();
  const browser = detectBrowserFamily();

  openCustomModal({
    title: "INSTALL FULL SCREEN APP",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      if (platform.isStandalone) {
        const note = document.createElement("div");
        note.className = "modal-message";
        note.textContent =
          "MX WNGMAN IS ALREADY RUNNING IN FULL-SCREEN STANDALONE APP MODE ON THIS DEVICE.";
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
      } else if (browser === "samsung") {
        appendGuideSteps(bodyEl, [
          "TAP THE MENU ICON (≡) IN SAMSUNG INTERNET (OR TAP THE '+' INSTALL ICON IN THE ADDRESS BAR).",
          "SELECT 'ADD PAGE TO' -> 'HOME SCREEN'.",
          "CONFIRM 'INSTALL' TO LAUNCH MX WNGMAN IN FULL-SCREEN STANDALONE MODE."
        ]);
      } else {
        appendGuideSteps(bodyEl, [
          "TAP YOUR BROWSER MENU (⋮ OR ⋯) IN THE CORNER OF THE SCREEN.",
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
          if (promptEvent) {
            void promptEvent.prompt();
          }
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

export function openSplitScreenGuideModal(): void {
  const platform = detectDevicePlatform();

  openCustomModal({
    title: "TRY SPLIT SCREEN MODE",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      if (platform.isIpad) {
        appendGuideSteps(bodyEl, [
          "TAP THE THREE MULTITASKING DOTS (•••) AT THE VERY TOP CENTER OF YOUR IPAD SCREEN.",
          "CHOOSE 'SPLIT VIEW' OR 'SLIDE OVER' TO DOCK MX WNGMAN TO ONE SIDE.",
          "SELECT YOUR MANUAL VIEWER OR LOGBOOK APP ON THE OTHER HALF FOR SIDE-BY-SIDE LOTO & WALKAROUND TRACKING."
        ]);
      } else if (platform.isAndroid) {
        appendGuideSteps(bodyEl, [
          "OPEN YOUR ANDROID RECENTS / APP SWITCHER VIEW.",
          "TAP THE APP ICON AT THE TOP OF THE CARD AND SELECT 'OPEN IN SPLIT SCREEN VIEW'.",
          "CHOOSE YOUR SECOND APP FOR SIDE-BY-SIDE REFERENCE."
        ]);
      } else {
        appendGuideSteps(bodyEl, [
          "ON WINDOWS: PRESS WIN + LEFT ARROW (OR RIGHT ARROW) TO SNAP MX WNGMAN TO HALF YOUR DISPLAY.",
          "ON MACOS / MOBILE: USE WINDOW TILING OR TABLET SPLIT VIEW TO KEEP LOTO & NOTEPAD VISIBLE BESIDE MANUALS."
        ]);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-primary";
      doneBtn.textContent = "DONE";
      doneBtn.addEventListener("click", handle.close);
      actions.appendChild(doneBtn);
      bodyEl.appendChild(actions);
    }
  });
}

export function openIpadNoiseFilterModal(): void {
  openCustomModal({
    title: "IPAD NOISE FILTER (VOICE ISOLATION)",
    titlePrimary: "IPAD NOISE FILTER",
    titleSecondary: "(VOICE ISOLATION)",
    titleConnector: " ",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const livePill = document.createElement("div");
      livePill.className = "guide-live-pill";
      const dot = document.createElement("span");
      dot.className = "guide-mic-dot";
      const pillText = document.createElement("span");
      pillText.textContent = "ENABLE WHILE ORANGE MIC DOT IS ACTIVE";
      livePill.append(dot, pillText);
      bodyEl.appendChild(livePill);

      appendGuideSteps(bodyEl, [
        "TAP 'JOIN VOICE' INSIDE A CREW COMMS ROOM FIRST SO YOUR IPAD MICROPHONE IS ACTIVE.",
        "SWIPE DOWN FROM THE TOP-RIGHT CORNER OF YOUR IPAD TO OPEN CONTROL CENTER AND TAP 'MIC MODE' AT THE TOP.",
        "SELECT 'VOICE ISOLATION' TO BLOCK APU, JET, AND HANGAR ROAR — IPADOS REMEMBERS THIS AUTOMATICALLY."
      ]);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-primary";
      doneBtn.textContent = "DONE";
      doneBtn.addEventListener("click", handle.close);
      actions.appendChild(doneBtn);
      bodyEl.appendChild(actions);
    }
  });
}

export function openPrivacyAndArchitectureModal(): void {
  openCustomModal({
    title: "PRIVACY & HOW IT WORKS",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      appendGuideSteps(bodyEl, [
        `${APP_NAME.toUpperCase()} RUNS ON A SINGLE ORIGIN (WNGMAN.APP) WITH ZERO THIRD-PARTY CDNS, ZERO ANALYTICS TRACKERS, AND ZERO AIRLINE / GOOGLE LOGINS.`,
        "ALL PHOTOS, RUN/TAXI CARD SCANS, LOCAL LIBRARY PDFS/CARDS, AND ETOPS TAIL MEMORY STAY STORED ON THIS DEVICE (OPFS + INDEXEDDB).",
        "PUBLIC FAA REGISTRY, NWS/NOAA WEATHER, AND FLIGHT ARRIVAL DATA ROUTE THROUGH STATELESS EDGE CACHING WITHOUT STORING PERSONAL DATA.",
        "CREW COMMS ROOMS ARE STATION-ISOLATED AND CREW-QR GATED: AUDIO USES ENCRYPTED WEBRTC OVER PORT 443 AND TEXT CHAT AUTO-WIPES AFTER 10 HOURS."
      ]);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-primary";
      doneBtn.textContent = "CLOSE";
      doneBtn.addEventListener("click", handle.close);
      actions.appendChild(doneBtn);
      bodyEl.appendChild(actions);
    }
  });
}

export function hasUnseenWhatsNew(): boolean {
  return getProfile().lastSeenWhatsNew !== APP_VERSION;
}

export function openWhatsNewModal(): void {
  if (hasUnseenWhatsNew()) {
    void updateProfile({ lastSeenWhatsNew: APP_VERSION });
  }

  let activeTab: "highlights" | "changelog" = "highlights";

  openCustomModal({
    title: `WHAT'S NEW — V${APP_VERSION}`,
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const latest = WHATS_NEW_RELEASES[0];

      const tabsBar = document.createElement("div");
      tabsBar.className = "wn-tabs-bar";

      const hlTab = document.createElement("button");
      hlTab.type = "button";
      hlTab.className = "wn-tab-btn active";
      hlTab.textContent = "HIGHLIGHTS";

      const logTab = document.createElement("button");
      logTab.type = "button";
      logTab.className = "wn-tab-btn";
      logTab.textContent = "CHANGELOG";

      tabsBar.append(hlTab, logTab);

      const content = document.createElement("div");
      content.className = "wn-body";

      const renderTabContent = (): void => {
        hlTab.classList.toggle("active", activeTab === "highlights");
        logTab.classList.toggle("active", activeTab === "changelog");
        content.innerHTML = "";

        if (activeTab === "highlights" && latest) {
          const banner = document.createElement("div");
          banner.className = "wn-latest-banner";
          setTwoDisplayHeading(
            banner,
            `V${latest.version} (${latest.date})`,
            latest.summary,
            " — "
          );
          content.appendChild(banner);

          const list = document.createElement("div");
          list.className = "wn-highlight-list";
          for (const item of latest.highlights) {
            const card = document.createElement("div");
            card.className = "wn-highlight-card";
            const t = document.createElement("div");
            t.className = "wn-highlight-title";
            t.textContent = item.title;
            const d = document.createElement("div");
            d.className = "wn-highlight-detail";
            d.textContent = item.detail;
            card.append(t, d);
            list.appendChild(card);
          }
          content.appendChild(list);
        } else {
          const logList = document.createElement("div");
          logList.className = "wn-log-list";
          for (const rel of WHATS_NEW_RELEASES) {
            const entry = document.createElement("div");
            entry.className = "wn-log-entry";
            const head = document.createElement("div");
            head.className = "wn-log-head";
            head.textContent = `VERSION ${rel.version} • ${rel.date}`;
            const ul = document.createElement("ul");
            ul.className = "wn-log-bullets";
            for (const b of rel.bullets) {
              const li = document.createElement("li");
              li.textContent = b;
              ul.appendChild(li);
            }
            entry.append(head, ul);
            logList.appendChild(entry);
          }
          content.appendChild(logList);
        }
      };

      hlTab.addEventListener("click", () => {
        activeTab = "highlights";
        renderTabContent();
      });
      logTab.addEventListener("click", () => {
        activeTab = "changelog";
        renderTabContent();
      });

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-primary";
      closeBtn.textContent = "GOT IT";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);

      bodyEl.append(tabsBar, content, actions);
      renderTabContent();
    }
  });
}

export async function purgeAllLocalDeviceStorage(): Promise<void> {
  await deleteLocalPrefix("wngman");
  for (const storeName of Object.values(IDB_STORES)) {
    await idbClear(storeName);
  }
  if (typeof localStorage !== "undefined") localStorage.clear();
  if (typeof sessionStorage !== "undefined") sessionStorage.clear();

  await Promise.all([
    initProfileStore(),
    initKnownTailsStore(),
    initLotoConfigStore(),
    initHomeWorkspaceStore(),
    initTasksStore(),
    initToolLayoutStore(),
    initDocsStore(),
    initAircraftStore()
  ]);
}
