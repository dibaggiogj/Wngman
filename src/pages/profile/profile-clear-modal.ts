import { getAllDocuments } from "@entities/docs/store";
import {
  getCertificationCards,
  isCrewUnlocked
} from "@entities/profile/store";
import { getAllTaskTemplates } from "@entities/tasks/store";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  appendNonDanglingText
} from "@shared/ui/two-display-text";

function countConfiguredCertCards(): number {
  return getCertificationCards().filter(
    (c) => !c.isBuiltIn || Boolean(c.expDate || c.hasFront || c.hasBack)
  ).length;
}

export function openClearLocalStorageConfirmModal(options: {
  readonly onExportBackupFirst: () => Promise<void> | void;
}): void {
  const docsCount = getAllDocuments().length;
  const tasksCount = getAllTaskTemplates().length;
  const certCardsCount = countConfiguredCertCards();
  const crewActive = isCrewUnlocked();

  openCustomModal({
    id: "clear-local-storage-modal",
    title: "CLEAR LOCAL STORAGE",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const msgEl = document.createElement("div");
      msgEl.className = "modal-message";
      msgEl.appendChild(document.createTextNode("ERASE "));
      appendAtomicCommaList(msgEl, [
        "ALL LOCAL PHOTOS",
        "DOCUMENTS",
        "TASKS",
        "CERT CARDS",
        "ETOPS MEMORY",
        "AND SETTINGS"
      ]);
      appendNonDanglingText(msgEl, " ON THIS DEVICE?");

      const countsGrid = document.createElement("div");
      countsGrid.className = "clear-storage-counts-grid slashed-nums";

      const items: readonly [string, string][] = [
        ["DOCS", String(docsCount)],
        ["TASKS", String(tasksCount)],
        ["CERT CARDS", String(certCardsCount)],
        ["CREW ACCESS", crewActive ? "ACTIVE" : "NONE"]
      ];
      for (const [lbl, val] of items) {
        const cell = document.createElement("div");
        cell.className = "clear-storage-count-box";
        const valSpan = document.createElement("span");
        const isZero = val === "0" || val === "NONE";
        valSpan.className = isZero
          ? "clear-storage-count-val is-zero"
          : "clear-storage-count-val";
        valSpan.textContent = val;
        const lblSpan = document.createElement("span");
        lblSpan.className = "clear-storage-count-lbl";
        lblSpan.textContent = lbl;
        cell.append(valSpan, lblSpan);
        countsGrid.appendChild(cell);
      }

      const exportFirstBtn = document.createElement("button");
      exportFirstBtn.type = "button";
      exportFirstBtn.id = "btn-clear-modal-export-first";
      exportFirstBtn.className = "btn-secondary btn-full";
      exportFirstBtn.textContent = "SAVE BACKUP (.ZIP) FIRST";
      exportFirstBtn.addEventListener("click", () => {
        void options.onExportBackupFirst();
      });

      const actionsEl = document.createElement("div");
      actionsEl.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-clear-modal-cancel";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const eraseBtn = document.createElement("button");
      eraseBtn.type = "button";
      eraseBtn.id = "btn-clear-modal-erase";
      eraseBtn.className = "btn-danger";
      eraseBtn.textContent = "ERASE LOCAL STORAGE";
      let erasing = false;
      eraseBtn.addEventListener("click", () => {
        if (erasing) return;
        erasing = true;
        eraseBtn.disabled = true;
        cancelBtn.disabled = true;
        exportFirstBtn.disabled = true;
        void (async () => {
          try {
            await purgeAllLocalDeviceStorage();
            handle.close();
            showToast("LOCAL STORAGE RESET COMPLETE", "info");
          } finally {
            erasing = false;
          }
        })();
      });

      actionsEl.append(cancelBtn, eraseBtn);
      bodyEl.append(msgEl, countsGrid, exportFirstBtn, actionsEl);
    }
  });
}
