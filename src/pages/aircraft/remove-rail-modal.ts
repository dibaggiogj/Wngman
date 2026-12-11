import {
  buildCloseoutBlockedLabel,
  buildCloseoutCowlWarning,
  computeAircraftSafetyCounts,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  closeOutAircraftTab,
  detachAircraftTab,
  getActiveAircraft,
  getOpenAircraftTabs,
  stageAircraftRailRemoveWithUndo
} from "@entities/aircraft/store";
import {
  evaluateRailRemovePolicy,
  type RailRemovePolicyResult
} from "@entities/aircraft/store-helpers";
import {
  getActorStamp,
  getProfile,
  isCrewUnlocked
} from "@entities/profile/store";
import { isAircraftTailSyncedToServer } from "@features/crew-comms/ac-sync";
import { getActiveVoiceRoomId } from "@features/crew-comms/comms-client";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { bindHoldAction } from "@shared/ui/hold-action";
import {
  TOAST_CUE_MS,
  TOAST_NOTICE_MS,
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  setNonDanglingText
} from "@shared/ui/two-display-text";
import { flushPendingGlobalUndo } from "@shared/ui/undo-toast";

export function resolveLiveRailRemovePolicy(
  ac: AircraftTabRecord
): RailRemovePolicyResult {
  const prof = getProfile();
  const online =
    typeof navigator === "undefined" ? true : navigator.onLine !== false;
  return evaluateRailRemovePolicy(ac, {
    crewUnlocked: isCrewUnlocked(),
    online,
    tailSynced: isAircraftTailSyncedToServer(ac.tail),
    activeVoiceRoomId: getActiveVoiceRoomId(),
    deviceId: prof.deviceId,
    callsign: getActorStamp(prof)
  });
}

export function openRemoveFromRailConfirmModal(
  ac: AircraftTabRecord,
  policy: RailRemovePolicyResult
): void {
  let submitting = false;
  const handleRef = openCustomModal({
    id: "modal_remove_from_rail_confirm",
    title: `REMOVE ${ac.tail} FROM RAIL?`,
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const stackEl = document.createElement("div");
      stackEl.className = "remove-rail-modal-stack";

      const leadEl = document.createElement("div");
      leadEl.className = "remove-rail-modal-lead";
      setNonDanglingText(
        leadEl,
        `THIS REMOVES ${ac.tail} FROM YOUR RAIL ONLY. IT DOES NOT CLOSE OUT THE AIRCRAFT.`
      );
      stackEl.appendChild(leadEl);

      const discardItems: string[] = [];
      if (policy.localNoteCount > 0) {
        discardItems.push(
          `${policy.localNoteCount} ${policy.localNoteCount === 1 ? "NOTE" : "NOTES"}`
        );
      }
      if (policy.localPhotoCount > 0) {
        discardItems.push(
          `${policy.localPhotoCount} ${policy.localPhotoCount === 1 ? "PHOTO" : "PHOTOS"}`
        );
      }
      if (policy.activeTimerCount > 0) {
        discardItems.push(
          `${policy.activeTimerCount} ${policy.activeTimerCount === 1 ? "TIMER" : "TIMERS"}`
        );
      }
      if (discardItems.length > 0) {
        const discardEl = document.createElement("div");
        discardEl.className = "remove-rail-modal-line is-caution";
        discardEl.appendChild(
          document.createTextNode("DISCARDS ON THIS DEVICE: ")
        );
        appendAtomicCommaList(discardEl, discardItems);
        stackEl.appendChild(discardEl);
      }

      if (policy.isVoiceActiveOnTail) {
        const voiceEl = document.createElement("div");
        voiceEl.className = "remove-rail-modal-line is-caution";
        setNonDanglingText(voiceEl, `DISCONNECTS ACTIVE VOICE ON ${ac.tail}.`);
        stackEl.appendChild(voiceEl);
      }

      if (policy.hasOpenSafetyItem && policy.selfOpenedSafetyCount > 0) {
        const safetyEl = document.createElement("div");
        safetyEl.className = "remove-rail-modal-line is-caution";
        const count = policy.openSafetyCount;
        setNonDanglingText(
          safetyEl,
          count === 1
            ? "1 OPEN SAFETY ITEM REMAINS LIVE ON LIVE BOARD."
            : `${count} OPEN SAFETY ITEMS REMAIN LIVE ON LIVE BOARD.`
        );
        stackEl.appendChild(safetyEl);
      }

      if (policy.hasUnsyncedOutbox) {
        const outboxEl = document.createElement("div");
        outboxEl.className = "remove-rail-modal-line is-caution";
        setNonDanglingText(
          outboxEl,
          "UNSYNCED LOCAL EDITS ON THIS DEVICE WILL BE DISCARDED."
        );
        stackEl.appendChild(outboxEl);
      }

      const actionsEl = document.createElement("div");
      actionsEl.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.id = "btn-remove-rail-cancel";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", () => {
        if (!submitting) handle.close();
      });

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "btn-danger";
      confirmBtn.id = "btn-remove-rail-confirm";
      setNonDanglingText(confirmBtn, "REMOVE FROM RAIL");
      confirmBtn.addEventListener("click", () => {
        if (submitting) return;
        submitting = true;
        handle.close();
        void (async () => {
          await flushPendingGlobalUndo(ac.id);
          const res = await detachAircraftTab(ac.id);
          if (!res.ok) {
            showToast(res.error ?? "COULD NOT REMOVE AIRCRAFT", "error");
            return;
          }
          emitAppEvent("navigate", { page: "home", pushHistory: false });
        })();
      });

      // Blind-Reach Spatial Polarity: Safe CANCEL Left | Explicit Verb Right
      actionsEl.append(cancelBtn, confirmBtn);
      bodyEl.append(stackEl, actionsEl);
    }
  });
  handleRef.overlayEl.classList.add("is-top-confirm");
}

