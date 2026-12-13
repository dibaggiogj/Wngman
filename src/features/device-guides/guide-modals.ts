import type { MechanicGuideRootId } from "./device-guides";
import { APP_NAME, APP_VERSION, WHATS_NEW_RELEASES } from "@shared/config/constants";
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

export function appendGuideSteps(parent: HTMLElement, steps: readonly string[]): void {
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
        const note = document.createElement("div");
        note.className = "modal-message";
        note.textContent =
          "DOWNLOCK HUD IS ALREADY RUNNING IN FULL-SCREEN STANDALONE APP MODE ON THIS DEVICE.";
        bodyEl.appendChild(note);
      } else if (platform.isIpad || platform.isIos) {
        const containerWarn = document.createElement("div");
        containerWarn.className = "install-container-warning";
        containerWarn.textContent =
          "ALREADY SET UP DOWNLOCK HUD IN SAFARI? EXPORT A BACKUP FIRST — THE HOME SCREEN ICON STARTS WITH SEPARATE STORAGE.";
        bodyEl.appendChild(containerWarn);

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

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      if (!platform.isStandalone && options.canTriggerNativeInstall) {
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
          handle.close();
          options.onTriggerNativeInstall();
        });

        actions.append(cancelBtn, installBtn);
      } else {
        const doneBtn = document.createElement("button");
        doneBtn.type = "button";
        doneBtn.className = "btn-secondary";
        doneBtn.textContent = "CLOSE";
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
          "Tap the three multitasking dots (•••) at the very top center of your iPad screen.",
          "Choose 'Split View' or 'Slide Over' to dock DownLock HUD to one side.",
          "Select your manual viewer or logbook app on the other half for side-by-side LOTO & walkaround tracking."
        ]);
      } else if (platform.isAndroid) {
        appendGuideSteps(bodyEl, [
          "Open your Android Recents / app switcher view.",
          "Tap the app icon at the top of the card and select 'Open in split screen view'.",
          "Choose your second app for side-by-side reference."
        ]);
      } else {
        appendGuideSteps(bodyEl, [
          "On Windows: press Win + Left Arrow (or Right Arrow) to snap DownLock HUD to half your display.",
          "On macOS / mobile: use window tiling or tablet Split View to keep LOTO & NOTEPAD visible beside manuals."
        ]);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-secondary";
      doneBtn.textContent = "CLOSE";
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
        "Tap 'JOIN VOICE' inside a CREW COMMS room first so your iPad microphone is active.",
        "Swipe down from the top-right corner of your iPad to open Control Center and tap 'Mic Mode' at the top.",
        "Select 'Voice Isolation' to block APU, jet, and hangar roar — iPadOS remembers this automatically."
      ]);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-secondary";
      doneBtn.textContent = "CLOSE";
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
        `${APP_NAME}™ runs on a single origin (downlockhud.app) with zero third-party CDNs, zero analytics trackers, and zero airline or Google logins.`,
        "All photos, certification card scans, local LIBRARY PDFs and quick reference cards, and ETOPS tail memory stay stored strictly on this device.",
        "Public FAA Registry, NWS/NOAA weather, and flight arrival data route through stateless edge caching without storing personal data.",
        "CREW COMMS rooms are station-isolated and Crew-QR gated: audio uses encrypted WebRTC over port 443 and text chat auto-wipes after 10 hours."
      ]);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-secondary";
      doneBtn.textContent = "CLOSE";
      doneBtn.addEventListener("click", handle.close);
      actions.appendChild(doneBtn);
      bodyEl.appendChild(actions);
    }
  });
}

export function openWhatsNewModalBody(): void {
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
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);

      bodyEl.append(tabsBar, content, actions);
      renderTabContent();
    }
  });
}

const MECHANIC_ROOT_GUIDE_PREVIEWS: Record<
  MechanicGuideRootId,
  {
    readonly title: string;
    readonly summary: string;
    readonly steps: readonly string[];
  }
> = {
  profile: {
    title: "PROFILE GUIDE",
    summary:
      "The full interactive App Guide with a step-by-step table of contents and interactive screen diagrams is coming soon.",
    steps: [
      "Enter Last Name, First Initial, Station, and My Fleets once to unlock all offline workspace tabs on this device.",
      "Customize Color Theme (Dark, Light, or Night Red), Left Rail mode, and Work Screen Tips under Display & Experience.",
      "Use Save Backup (.ZIP) in Backup & Storage anytime to protect your local workspace, documents, and personal tasks."
    ]
  },
  home: {
    title: "HOME GUIDE",
    summary:
      "The full interactive App Guide with a step-by-step table of contents and interactive screen diagrams is coming soon.",
    steps: [
      "Expand Shift Board to view the station Live Board rollup or snap offline whiteboard photos.",
      "Type a 3–4 digit nose number or full tail registration in Add Aircraft to open up to 6 active aircraft tabs in the Left Rail.",
      "Use Notepad for shift checklist items, voice dictation notes, and local device photos."
    ]
  },
  overview: {
    title: "AIRCRAFT OVERVIEW GUIDE",
    summary:
      "The full interactive App Guide with a step-by-step table of contents and interactive screen diagrams is coming soon.",
    steps: [
      "Tap Fleet Type, ETOPS, or Line / HGR to update turn context, or press and hold Status to post Help or OTS alerts.",
      "Track safety items in Cowls / Doors and LOTO, load reusable checklists from Tasks, or open fleet-matched Quick Ref manuals.",
      "Use Close Out & Archive Locally once all open safety items are verified, or press and hold Remove From Rail to detach locally."
    ]
  },
  lobbies: {
    title: "CREW COMMS GUIDE",
    summary:
      "The full interactive App Guide with a step-by-step table of contents and interactive screen diagrams is coming soon.",
    steps: [
      "Scan a station Crew Access QR code or enter a backup code once online to unlock live station lobbies and aircraft sync.",
      "Star frequent station rooms to pin them under Favorite Lobbies for unread chat and active voice indicators.",
      "Open any station or aircraft room for push-to-talk voice, hands-free Hot Mic, Pocket Lock, and 10-hour Shift Chat."
    ]
  },
  weather: {
    title: "WEATHER GUIDE",
    summary:
      "The full interactive App Guide with a step-by-step table of contents and interactive screen diagrams is coming soon.",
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
      const notice = document.createElement("div");
      notice.className = "guide-preview-notice sentence-case";
      setNonDanglingText(notice, def.summary);
      bodyEl.appendChild(notice);

      appendGuideSteps(bodyEl, def.steps);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.id = "btn-app-guide-preview-close";
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);
      bodyEl.appendChild(actions);
    }
  });
}
