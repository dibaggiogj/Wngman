import { toggleFavoriteLobby } from "@entities/profile/store";
import { isLobbyStarred } from "@entities/profile/store";
import {
  createOrOpenStationLobby,
  getActiveCommsRoom,
  getRoomSummaryStatus,
  isRoomUnread,
  makeLobbyRoomId,
  pollStationRoomStatuses,
  redeemCrewInviteCode
} from "@features/crew-comms/comms-client";
import { getVoiceSnapshot } from "@features/crew-comms/sfu-voice";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import {
  createStatusSilhouette,
  createUiIcon,
  setButtonIcon
} from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export function buildUnreadBadgeNode(): HTMLSpanElement {
  const urPill = createDomEl("span", "unread-pill");
  urPill.append(
    createStatusSilhouette("comms"),
    createDomEl("span", undefined, "NEW MSG")
  );
  return urPill;
}

export function buildLobbyCardNode(params: {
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

  const wrap = createDomEl("div", "lobby-card-wrap");
  const cardBtn = createDomBtn("lobby-card", undefined, () => {
    void createOrOpenStationLobby(params.lobbyName);
  });
  if (unread) cardBtn.classList.add("has-unread");
  if (hotMicActive) cardBtn.classList.add("hotmic-flash");

  const topLine = createDomEl("div", "lobby-card-top");
  topLine.appendChild(createDomEl("span", undefined, params.lobbyName));

  const metaLine = createDomEl("div", "lobby-card-meta");
  metaLine.appendChild(
    createDomEl(
      "span",
      undefined,
      `${status.voiceCount} IN VOICE • ${status.crewCount} ONLINE`
    )
  );

  if (hotMicActive) {
    metaLine.appendChild(createDomEl("span", "hotmic-pill", "HOT MIC"));
  }
  if (unread) {
    metaLine.appendChild(buildUnreadBadgeNode());
  }

  cardBtn.append(topLine, metaLine);

  const starBtn = createDomBtn(
    starred ? "lobby-star-btn starred" : "lobby-star-btn"
  );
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
      const res = await toggleFavoriteLobby(
        params.stationIcao,
        params.lobbyName
      );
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

export function buildLobbiesUnlockGateCard(params: {
  readonly offline: boolean;
  readonly onUnlocked: () => void;
}): HTMLElement {
  const gateCard = createDomEl("div", "crew-unlock-gate");
  const banner = createDomEl("div", "crew-unlock-banner");

  const copy = createDomEl("div");
  copy.style.flex = "1 1 240px";
  const head = createDomEl("div");
  head.style.fontWeight = "900";
  head.style.fontSize = "0.88rem";
  setTwoDisplayHeading(
    head,
    "CREW ACCESS REQUIRED",
    "FOR LIVE VOICE & CHAT",
    " "
  );
  const sub = createDomEl(
    "div",
    "muted sentence-case",
    "Scan a coworker's Crew QR (or ready-room wall QR) to unlock station lobbies and shared aircraft notepads. All offline tools work without unlocking."
  );
  sub.style.fontSize = "0.76rem";
  sub.style.fontWeight = "800";
  sub.style.marginTop = "4px";
  copy.append(head, sub);

  const offlineStatusNote = createDomEl(
    "div",
    params.offline ? "empty-note" : "empty-note hidden",
    "CONNECT TO INTERNET TO UNLOCK CREW COMMS"
  );
  offlineStatusNote.id = "lobbies-offline-unlock-note";

  const scanBtn = createDomBtn("btn-primary btn-with-icon", undefined, () => {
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
            params.onUnlocked();
          }
        });
      })
      .catch(() => {
        showToast("QR SCANNER UNAVAILABLE", "error");
      });
  });
  scanBtn.id = "btn-lobbies-scan-crew-qr";
  scanBtn.setAttribute("aria-label", "SCAN CREW QR");
  scanBtn.append(
    createUiIcon("qrFinder"),
    createDomEl("span", undefined, "SCAN QR")
  );

  banner.append(copy, scanBtn);

  const codeRow = createDomEl("div", "lobby-search-row");
  const codeInput = createDomEl("input");
  codeInput.type = "password";
  codeInput.id = "inp-lobbies-backup-code";
  codeInput.placeholder = "ENTER BACKUP CODE...";
  setNonLoginAutofillOff(codeInput);
  codeInput.setAttribute("enterkeyhint", "go");

  const unlockBtn = createDomBtn("btn-secondary", "UNLOCK");
  unlockBtn.id = "btn-lobbies-unlock-code";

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
        params.onUnlocked();
      } finally {
        unlockingCode = false;
        unlockBtn.disabled = false;
      }
    })();
  };

  codeInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      submitBackupCode();
    }
  });
  unlockBtn.addEventListener("click", submitBackupCode);

  codeRow.append(codeInput, unlockBtn);
  gateCard.append(banner, codeRow, offlineStatusNote);
  return gateCard;
}
