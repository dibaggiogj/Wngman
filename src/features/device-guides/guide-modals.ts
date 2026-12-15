import type { MechanicGuideRootId } from "./device-guides";
import { APP_NAME, WHATS_NEW_RELEASES } from "@shared/config/constants";
import { APP_BUILD_ID, resolveAppEnv } from "@shared/lib/diagnostics";
import { detectBrowserFamily, detectDevicePlatform } from "@shared/lib/format";
import { openCustomModal } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function getPermanentPermissionGuideSteps(): {
  readonly osTitle: string;
  readonly osPrimary: string;
  readonly osSecondary: string;
  readonly steps: readonly string[];
} {
  const platform = detectDevicePlatform();
  const browser = detectBrowserFamily();
  const osSecondary = "PERMANENT CAMERA & MIC ACCESS";

  const makeResult = (osPrimary: string, steps: readonly string[]) => ({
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
      const appName = browser === "edge" ? "Edge" : browser === "brave" ? "Brave" : "Chrome";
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

function gmEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (id) n.id = id;
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function gmBtn(className: string, label: string, onClick: () => void, id?: string): HTMLButtonElement {
  const b = gmEl("button", className, label, id);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function appendCloseActions(bodyEl: HTMLElement, close: () => void, closeId?: string): void {
  const actions = gmEl("div", "modal-actions");
  actions.appendChild(gmBtn("btn-secondary", "CLOSE", close, closeId));
  bodyEl.appendChild(actions);
}

export function appendGuideSteps(parent: HTMLElement, steps: readonly string[]): void {
  const list = gmEl("div", "guide-steps-list");
  steps.forEach((stepText, idx) => {
    const row = gmEl("div", "guide-step");
    row.append(gmEl("span", "guide-step-num", String(idx + 1)), gmEl("span", undefined, stepText));
    list.appendChild(row);
  });
  parent.appendChild(list);
}

export function openInstallAppModalBody(options: {
  readonly isSamsung: boolean;
  readonly canTriggerNativeInstall: boolean;
  readonly onTriggerNativeInstall: () => void;
}): void {
  const platform = detectDevicePlatform();

  openCustomModal({
    title: "INSTALL FULL SCREEN APP",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      if (platform.isStandalone) {
        bodyEl.appendChild(
          gmEl(
            "div",
            "modal-message",
            "DOWNLOCK HUD IS ALREADY RUNNING IN FULL-SCREEN STANDALONE APP MODE ON THIS DEVICE."
          )
        );
      } else if (platform.isIpad || platform.isIos) {
        bodyEl.appendChild(
          gmEl(
            "div",
            "install-container-warning",
            "ALREADY SET UP DOWNLOCK HUD IN SAFARI? EXPORT A BACKUP FIRST — THE HOME SCREEN ICON STARTS WITH SEPARATE STORAGE."
          )
        );
        appendGuideSteps(bodyEl, [
          "Open downlockhud.app in Safari and tap the Share button (square with up arrow) in the top bar.",
          "Scroll down and tap 'Add to Home Screen' (ensure 'Open as Web App' is enabled).",
          "Tap 'Add' — launch DownLock HUD from your Home Screen icon for full-screen offline protection.",
          "After launching from your Home Screen icon, tap 'RESTORE FROM BACKUP' on PROFILE to bring over any Safari setup."
        ]);
      } else if (options.canTriggerNativeInstall) {
        appendGuideSteps(bodyEl, [
          "Installing adds DownLock HUD to your Home Screen or taskbar in full-screen standalone mode.",
          "All offline caches, local photos, and PDF documents stay stored on this device.",
          "Tap 'INSTALL' below to launch your device's native install prompt."
        ]);
      } else if (options.isSamsung) {
        appendGuideSteps(bodyEl, [
          "Tap the menu icon (≡) in Samsung Internet (or tap the '+' install icon in the address bar).",
          "Select 'Add page to' -> 'Home screen'.",
          "Confirm 'Install' to launch DownLock HUD in full-screen standalone mode."
        ]);
      } else {
        appendGuideSteps(bodyEl, [
          "Tap your browser menu (⋮ or ⋯) in the corner of the screen.",
          "Select 'Install app' or 'Add to Home Screen'.",
          "Confirm to launch DownLock HUD in full-screen standalone mode."
        ]);
      }

      if (!platform.isStandalone && options.canTriggerNativeInstall) {
        const actions = gmEl("div", "modal-actions");
        actions.append(
          gmBtn("btn-secondary", "CANCEL", handle.close),
          gmBtn("btn-primary", "INSTALL", () => {
            handle.close();
            options.onTriggerNativeInstall();
          })
        );
        bodyEl.appendChild(actions);
      } else {
        appendCloseActions(bodyEl, handle.close);
      }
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
      appendGuideSteps(
        bodyEl,
        platform.isIpad
          ? [
              "Tap the three multitasking dots (•••) at the very top center of your iPad screen.",
              "Choose 'Split View' or 'Slide Over' to dock DownLock HUD to one side.",
              "Select your manual viewer or logbook app on the other half for side-by-side LOTO & walkaround tracking."
            ]
          : platform.isAndroid
            ? [
                "Open your Android Recents / app switcher view.",
                "Tap the app icon at the top of the card and select 'Open in split screen view'.",
                "Choose your second app for side-by-side reference."
              ]
            : [
                "On Windows: press Win + Left Arrow (or Right Arrow) to snap DownLock HUD to half your display.",
                "On macOS / mobile: use window tiling or tablet Split View to keep LOTO & NOTEPAD visible beside manuals."
              ]
      );
      appendCloseActions(bodyEl, handle.close);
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
      const livePill = gmEl("div", "guide-live-pill");
      livePill.append(
        gmEl("span", "guide-mic-dot"),
        gmEl("span", undefined, "ENABLE WHILE ORANGE MIC DOT IS ACTIVE")
      );
      bodyEl.appendChild(livePill);
      appendGuideSteps(bodyEl, [
        "Tap 'JOIN VOICE' inside a CREW COMMS room first so your iPad microphone is active.",
        "Swipe down from the top-right corner of your iPad to open Control Center and tap 'Mic Mode' at the top.",
        "Select 'Voice Isolation' to block APU, jet, and hangar roar — iPadOS remembers this automatically."
      ]);
      appendCloseActions(bodyEl, handle.close);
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
        `${APP_NAME}™ runs on a single origin (downlockhud.app) with zero third-party CDNs, zero analytics trackers, and zero airline or Google logins.`,
        "All photos, certification card scans, local LIBRARY PDFs and quick reference cards, and ETOPS tail memory stay stored strictly on this device.",
        "Public FAA Registry, NWS/NOAA weather, and flight arrival data route through stateless edge caching without storing personal data.",
        "CREW COMMS rooms are station-isolated and Crew-QR gated: audio uses encrypted WebRTC over port 443 and text chat auto-wipes after 10 hours."
      ]);
      appendCloseActions(bodyEl, handle.close);
    }
  });
}

export function openWhatsNewModalBody(): void {
  let activeTab: "highlights" | "changelog" = "highlights";
  const envTag = resolveAppEnv().toUpperCase();
  openCustomModal({
    title: `WHAT'S NEW — V${APP_BUILD_ID} (${envTag})`,
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const latest = WHATS_NEW_RELEASES[0];
      const tabsBar = gmEl("div", "wn-tabs-bar");
      const content = gmEl("div", "wn-body");
      const hlTab = gmBtn("wn-tab-btn active", "HIGHLIGHTS", () => {
        activeTab = "highlights";
        renderTabContent();
      });
      const logTab = gmBtn("wn-tab-btn", "CHANGELOG", () => {
        activeTab = "changelog";
        renderTabContent();
      });
      tabsBar.append(hlTab, logTab);

      const renderTabContent = (): void => {
        hlTab.classList.toggle("active", activeTab === "highlights");
        logTab.classList.toggle("active", activeTab === "changelog");
        content.innerHTML = "";

        if (activeTab === "highlights" && latest) {
          const banner = gmEl("div", "wn-latest-banner");
          setTwoDisplayHeading(banner, `V${latest.version} (${latest.date})`, latest.summary, " — ");
          const list = gmEl("div", "wn-highlight-list");
          for (const item of latest.highlights) {
            const card = gmEl("div", "wn-highlight-card");
            card.append(
              gmEl("div", "wn-highlight-title", item.title),
              gmEl("div", "wn-highlight-detail", item.detail)
            );
            list.appendChild(card);
          }
          content.append(banner, list);
        } else {
          const logList = gmEl("div", "wn-log-list");
          for (const rel of WHATS_NEW_RELEASES) {
            const entry = gmEl("div", "wn-log-entry");
            const ul = gmEl("ul", "wn-log-bullets");
            for (const b of rel.bullets) ul.appendChild(gmEl("li", undefined, b));
            entry.append(gmEl("div", "wn-log-head", `VERSION ${rel.version} • ${rel.date}`), ul);
            logList.appendChild(entry);
          }
          content.appendChild(logList);
        }
      };

      bodyEl.append(tabsBar, content);
      appendCloseActions(bodyEl, handle.close);
      renderTabContent();
    }
  });
}

