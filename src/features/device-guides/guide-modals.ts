import { APP_NAME, APP_VERSION, WHATS_NEW_RELEASES } from "@shared/config/constants";
import { detectDevicePlatform } from "@shared/lib/format";
import { openCustomModal } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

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
          "OPEN DOWNLOCKHUD.APP IN SAFARI AND TAP THE SHARE BUTTON (SQUARE WITH UP ARROW) IN THE TOP BAR.",
          "SCROLL DOWN AND TAP 'ADD TO HOME SCREEN' (ENSURE 'OPEN AS WEB APP' IS ENABLED).",
          "TAP 'ADD' — LAUNCH DOWNLOCK HUD FROM YOUR HOME SCREEN ICON FOR FULL-SCREEN OFFLINE PROTECTION.",
          "AFTER LAUNCHING FROM YOUR HOME SCREEN ICON, TAP 'RESTORE FROM BACKUP' ON PROFILE TO BRING OVER ANY SAFARI SETUP."
        ]);
      } else if (options.canTriggerNativeInstall) {
        appendGuideSteps(bodyEl, [
          "INSTALLING ADDS DOWNLOCK HUD TO YOUR HOME SCREEN / TASKBAR IN FULL-SCREEN STANDALONE MODE.",
          "ALL OFFLINE CACHES, LOCAL PHOTOS, AND PDF DOCUMENTS STAY STORED ON THIS DEVICE.",
          "TAP 'INSTALL' BELOW TO LAUNCH YOUR DEVICE'S NATIVE INSTALL PROMPT."
        ]);
      } else if (options.isSamsung) {
        appendGuideSteps(bodyEl, [
          "TAP THE MENU ICON (≡) IN SAMSUNG INTERNET (OR TAP THE '+' INSTALL ICON IN THE ADDRESS BAR).",
          "SELECT 'ADD PAGE TO' -> 'HOME SCREEN'.",
          "CONFIRM 'INSTALL' TO LAUNCH DOWNLOCK HUD IN FULL-SCREEN STANDALONE MODE."
        ]);
      } else {
        appendGuideSteps(bodyEl, [
          "TAP YOUR BROWSER MENU (⋮ OR ⋯) IN THE CORNER OF THE SCREEN.",
          "SELECT 'INSTALL APP' OR 'ADD TO HOME SCREEN'.",
          "CONFIRM TO LAUNCH DOWNLOCK HUD IN FULL-SCREEN STANDALONE MODE."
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
          "CHOOSE 'SPLIT VIEW' OR 'SLIDE OVER' TO DOCK DOWNLOCK HUD TO ONE SIDE.",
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
          "ON WINDOWS: PRESS WIN + LEFT ARROW (OR RIGHT ARROW) TO SNAP DOWNLOCK HUD TO HALF YOUR DISPLAY.",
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
        `${APP_NAME.toUpperCase()}™ RUNS ON A SINGLE ORIGIN (DOWNLOCKHUD.APP) WITH ZERO THIRD-PARTY CDNS, ZERO ANALYTICS TRACKERS, AND ZERO AIRLINE / GOOGLE LOGINS.`,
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
      closeBtn.className = "btn-primary";
      closeBtn.textContent = "GOT IT";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);

      bodyEl.append(tabsBar, content, actions);
      renderTabContent();
    }
  });
}
