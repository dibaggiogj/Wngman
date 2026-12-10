import { getCrewGraceState } from "@entities/profile/store";
import {
  pollStationRoomStatuses,
  redeemCrewInviteCode
} from "@features/crew-comms/comms-client";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export function openCrewAccessSwitchModal(onUpdated?: () => void): void {
  openCustomModal({
    title: "SCAN OR SWITCH CREW ACCESS",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const copy = document.createElement("div");
      copy.className = "muted";
      copy.style.fontSize = "0.76rem";
      copy.style.fontWeight = "800";
      copy.textContent =
        "SCAN AN UPDATED CREW QR OR ENTER A GROUP BACKUP TEXT CODE. SWITCHING GROUPS PRESERVES 100% OF LOCAL AIRCRAFT, LOTO, AND LIBRARY DATA.";

      const scanBtn = document.createElement("button");
      scanBtn.type = "button";
      scanBtn.className = "btn-primary btn-full";
      scanBtn.textContent = "SCAN CREW QR";
      scanBtn.addEventListener("click", () => {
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

      const codeRow = document.createElement("div");
      codeRow.className = "lobby-search-row";
      const codeInput = document.createElement("input");
      codeInput.type = "text";
      codeInput.placeholder = "BACKUP TEXT CODE (E.G., WNG-4829-KILO)...";
      codeInput.autocomplete = "off";
      codeInput.setAttribute("autocorrect", "off");
      codeInput.setAttribute("autocapitalize", "characters");
      codeInput.setAttribute("enterkeyhint", "go");

      const unlockBtn = document.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "btn-secondary";
      unlockBtn.textContent = "UNLOCK";

      const errNote = document.createElement("div");
      errNote.className = "admin-error hidden";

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

      const closeRow = document.createElement("div");
      closeRow.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);
      closeRow.appendChild(cancelBtn);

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

  const banner = document.createElement("div");
  banner.className = "crew-grace-banner";

  const copy = document.createElement("span");
  const dayWord = grace.daysRemaining === 1 ? "DAY" : "DAYS";
  setTwoDisplayHeading(
    copy,
    "CREW QR UPDATED",
    `SCAN NEW CODE WITHIN ${grace.daysRemaining} ${dayWord}`,
    " — "
  );
  banner.appendChild(copy);

  if (params.includeScanButton) {
    const scanBtn = document.createElement("button");
    scanBtn.type = "button";
    scanBtn.className = "btn-primary btn-xs";
    scanBtn.textContent = "SCAN NEW QR";
    scanBtn.addEventListener("click", () => {
      openCrewAccessSwitchModal(params.onUpdated);
    });
    banner.appendChild(scanBtn);
  }

  return banner;
}
