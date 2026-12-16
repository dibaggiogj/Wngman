import { getOpenAircraftTabs } from "@entities/aircraft/store";
import {
  getCrewGraceState,
  getHomeStation3,
  getHomeStationIcao,
  getProfile,
  getStarredLobbiesForStation,
  isCrewUnlocked
} from "@entities/profile/store";
import { makeAircraftRoomId } from "@features/crew-comms/ac-sync";
import {
  createOrOpenStationLobby,
  getRoomSummaryStatus,
  getStationActiveLobbies,
  isRoomUnread,
  normalizeLobbyName,
  onCommsUiUpdate,
  openAircraftCommsRoom,
  pollStationRoomStatuses
} from "@features/crew-comms/comms-client";
import {
  openIpadNoiseFilterModal,
  openMechanicAppGuidePreview
} from "@features/device-guides/device-guides";
import {
  buildCrewGraceBanner,
  openCrewAccessSwitchModal
} from "@pages/comms/crew-access-modal";
import {
  buildLobbiesUnlockGateCard,
  buildLobbyCardNode,
  buildUnreadBadgeNode
} from "@pages/comms/lobbies-unlock-gate";
import { LIMITS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { detectDevicePlatform } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import {
  createUiIcon,
  setButtonIcon,
  wrapInputWithClearButton
} from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function mountLobbiesPage(container: HTMLElement): void {
  container.innerHTML = "";
  let searchFilter = "";

  const header = createDomEl("div", "page-header lobbies-page-header");
  const titleEl = createDomEl("h1", undefined, "CREW LOBBIES");
  const headerActions = createDomEl("div", "page-header-actions");

  const noiseFilterBtn = createDomBtn(
    "btn-noise-filter",
    undefined,
    openIpadNoiseFilterModal
  );
  noiseFilterBtn.id = "btn-lobbies-noise-filter";
  setTwoDisplayHeading(
    noiseFilterBtn,
    "NOISE FILTER",
    "(VOICE ISOLATION)",
    " "
  );

  const shareCrewQrBtn = createDomBtn(
    "btn-secondary btn-xs btn-with-icon",
    undefined,
    () => {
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
    }
  );
  shareCrewQrBtn.id = "btn-lobbies-share-crew-qr";
  shareCrewQrBtn.setAttribute("aria-label", "SHARE CREW QR");
  const shareCrewQrLbl = createDomEl("span", undefined, "SHARE QR");
  shareCrewQrBtn.append(createUiIcon("share"), shareCrewQrLbl);

  const switchQrBtn = createDomBtn("btn-secondary btn-xs btn-with-icon");
  switchQrBtn.id = "btn-lobbies-switch-qr";
  switchQrBtn.setAttribute("aria-label", "SCAN / SWITCH CREW QR");
  switchQrBtn.append(
    createUiIcon("qrFinder"),
    createDomEl("span", undefined, "SCAN QR")
  );

  const refreshBtn = createDomBtn("btn-icon-refresh", undefined, () => {
    refreshBtn.classList.add("spinning");
    void pollStationRoomStatuses(true).finally(() => {
      setTimeout(() => refreshBtn.classList.remove("spinning"), 400);
    });
  });
  refreshBtn.id = "btn-lobbies-refresh";
  setButtonIcon(refreshBtn, "refresh", "REFRESH LOBBY STATUS");

  const lobbiesGuideBtn = createDomBtn(
    "btn-help-q lobbies-guide-btn",
    undefined,
    () => openMechanicAppGuidePreview("lobbies")
  );
  lobbiesGuideBtn.id = "btn-lobbies-guide";
  setButtonIcon(lobbiesGuideBtn, "helpQuestion", "CREW COMMS GUIDE");

  headerActions.append(shareCrewQrBtn, switchQrBtn, refreshBtn);
  header.append(titleEl, headerActions, lobbiesGuideBtn);

  const bodyHost = createDomEl("div");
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
      if (!noiseFilterBtn.isConnected) headerActions.prepend(noiseFilterBtn);
    } else if (noiseFilterBtn.isConnected) {
      noiseFilterBtn.remove();
    }

    setNonDanglingText(titleEl, `CREW LOBBIES — ${sta3}`);
    shareCrewQrBtn.classList.toggle("hidden", !unlocked);
    switchQrBtn.classList.toggle("hidden", !unlocked);
    refreshBtn.classList.toggle("hidden", !unlocked);

    shareCrewQrLbl.textContent = grace.inGrace ? "SCAN NEW QR" : "SHARE QR";
    shareCrewQrBtn.classList.toggle("is-locked", grace.inGrace);
    shareCrewQrBtn.setAttribute(
      "aria-disabled",
      grace.inGrace ? "true" : "false"
    );

    bodyHost.innerHTML = "";

    if (!unlocked) {
      bodyHost.appendChild(
        buildLobbiesUnlockGateCard({
          offline,
          onUnlocked: renderDirectory
        })
      );
      return;
    }

    const graceBanner = buildCrewGraceBanner({
      includeScanButton: true,
      onUpdated: renderDirectory
    });
    if (graceBanner) bodyHost.appendChild(graceBanner);

    if (offline) {
      const offNote = createDomEl("div", "empty-note");
      setTwoDisplayHeading(
        offNote,
        "DEVICE OFFLINE",
        "CREW VOICE & CHAT RECONNECT AUTOMATICALLY WHEN SIGNAL RETURNS",
        " — "
      );
      bodyHost.appendChild(offNote);
    }

    // 1. Borderless Single-Row Search / Create Strip (CL-2 / G-5)
    const searchRow = createDomEl("div", "lobby-search-row lobby-find-strip");
    searchRow.dataset.singleRow = "true";

    const findInput = createDomEl("input");
    findInput.type = "text";
    findInput.id = "inp-lobbies-find";
    findInput.maxLength = LIMITS.LOBBY_NAME_MAX_LEN;
    findInput.placeholder = "SEARCH / CREATE LOBBY...";
    findInput.value = searchFilter;
    const findClear = wrapInputWithClearButton(findInput, "CLEAR LOBBY SEARCH");

    const createBtn = createDomBtn("btn-primary hidden");
    searchRow.append(findClear.wrapEl, createBtn);
    bodyHost.appendChild(searchRow);

    const resultsHost = createDomEl("div");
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
        .map((r) =>
          normalizeLobbyName(
            r.lobbyName || r.roomId.split(":").slice(2).join(":")
          )
        )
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
      const favCard = createDomEl("div", "card");
      const favTitle = createDomEl("h2", "lobby-fav-heading");
      const favTxt = createDomEl("span");
      setNonDanglingText(
        favTxt,
        `FAVORITE LOBBIES (${favorites.length}/${LIMITS.MAX_FAVORITE_LOBBIES})`
      );
      favTitle.append(createUiIcon("star"), favTxt);
      favCard.appendChild(favTitle);

      if (filteredFavs.length === 0) {
        const emptyFav = createDomEl("div", "empty-note");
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
        const grid = createDomEl("div", "lobby-grid");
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
      const actCard = createDomEl("div", "card");
      actCard.appendChild(createDomEl("h2", undefined, `ACTIVE AT ${sta3}`));

      if (filteredActive.length === 0) {
        const emptyAct = createDomEl("div", "empty-note");
        setTwoDisplayHeading(
          emptyAct,
          "NO OTHER ACTIVE CUSTOM LOBBIES",
          "TYPE A NAME ABOVE TO CREATE ONE",
          " — "
        );
        actCard.appendChild(emptyAct);
      } else {
        const grid = createDomEl("div", "lobby-grid");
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
      const acCard = createDomEl("div", "card");
      acCard.appendChild(createDomEl("h2", undefined, "OPEN AIRCRAFT COMMS"));

      if (openTabs.length === 0) {
        acCard.appendChild(
          createDomEl(
            "div",
            "empty-note",
            "ADD AN AIRCRAFT TAB ON HOME TO OPEN TAIL-SCOPED CREW COMMS"
          )
        );
      } else {
        const grid = createDomEl("div", "lobby-grid");
        for (const ac of openTabs) {
          const acRoomId = makeAircraftRoomId(stationIcao, ac.tail);
          const st = getRoomSummaryStatus(acRoomId);
          const unread = isRoomUnread(acRoomId);

          const btn = createDomBtn(
            unread
              ? "lobby-card lobby-card-ac has-unread"
              : "lobby-card lobby-card-ac",
            undefined,
            () => {
              openAircraftCommsRoom(ac);
            }
          );

          const top = createDomEl("div", "lobby-card-top");
          top.appendChild(createDomEl("span", "slashed-nums", ac.tail));
          if (ac.fleet) {
            top.appendChild(
              createDomEl("span", "toolbox-placement-tag", ac.fleet)
            );
          }

          const meta = createDomEl("div", "lobby-card-meta");
          meta.appendChild(
            createDomEl(
              "span",
              undefined,
              `${st.voiceCount} IN VOICE • ${Math.max(1, st.crewCount)} ONLINE`
            )
          );
          if (unread) meta.appendChild(buildUnreadBadgeNode());

          btn.append(top, meta);
          grid.appendChild(btn);
        }
        acCard.appendChild(grid);
      }
      resultsHost.appendChild(acCard);
    };

    const submitCreateLobby = (): void => {
      const norm = normalizeLobbyName(findInput.value);
      if (norm.length >= LIMITS.LOBBY_NAME_MIN_LEN) {
        searchFilter = "";
        void createOrOpenStationLobby(norm);
      }
    };

    findInput.addEventListener("input", () => {
      searchFilter = findInput.value;
      populateSections();
    });

    findInput.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitCreateLobby();
      }
    });

    createBtn.addEventListener("click", submitCreateLobby);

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