const GUIDE_COMING_SOON =
  "The full interactive App Guide with a step-by-step table of contents and interactive screen diagrams is coming soon.";

const MECHANIC_ROOT_GUIDE_PREVIEWS: Record<
  MechanicGuideRootId,
  { readonly title: string; readonly steps: readonly string[] }
> = {
  profile: {
    title: "PROFILE GUIDE",
    steps: [
      "Enter Last Name, First Initial, Station, and My Fleets once to unlock all offline workspace tabs on this device.",
      "Customize Color Theme (Dark, Light, or Night Red), Left Rail mode, and Work Screen Tips under Display & Experience.",
      "Use Save Backup (.ZIP) in Backup & Storage anytime to protect your local workspace, documents, and personal tasks."
    ]
  },
  home: {
    title: "HOME GUIDE",
    steps: [
      "Expand Shift Board to view the station Live Board rollup or snap offline whiteboard photos.",
      "Type a 3–4 digit nose number or full tail registration in Add Aircraft to open up to 6 active aircraft tabs in the Left Rail.",
      "Use Notepad for shift checklist items, voice dictation notes, and local device photos."
    ]
  },
  overview: {
    title: "AIRCRAFT OVERVIEW GUIDE",
    steps: [
      "Tap Fleet Type, ETOPS, or Line / HGR to update turn context, or press and hold Status to post Help or OTS alerts.",
      "Track safety items in Cowls / Doors and LOTO, load reusable checklists from Tasks, or open fleet-matched Quick Ref manuals.",
      "Use Close Out & Archive Locally once all open safety items are verified, or press and hold Remove From Rail to detach locally."
    ]
  },
  lobbies: {
    title: "CREW COMMS GUIDE",
    steps: [
      "Scan a station Crew Access QR code or enter a backup code once online to unlock live station lobbies and aircraft sync.",
      "Star frequent station rooms to pin them under Favorite Lobbies for unread chat and active voice indicators.",
      "Open any station or aircraft room for push-to-talk voice, hands-free Hot Mic, Pocket Lock, and 10-hour Shift Chat."
    ]
  },
  weather: {
    title: "WEATHER GUIDE",
    steps: [
      "Review current station METAR temperature, humidity, sustained wind, peak gust, and altimeter readings.",
      "Toggle °F / °C and MPH / KT units anytime; cached station weather remains readable offline with an amber staleness timestamp after 60 minutes.",
      "Pan or pause the Live NEXRAD radar loop and tap Re-Center to snap back to your home station."
    ]
  }
};

export function openMechanicAppGuidePreviewBody(
  rootId: MechanicGuideRootId
): void {
  const def = MECHANIC_ROOT_GUIDE_PREVIEWS[rootId];
  openCustomModal({
    id: "modal_app_guide_preview",
    title: def.title,
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const notice = gmEl("div", "guide-preview-notice sentence-case");
      setNonDanglingText(notice, GUIDE_COMING_SOON);
      bodyEl.appendChild(notice);
      appendGuideSteps(bodyEl, def.steps);
      appendCloseActions(bodyEl, handle.close, "btn-app-guide-preview-close");
    }
  });
}
