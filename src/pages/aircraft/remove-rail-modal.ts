import {
  buildCloseoutBlockedLabel,
  computeAircraftSafetyCounts,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  getActiveAircraft,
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
import type {
  executeCloseoutAircraftConfirmFlow as ExecuteCloseoutFn,
  openRemoveFromRailConfirmModal as OpenRemoveModalFn
} from "@pages/aircraft/aircraft-status-modal";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { bindHoldAction } from "@shared/ui/hold-action";
import {
  TOAST_CUE_MS,
  TOAST_NOTICE_MS,
  showToast
} from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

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

export interface OverviewBottomUtilityHandle {
  readonly rowEl: HTMLElement;
  readonly removeRailBtn: HTMLButtonElement;
  readonly closeoutBtn: HTMLButtonElement;
  readonly refresh: (ac: AircraftTabRecord) => void;
}

interface StatusConfirmModalsChunk {
  readonly openRemoveFromRailConfirmModal: typeof OpenRemoveModalFn;
  readonly executeCloseoutAircraftConfirmFlow: typeof ExecuteCloseoutFn;
}

let cachedStatusConfirmMod: StatusConfirmModalsChunk | null = null;
let statusConfirmLoadPromise: Promise<StatusConfirmModalsChunk | null> | null =
  null;

function warmStatusConfirmModalsChunk(
  tag: string
): Promise<StatusConfirmModalsChunk | null> {
  if (cachedStatusConfirmMod) return Promise.resolve(cachedStatusConfirmMod);
  if (!statusConfirmLoadPromise) {
    statusConfirmLoadPromise = loadLazyChunk(tag, () =>
      import("@pages/aircraft/aircraft-status-modal")
    )
      .then((mod) => {
        cachedStatusConfirmMod = mod;
        return mod;
      })
      .catch(() => {
        statusConfirmLoadPromise = null;
        return null;
      });
  }
  return statusConfirmLoadPromise;
}

export function createOverviewBottomUtilityBar(
  setButtonLabel: (btn: HTMLButtonElement, label: string) => void
): OverviewBottomUtilityHandle {
  const rowEl = createDomEl("div", "ac-bottom-utility-row");

  const removeRailBtn = createDomBtn("btn-remove-rail");
  removeRailBtn.id = "btn-ac-remove-rail";
  const removeHoldFill = createDomEl("span", "ac-remove-rail-hold-fill");
  const removeLabel = createDomEl("span", "ac-remove-rail-label");
  setNonDanglingText(removeLabel, "REMOVE FROM RAIL");
  removeRailBtn.append(removeHoldFill, removeLabel);

  const closeoutBtn = createDomBtn(
    "btn-closeout btn-full",
    "CLOSE OUT & ARCHIVE LOCALLY"
  );
  closeoutBtn.id = "btn-ac-closeout";

  rowEl.append(removeRailBtn, closeoutBtn);

  const resolveUnblockedPolicy = (): {
    readonly ac: AircraftTabRecord;
    readonly policy: RailRemovePolicyResult;
  } | null => {
    const ac = getActiveAircraft();
    if (!ac) return null;
    const policy = resolveLiveRailRemovePolicy(ac);
    if (policy.tier === "HARD_BLOCK") {
      showToast("RESOLVE OPEN ITEMS OR SYNC FIRST", "error", TOAST_NOTICE_MS);
      return null;
    }
    return { ac, policy };
  };

  for (const btn of [removeRailBtn, closeoutBtn]) {
    for (const ev of ["pointerenter", "pointerdown", "focus"] as const) {
      btn.addEventListener(
        ev,
        () => {
          void warmStatusConfirmModalsChunk("AC_CLOSEOUT_PREWARM");
        },
        { passive: true }
      );
    }
  }

  bindHoldAction({
    button: removeRailBtn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl: removeHoldFill,
    canStart: () => resolveUnblockedPolicy() !== null,
    onShortRelease: () => {
      if (resolveUnblockedPolicy()) {
        showToast("PRESS & HOLD TO REMOVE", "info", TOAST_CUE_MS);
      }
    },
    onComplete: () => {
      const ctx = resolveUnblockedPolicy();
      if (!ctx) return;
      if (ctx.policy.tier === "TIER_3_MODAL") {
        if (cachedStatusConfirmMod) {
          cachedStatusConfirmMod.openRemoveFromRailConfirmModal(
            ctx.ac,
            ctx.policy
          );
          return;
        }
        void warmStatusConfirmModalsChunk("AC_REMOVE_RAIL_MODAL_ERR").then(
          (mod) => {
            mod?.openRemoveFromRailConfirmModal(ctx.ac, ctx.policy);
          }
        );
        return;
      }
      void stageAircraftRailRemoveWithUndo(ctx.ac.id);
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
    if (cachedStatusConfirmMod) {
      void cachedStatusConfirmMod.executeCloseoutAircraftConfirmFlow(ac);
      return;
    }
    void warmStatusConfirmModalsChunk("AC_CLOSEOUT_MODAL_ERR").then((mod) =>
      mod?.executeCloseoutAircraftConfirmFlow(ac)
    );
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
