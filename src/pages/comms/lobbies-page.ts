import { getOpenAircraftTabs } from "@entities/aircraft/store";
import {
  getCrewGraceState,
  getHomeStation3,
  getHomeStationIcao,
  getProfile,
  getStarredLobbiesForStation,
  isCrewUnlocked,
  isLobbyStarred,
  toggleFavoriteLobby
} from "@entities/profile/store";
import { makeAircraftRoomId } from "@features/crew-comms/ac-sync";
import {
  createOrOpenStationLobby,
  getActiveCommsRoom,
  getRoomSummaryStatus,
  getStationActiveLobbies,
  isRoomUnread,
  makeLobbyRoomId,
  normalizeLobbyName,
  onCommsUiUpdate,
  openAircraftCommsRoom,
  pollStationRoomStatuses,
  redeemCrewInviteCode
} from "@features/crew-comms/comms-client";
import { getVoiceSnapshot } from "@features/crew-comms/sfu-voice";
import {
  openIpadNoiseFilterModal,
  openMechanicAppGuidePreview
} from "@features/device-guides/device-guides";
import {
  buildCrewGraceBanner,
  openCrewAccessSwitchModal
} from "@pages/comms/crew-access-modal";
import { LIMITS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { detectDevicePlatform } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  createStatusSilhouette,
  createUiIcon,
  setButtonIcon,
  wrapInputWithClearButton
} from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

function buildUnreadBadgeNode(): HTMLSpanElement {
  const urPill = document.createElement("span");
  urPill.className = "unread-pill";
  const lbl = document.createElement("span");
  lbl.textContent = "NEW MSG";
  urPill.append(createStatusSilhouette("comms"), lbl);
  return urPill;
}

function buildLobbyCardNode(params: {
  readonly stationIcao: string;
  readonly station3: string;
  readonly lobbyName: string;
  readonly onRefresh: () => void;
}): HTMLElement {
  const roomId = makeLobbyRoomId(params.stationIcao, params.lobbyName);
  const status = getRoomSummaryStatus(roomId);
  const unread = isRoomUnread(roomId);
  const starred = isLobbyStarred(roomId);

  const activeRoom = getActiveCommsRoom();
  const voiceSnap = getVoiceSnapshot();
  const localHotMicHere =
    activeRoom.roomId === roomId && voiceSnap.joined && voiceSnap.hotMic;
  const hotMicActive = localHotMicHere || (status.hotMicCount ?? 0) > 0;

  const wrap = document.createElement("div");
  wrap.className = "lobby-card-wrap";

  const cardBtn = document.createElement("button");
  cardBtn.type = "button";
  cardBtn.className = "lobby-card";
  if (unread) cardBtn.classList.add("has-unread");
  if (hotMicActive) cardBtn.classList.add("hotmic-flash");

  const topLine = document.createElement("div");
  topLine.className = "lobby-card-top";
  const nameSpan = document.createElement("span");
  nameSpan.textContent = params.lobbyName;
  topLine.appendChild(nameSpan);

  const metaLine = document.createElement("div");
  metaLine.className = "lobby-card-meta";

  const staSpan = document.createElement("span");
  staSpan.textContent = `${status.voiceCount} IN VOICE • ${status.crewCount} ONLINE`;
  metaLine.appendChild(staSpan);

  if (hotMicActive) {
    const hmPill = document.createElement("span");
    hmPill.className = "hotmic-pill";
    hmPill.textContent = "HOT MIC";
    metaLine.appendChild(hmPill);
  }
  if (unread) {
    metaLine.appendChild(buildUnreadBadgeNode());
  }

  cardBtn.append(topLine, metaLine);
  cardBtn.addEventListener("click", () => {
    void createOrOpenStationLobby(params.lobbyName);
  });

  const starBtn = document.createElement("button");
  starBtn.type = "button";
  starBtn.className = starred ? "lobby-star-btn starred" : "lobby-star-btn";
  setButtonIcon(
    starBtn,
    "star",
    starred ? `UNSTAR ${params.lobbyName}` : `STAR ${params.lobbyName}`,
    { filled: starred }
  );
  starBtn.title = starred ? "REMOVE FROM FAVORITES" : "PIN TO FAVORITES";
  starBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    void (async () => {
      const res = await toggleFavoriteLobby(params.stationIcao, params.lobbyName);
      if (!res.ok) {
        showToast(res.error ?? "FAVORITE LIMIT REACHED", "error");
        return;
      }
      params.onRefresh();
    })();
  });

  wrap.append(cardBtn, starBtn);
  return wrap;
}

