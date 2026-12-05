import { getProfile, updateProfile } from "@entities/profile/store";
import { APP_NAME, APP_VERSION, WHATS_NEW_RELEASES } from "@shared/config/constants";
import { detectDevicePlatform } from "@shared/lib/format";
import { openCustomModal } from "@shared/ui/toast-modal";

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
          "TAP THE MX WNGMAN APP ICON AT THE TOP OF ITS CARD AND SELECT 'SPLIT SCREEN'.",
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
        `${APP_NAME.toUpperCase()} RUNS 100% ON A SINGLE ORIGIN (WNGMAN.APP) WITH ZERO THIRD-PARTY CDNS, ZERO ANALYTICS TRACKERS, AND ZERO AIRLINE / GOOGLE LOGINS.`,
        "ALL PHOTOS, RUN/TAXI CARD SCANS, LOCAL LIBRARY PDFS/CARDS, AND ETOPS TAIL MEMORY STAY STORED STRICTLY ON THIS DEVICE (OPFS + INDEXEDDB).",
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
  if (hasUnseenWhatsNew()) void updateProfile({ lastSeenWhatsNew: APP_VERSION });
  let activeTab: "highlights" | "changelog" = "highlights";

  openCustomModal({
    title: `WHAT'S NEW — V${APP_VERSION}`,
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const latest = WHATS_NEW_RELEASES[0]!;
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

        if (activeTab === "highlights") {
          const banner = document.createElement("div");
          banner.className = "wn-latest-banner";
          banner.textContent = `V${latest.version} (${latest.date}) — ${latest.summary}`;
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
