import { getCrewGraceState } from "@entities/profile/store";
import {
  pollStationRoomStatuses,
  redeemCrewInviteCode
} from "@features/crew-comms/comms-client";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export function openCrewAccessSwitchModal(onUpdated?: () => void): void {
  openCustomModal({
    title: "SCAN OR SWITCH CREW ACCESS",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const copy = createDomEl(
        "div",
        "muted sentence-case",
        "Scan an updated Crew QR or enter a group backup code. Switching groups preserves 100% of local aircraft, LOTO, and library data."
      );
      copy.style.fontSize = "0.78rem";
      copy.style.fontWeight = "700";

      const scanBtn = createDomBtn("btn-primary btn-full", "SCAN CREW QR", () => {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          showToast("CONNECT TO INTERNET TO UNLOCK CREW COMMS", "error");
          return;
        }
        handle.close();
        void loadLazyChunk("QR_MODALS_CREW_SWITCH", () =>
          import("@features/qr-sync/qr-modals")
        )
          .then(({ openQrScannerModal }) => {
            openQrScannerModal({
              title: "SCAN CREW ACCESS QR",
              expectedKind: "crew_unlock",
              onDecoded: () => {
                void pollStationRoomStatuses(true);
                onUpdated?.();
              }
            });
          })
          .catch(() => {
            showToast("QR SCANNER UNAVAILABLE", "error");
          });
      });

      const codeRow = createDomEl("div", "lobby-search-row");
      const codeInput = createDomEl("input");
      codeInput.type = "text";
      codeInput.placeholder = "ENTER BACKUP CODE...";
      setNonLoginAutofillOff(codeInput);
      codeInput.setAttribute("autocorrect", "off");
      codeInput.setAttribute("autocapitalize", "characters");
      codeInput.setAttribute("enterkeyhint", "go");

      const unlockBtn = createDomBtn("btn-secondary", "UNLOCK");
      const errNote = createDomEl("div", "admin-error hidden");

      let redeeming = false;
      const submitCode = (): void => {
        if (redeeming) return;
        redeeming = true;
        void (async () => {
          errNote.classList.add("hidden");
          unlockBtn.disabled = true;
          try {
            const res = await redeemCrewInviteCode(codeInput.value);
            if (!res.ok) {
              if (!res.cancelled && res.error) {
                errNote.textContent = res.error;
                errNote.classList.remove("hidden");
                showToast(res.error, "error");
              }
              return;
            }
            handle.close();
            showToast(
              res.switched ? "CREW GROUP SWITCHED" : "CREW COMMS UNLOCKED",
              "success"
            );
            onUpdated?.();
          } finally {
            redeeming = false;
            unlockBtn.disabled = false;
          }
        })();
      };

      codeInput.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          submitCode();
        }
      });
      unlockBtn.addEventListener("click", submitCode);

      codeRow.append(codeInput, unlockBtn);

      const closeRow = createDomEl("div", "modal-actions");
      closeRow.appendChild(createDomBtn("btn-secondary", "CANCEL", handle.close));

      bodyEl.append(copy, scanBtn, codeRow, errNote, closeRow);
    }
  });
}

export function buildCrewGraceBanner(params: {
  readonly includeScanButton?: boolean;
  readonly onUpdated?: () => void;
}): HTMLElement | null {
  const grace = getCrewGraceState();
  if (!grace.inGrace) return null;

  const banner = createDomEl("div", "crew-grace-banner");

  const copy = createDomEl("span");
  const dayWord = grace.daysRemaining === 1 ? "DAY" : "DAYS";
  setTwoDisplayHeading(
    copy,
    "CREW QR UPDATED",
    `SCAN NEW CODE WITHIN ${grace.daysRemaining} ${dayWord}`,
    " — "
  );
  banner.appendChild(copy);

  if (params.includeScanButton) {
    banner.appendChild(
      createDomBtn("btn-primary btn-xs", "SCAN NEW QR", () => {
        openCrewAccessSwitchModal(params.onUpdated);
      })
    );
  }

  return banner;
}