export interface OverviewBottomUtilityHandle {
  readonly rowEl: HTMLElement;
  readonly removeRailBtn: HTMLButtonElement;
  readonly closeoutBtn: HTMLButtonElement;
  readonly refresh: (ac: AircraftTabRecord) => void;
}

export function createOverviewBottomUtilityBar(
  setButtonLabel: (btn: HTMLButtonElement, label: string) => void
): OverviewBottomUtilityHandle {
  const rowEl = document.createElement("div");
  rowEl.className = "ac-bottom-utility-row";

  const removeRailBtn = document.createElement("button");
  removeRailBtn.type = "button";
  removeRailBtn.className = "btn-remove-rail";
  removeRailBtn.id = "btn-ac-remove-rail";

  const removeHoldFill = document.createElement("span");
  removeHoldFill.className = "ac-remove-rail-hold-fill";

  const removeLabel = document.createElement("span");
  removeLabel.className = "ac-remove-rail-label";
  setNonDanglingText(removeLabel, "REMOVE FROM RAIL");

  removeRailBtn.append(removeHoldFill, removeLabel);

  const closeoutBtn = document.createElement("button");
  closeoutBtn.type = "button";
  closeoutBtn.className = "btn-closeout btn-full";
  closeoutBtn.id = "btn-ac-closeout";
  closeoutBtn.textContent = "CLOSE OUT & ARCHIVE LOCALLY";

  rowEl.append(removeRailBtn, closeoutBtn);

  const showHardBlockToast = (): void => {
    showToast(
      "RESOLVE OPEN ITEMS OR SYNC FIRST",
      "error",
      TOAST_NOTICE_MS
    );
  };

  removeRailBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    if (resolveLiveRailRemovePolicy(ac).tier === "HARD_BLOCK") {
      showHardBlockToast();
    }
  });

  bindHoldAction({
    button: removeRailBtn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl: removeHoldFill,
    canStart: () => {
      const ac = getActiveAircraft();
      if (!ac) return false;
      if (resolveLiveRailRemovePolicy(ac).tier === "HARD_BLOCK") {
        showHardBlockToast();
        return false;
      }
      return true;
    },
    onShortRelease: () => {
      const ac = getActiveAircraft();
      if (!ac) return;
      if (resolveLiveRailRemovePolicy(ac).tier === "HARD_BLOCK") {
        showHardBlockToast();
        return;
      }
      showToast("PRESS & HOLD TO REMOVE", "info", TOAST_CUE_MS);
    },
    onComplete: () => {
      const ac = getActiveAircraft();
      if (!ac) return;
      const policy = resolveLiveRailRemovePolicy(ac);
      if (policy.tier === "HARD_BLOCK") {
        showHardBlockToast();
        return;
      }
      if (policy.tier === "TIER_3_MODAL") {
        openRemoveFromRailConfirmModal(ac, policy);
        return;
      }
      void stageAircraftRailRemoveWithUndo(ac.id);
    }
  });

  closeoutBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    const safety = computeAircraftSafetyCounts(ac);
    if (safety.hasOpenSafetyItem) {
      showToast(buildCloseoutBlockedLabel(ac), "error");
      return;
    }

    void (async () => {
      await flushPendingGlobalUndo(ac.id);
      const latest = getActiveAircraft();
      if (!latest || latest.id !== ac.id) return;
      if (computeAircraftSafetyCounts(latest).hasOpenSafetyItem) {
        showToast(buildCloseoutBlockedLabel(latest), "error");
        return;
      }
      const latestPhotoNote =
        latest.photos.length > 0
          ? `\n\nNOTE: ${latest.photos.length} LOCAL PHOTO(S) ATTACHED TO THIS AIRCRAFT WILL BE DELETED.`
          : "";
      const latestCowlWarn = buildCloseoutCowlWarning(latest.openedHistory);
      const ok = await openConfirmModal({
        flashingWarningText: latestCowlWarn || undefined,
        flashingWarningItems: latest.openedHistory,
        message: `ARCHIVE ${latest.tail} TO 30-DAY LOCAL WORK HISTORY AND CLOSE THIS TAB?${latestPhotoNote}`,
        confirmLabel: "CLOSE OUT",
        cancelLabel: "CANCEL",
        tone: "success"
      });
      if (!ok) return;
      const res = await closeOutAircraftTab(latest.id);
      if (!res.ok) {
        showToast(res.error ?? "CLOSE OUT BLOCKED", "error");
        return;
      }
      showToast(`${ac.tail} ARCHIVED TO WORK HISTORY`, "success");
      const remaining = getOpenAircraftTabs();
      emitAppEvent("navigate", {
        page: remaining.length > 0 ? "overview" : "home",
        pushHistory: false
      });
    })();
  });

  const refresh = (ac: AircraftTabRecord): void => {
    const safety = computeAircraftSafetyCounts(ac);
    closeoutBtn.classList.toggle("blocked", safety.hasOpenSafetyItem);
    if (safety.hasOpenSafetyItem) {
      closeoutBtn.setAttribute("aria-disabled", "true");
    } else {
      closeoutBtn.removeAttribute("aria-disabled");
    }
    setButtonLabel(closeoutBtn, buildCloseoutBlockedLabel(ac));

    const policy = resolveLiveRailRemovePolicy(ac);
    if (policy.tier === "HARD_BLOCK") {
      removeRailBtn.setAttribute("aria-disabled", "true");
    } else {
      removeRailBtn.removeAttribute("aria-disabled");
    }
  };

  return { rowEl, removeRailBtn, closeoutBtn, refresh };
}