export function mountLobbiesPage(container: HTMLElement): void {
  container.innerHTML = "";
  let searchFilter = "";

  const header = document.createElement("div");
  header.className = "page-header lobbies-page-header";

  const titleEl = document.createElement("h1");
  titleEl.textContent = "CREW LOBBIES";

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";

  const noiseFilterBtn = document.createElement("button");
  noiseFilterBtn.type = "button";
  noiseFilterBtn.className = "btn-noise-filter";
  noiseFilterBtn.id = "btn-lobbies-noise-filter";
  setTwoDisplayHeading(
    noiseFilterBtn,
    "NOISE FILTER",
    "(VOICE ISOLATION)",
    " "
  );
  noiseFilterBtn.addEventListener("click", openIpadNoiseFilterModal);

  const shareCrewQrBtn = document.createElement("button");
  shareCrewQrBtn.type = "button";
  shareCrewQrBtn.className = "btn-secondary btn-xs btn-with-icon";
  shareCrewQrBtn.id = "btn-lobbies-share-crew-qr";
  shareCrewQrBtn.setAttribute("aria-label", "SHARE CREW QR");
  const shareCrewQrLbl = document.createElement("span");
  shareCrewQrLbl.textContent = "SHARE QR";
  shareCrewQrBtn.append(createUiIcon("share"), shareCrewQrLbl);
  shareCrewQrBtn.addEventListener("click", () => {
    const prof = getProfile();
    if (!prof.crewToken) return;
    if (getCrewGraceState(prof).inGrace) {
      showToast("SCAN NEW QR TO SHARE", "error");
      return;
    }
    const shareInvite = (prof.crewSharePayload ?? "").trim();
    if (!shareInvite) {
      showToast("RE-SCAN CREW QR ONCE TO ENABLE SHARING", "info");
      return;
    }
    void loadLazyChunk("QR_MODALS_INVITE", () =>
      import("@features/qr-sync/qr-modals")
    )
      .then(({ openCrewInviteQrModal }) => {
        openCrewInviteQrModal(shareInvite, prof.station, {
          groupId: prof.crewGroupId
        });
      })
      .catch(() => {
        showToast("QR MODULE UNAVAILABLE", "error");
      });
  });

  const switchQrBtn = document.createElement("button");
  switchQrBtn.type = "button";
  switchQrBtn.className = "btn-secondary btn-xs btn-with-icon";
  switchQrBtn.id = "btn-lobbies-switch-qr";
  switchQrBtn.setAttribute("aria-label", "SCAN / SWITCH CREW QR");
  const switchQrLbl = document.createElement("span");
  switchQrLbl.textContent = "SCAN QR";
  switchQrBtn.append(createUiIcon("qrFinder"), switchQrLbl);

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn-icon-refresh";
  refreshBtn.id = "btn-lobbies-refresh";
  setButtonIcon(refreshBtn, "refresh", "REFRESH LOBBY STATUS");
  refreshBtn.addEventListener("click", () => {
    refreshBtn.classList.add("spinning");
    void pollStationRoomStatuses(true).finally(() => {
      setTimeout(() => refreshBtn.classList.remove("spinning"), 400);
    });
  });

  const lobbiesGuideBtn = document.createElement("button");
  lobbiesGuideBtn.type = "button";
  lobbiesGuideBtn.className = "btn-help-q lobbies-guide-btn";
  lobbiesGuideBtn.id = "btn-lobbies-guide";
  setButtonIcon(lobbiesGuideBtn, "helpQuestion", "CREW COMMS GUIDE");
  lobbiesGuideBtn.addEventListener("click", () => {
    openMechanicAppGuidePreview("lobbies");
  });

  headerActions.append(shareCrewQrBtn, switchQrBtn, refreshBtn);
  header.append(titleEl, headerActions, lobbiesGuideBtn);

  const bodyHost = document.createElement("div");
  bodyHost.style.display = "flex";
  bodyHost.style.flexDirection = "column";
  bodyHost.style.gap = "12px";

  container.append(header, bodyHost);

  const renderDirectory = (): void => {
    const sta3 = getHomeStation3() || "---";
    const stationIcao = getHomeStationIcao();
    const unlocked = isCrewUnlocked();
    const grace = getCrewGraceState();
    const offline = typeof navigator !== "undefined" && !navigator.onLine;

    const platform = detectDevicePlatform();
    if (platform.isIos) {
      if (!noiseFilterBtn.isConnected) {
        headerActions.prepend(noiseFilterBtn);
      }
    } else if (noiseFilterBtn.isConnected) {
      noiseFilterBtn.remove();
    }

    setNonDanglingText(titleEl, `CREW LOBBIES — ${sta3}`);
    shareCrewQrBtn.classList.toggle("hidden", !unlocked);
    switchQrBtn.classList.toggle("hidden", !unlocked);
    refreshBtn.classList.toggle("hidden", !unlocked);

    shareCrewQrLbl.textContent = grace.inGrace
      ? "SCAN NEW QR"
      : "SHARE QR";
    shareCrewQrBtn.classList.toggle("is-locked", grace.inGrace);
    shareCrewQrBtn.setAttribute("aria-disabled", grace.inGrace ? "true" : "false");

    bodyHost.innerHTML = "";

    if (!unlocked) {
      const gateCard = document.createElement("div");
      gateCard.className = "card";

      const banner = document.createElement("div");
      banner.className = "crew-unlock-banner";

      const copy = document.createElement("div");
      copy.style.flex = "1 1 240px";
      const head = document.createElement("div");
      head.style.fontWeight = "900";
      head.style.fontSize = "0.88rem";
      setTwoDisplayHeading(
        head,
        "CREW ACCESS REQUIRED",
        "FOR LIVE VOICE & CHAT",
        " "
      );
      const sub = document.createElement("div");
      sub.className = "muted";
      sub.style.fontSize = "0.76rem";
      sub.style.fontWeight = "800";
      sub.style.marginTop = "4px";
      sub.textContent =
        "SCAN A COWORKER'S CREW QR (OR READY-ROOM WALL QR) TO UNLOCK STATION LOBBIES AND SHARED AIRCRAFT NOTEPADS. ALL OFFLINE TOOLS WORK WITHOUT UNLOCKING.";
      copy.append(head, sub);

      const offlineStatusNote = document.createElement("div");
      offlineStatusNote.className = offline ? "empty-note" : "empty-note hidden";
      offlineStatusNote.id = "lobbies-offline-unlock-note";
      offlineStatusNote.textContent =
        "CONNECT TO INTERNET TO UNLOCK CREW COMMS";

      const scanBtn = document.createElement("button");
      scanBtn.type = "button";
      scanBtn.className = "btn-primary btn-with-icon";
      scanBtn.id = "btn-lobbies-scan-crew-qr";
      scanBtn.setAttribute("aria-label", "SCAN CREW QR");
      const scanLbl = document.createElement("span");
      scanLbl.textContent = "SCAN QR";
      scanBtn.append(createUiIcon("qrFinder"), scanLbl);
      scanBtn.addEventListener("click", () => {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          offlineStatusNote.classList.remove("hidden");
          showToast("CONNECT TO INTERNET TO UNLOCK CREW COMMS", "error");
          return;
        }
        void loadLazyChunk("QR_MODALS_SCAN", () =>
          import("@features/qr-sync/qr-modals")
        )
          .then(({ openQrScannerModal }) => {
            openQrScannerModal({
              title: "SCAN CREW ACCESS QR",
              expectedKind: "crew_unlock",
              onDecoded: () => {
                void pollStationRoomStatuses(true);
                renderDirectory();
              }
            });
          })
          .catch(() => {
            showToast("QR SCANNER UNAVAILABLE", "error");
          });
      });

      banner.append(copy, scanBtn);

      const codeRow = document.createElement("div");
      codeRow.className = "lobby-search-row";
      const codeInput = document.createElement("input");
      codeInput.type = "password";
      codeInput.id = "inp-lobbies-backup-code";
      codeInput.placeholder = "ENTER BACKUP CODE...";
      codeInput.autocomplete = "off";

      const unlockBtn = document.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "btn-secondary";
      unlockBtn.id = "btn-lobbies-unlock-code";
      unlockBtn.textContent = "UNLOCK";
      let unlockingCode = false;
      const submitBackupCode = (): void => {
        if (unlockingCode) return;
        unlockingCode = true;
        unlockBtn.disabled = true;
        void (async () => {
          try {
            const res = await redeemCrewInviteCode(codeInput.value);
            if (!res.ok) {
              if (res.error === "CONNECT TO INTERNET TO UNLOCK CREW COMMS") {
                offlineStatusNote.classList.remove("hidden");
              }
              if (!res.cancelled) {
                showToast(res.error ?? "INVALID CREW INVITE CODE", "error");
              }
              return;
            }
            codeInput.value = "";
            showToast("CREW COMMS UNLOCKED", "success");
            renderDirectory();
          } finally {
            unlockingCode = false;
            unlockBtn.disabled = false;
          }
        })();
      };
      codeInput.setAttribute("enterkeyhint", "go");
      codeInput.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          submitBackupCode();
        }
      });
      unlockBtn.addEventListener("click", submitBackupCode);

      codeRow.append(codeInput, unlockBtn);
      gateCard.append(banner, codeRow, offlineStatusNote);
      bodyHost.appendChild(gateCard);
      return;
    }

    const graceBanner = buildCrewGraceBanner({
      includeScanButton: true,
      onUpdated: renderDirectory
    });
    if (graceBanner) {
      bodyHost.appendChild(graceBanner);
    }

    if (offline) {
      const offNote = document.createElement("div");
      offNote.className = "empty-note";
      setTwoDisplayHeading(
        offNote,
        "DEVICE OFFLINE",
        "CREW VOICE & CHAT RECONNECT AUTOMATICALLY WHEN SIGNAL RETURNS",
        " — "
      );
      bodyHost.appendChild(offNote);
    }

    // 1. Borderless Single-Row Search / Create Strip (CL-2 / G-5)
    const searchRow = document.createElement("div");
    searchRow.className = "lobby-search-row lobby-find-strip";
    searchRow.dataset.singleRow = "true";

    const findInput = document.createElement("input");
    findInput.type = "text";
    findInput.id = "inp-lobbies-find";
    findInput.maxLength = LIMITS.LOBBY_NAME_MAX_LEN;
    findInput.placeholder = "SEARCH / CREATE LOBBY...";
    findInput.value = searchFilter;
    const findClear = wrapInputWithClearButton(findInput, "CLEAR LOBBY SEARCH");

    const createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.className = "btn-primary hidden";

    searchRow.append(findClear.wrapEl, createBtn);
    bodyHost.appendChild(searchRow);

    const resultsHost = document.createElement("div");
    resultsHost.style.display = "flex";
    resultsHost.style.flexDirection = "column";
    resultsHost.style.gap = "12px";
    bodyHost.appendChild(resultsHost);

    const populateSections = (): void => {
      resultsHost.innerHTML = "";
      const normQuery = normalizeLobbyName(searchFilter);

      const favorites = getStarredLobbiesForStation(stationIcao);
      const favNames = new Set(favorites.map((f) => f.lobbyName));

      const activeFromServer = getStationActiveLobbies()
        .map((r) => {
          const parsedName =
            r.lobbyName || r.roomId.split(":").slice(2).join(":");
          return normalizeLobbyName(parsedName);
        })
        .filter((name) => Boolean(name) && !favNames.has(name));

      const uniqueActiveNames = Array.from(new Set(activeFromServer)).sort(
        (a, b) => a.localeCompare(b)
      );

      const exactExists =
        favNames.has(normQuery) || uniqueActiveNames.includes(normQuery);

      if (normQuery.length >= LIMITS.LOBBY_NAME_MIN_LEN && !exactExists) {
        createBtn.textContent = `+ CREATE "${normQuery}"`;
        createBtn.classList.remove("hidden");
      } else {
        createBtn.classList.add("hidden");
      }

      // FAVORITE LOBBIES
      const filteredFavs = favorites.filter(
        (f) => !normQuery || f.lobbyName.includes(normQuery)
      );
      const favCard = document.createElement("div");
      favCard.className = "card";
      const favTitle = document.createElement("h2");
      favTitle.className = "lobby-fav-heading";
      const favTxt = document.createElement("span");
      setNonDanglingText(
        favTxt,
        `FAVORITE LOBBIES (${favorites.length}/${LIMITS.MAX_FAVORITE_LOBBIES})`
      );
      favTitle.append(createUiIcon("star"), favTxt);
      favCard.appendChild(favTitle);

      if (filteredFavs.length === 0) {
        const emptyFav = document.createElement("div");
        emptyFav.className = "empty-note";
        if (normQuery) {
          emptyFav.textContent = "NO STARRED LOBBIES MATCH SEARCH";
        } else {
          setNonDanglingText(
            emptyFav,
            "TAP THE STAR ON ANY LOBBY BELOW TO PIN IT HERE FOR UNREAD & VOICE ALERTS"
          );
        }
        favCard.appendChild(emptyFav);
      } else {
        const grid = document.createElement("div");
        grid.className = "lobby-grid";
        for (const fav of filteredFavs) {
          grid.appendChild(
            buildLobbyCardNode({
              stationIcao,
              station3: sta3,
              lobbyName: fav.lobbyName,
              onRefresh: populateSections
            })
          );
        }
        favCard.appendChild(grid);
      }
      resultsHost.appendChild(favCard);

      // ACTIVE AT [STATION]
      const filteredActive = uniqueActiveNames.filter(
        (name) => !normQuery || name.includes(normQuery)
      );
      const actCard = document.createElement("div");
      actCard.className = "card";
      const actTitle = document.createElement("h2");
      actTitle.textContent = `ACTIVE AT ${sta3}`;
      actCard.appendChild(actTitle);

      if (filteredActive.length === 0) {
        const emptyAct = document.createElement("div");
        emptyAct.className = "empty-note";
        setTwoDisplayHeading(
          emptyAct,
          "NO OTHER ACTIVE CUSTOM LOBBIES",
          "TYPE A NAME ABOVE TO CREATE ONE",
          " — "
        );
        actCard.appendChild(emptyAct);
      } else {
        const grid = document.createElement("div");
        grid.className = "lobby-grid";
        for (const lobbyName of filteredActive) {
          grid.appendChild(
            buildLobbyCardNode({
              stationIcao,
              station3: sta3,
              lobbyName,
              onRefresh: populateSections
            })
          );
        }
        actCard.appendChild(grid);
      }
      resultsHost.appendChild(actCard);

      // OPEN AIRCRAFT COMMS
      const openTabs = getOpenAircraftTabs();
      const acCard = document.createElement("div");
      acCard.className = "card";
      const acTitle = document.createElement("h2");
      acTitle.textContent = "OPEN AIRCRAFT COMMS";
      acCard.appendChild(acTitle);

      if (openTabs.length === 0) {
        const emptyAc = document.createElement("div");
        emptyAc.className = "empty-note";
        emptyAc.textContent =
          "ADD AN AIRCRAFT TAB ON HOME TO OPEN TAIL-SCOPED CREW COMMS";
        acCard.appendChild(emptyAc);
      } else {
        const grid = document.createElement("div");
        grid.className = "lobby-grid";
        for (const ac of openTabs) {
          const acRoomId = makeAircraftRoomId(stationIcao, ac.tail);
          const st = getRoomSummaryStatus(acRoomId);
          const unread = isRoomUnread(acRoomId);

          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = unread ? "lobby-card lobby-card-ac has-unread" : "lobby-card lobby-card-ac";

          const top = document.createElement("div");
          top.className = "lobby-card-top";
          const tSpan = document.createElement("span");
          tSpan.className = "slashed-nums";
          tSpan.textContent = ac.tail;
          top.appendChild(tSpan);
          if (ac.fleet) {
            const flSpan = document.createElement("span");
            flSpan.className = "toolbox-placement-tag";
            flSpan.textContent = ac.fleet;
            top.appendChild(flSpan);
          }

          const meta = document.createElement("div");
          meta.className = "lobby-card-meta";
          const mSpan = document.createElement("span");
          mSpan.textContent = `${st.voiceCount} IN VOICE • ${Math.max(1, st.crewCount)} ONLINE`;
          meta.appendChild(mSpan);
          if (unread) {
            meta.appendChild(buildUnreadBadgeNode());
          }

          btn.append(top, meta);
          btn.addEventListener("click", () => {
            openAircraftCommsRoom(ac);
          });
          grid.appendChild(btn);
        }
        acCard.appendChild(grid);
      }
      resultsHost.appendChild(acCard);
    };

    findInput.addEventListener("input", () => {
      searchFilter = findInput.value;
      populateSections();
    });

    findInput.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        const norm = normalizeLobbyName(findInput.value);
        if (norm.length >= LIMITS.LOBBY_NAME_MIN_LEN) {
          searchFilter = "";
          void createOrOpenStationLobby(norm);
        }
      }
    });

    createBtn.addEventListener("click", () => {
      const norm = normalizeLobbyName(findInput.value);
      if (norm.length >= LIMITS.LOBBY_NAME_MIN_LEN) {
        searchFilter = "";
        void createOrOpenStationLobby(norm);
      }
    });

    populateSections();
  };

  switchQrBtn.addEventListener("click", () => {
    openCrewAccessSwitchModal(renderDirectory);
  });

  onCommsUiUpdate(renderDirectory);
  onAppEvent("profile_changed", renderDirectory);
  onAppEvent("aircraft_changed", renderDirectory);
  onAppEvent("open_crew_access_handoff", () => {
    openCrewAccessSwitchModal(renderDirectory);
  });
  onAppEvent("navigate", ({ page }) => {
    if (page === "lobbies") {
      void pollStationRoomStatuses(true);
      renderDirectory();
    }
  });

  renderDirectory();
}
