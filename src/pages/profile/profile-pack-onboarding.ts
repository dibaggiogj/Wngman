import {
  getEtopsControlVisibility,
  onCompanyPackPrefsChange,
  setEtopsControlVisibility
} from "@entities/profile/company-pack-prefs";
import { isProfileUnlocked } from "@entities/profile/store";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { pickLocalFile } from "@shared/ui/file-share";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function createProfileSegmentedBox<T extends string>(options: {
  readonly boxId: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly leftId: string;
  readonly leftLabel: string;
  readonly leftValue: T;
  readonly rightId: string;
  readonly rightLabel: string;
  readonly rightValue: T;
  readonly getValue: () => T;
  readonly onSelect: (next: T) => void;
}): {
  readonly boxEl: HTMLElement;
  readonly sync: () => void;
} {
  const boxEl = document.createElement("div");
  boxEl.className = "work-tips-box";
  boxEl.id = options.boxId;

  const lbl = document.createElement("div");
  lbl.className = "work-tips-label";
  lbl.textContent = options.label;

  const seg = document.createElement("div");
  seg.className = "cc-seg-2";
  seg.dataset.singleRow = "true";
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", options.ariaLabel);

  const leftBtn = document.createElement("button");
  leftBtn.type = "button";
  leftBtn.id = options.leftId;
  leftBtn.className = "step-pill-btn";
  leftBtn.textContent = options.leftLabel;
  leftBtn.addEventListener("click", () => options.onSelect(options.leftValue));

  const rightBtn = document.createElement("button");
  rightBtn.type = "button";
  rightBtn.id = options.rightId;
  rightBtn.className = "step-pill-btn";
  rightBtn.textContent = options.rightLabel;
  rightBtn.addEventListener("click", () =>
    options.onSelect(options.rightValue)
  );

  seg.append(leftBtn, rightBtn);
  boxEl.append(lbl, seg);

  const sync = (): void => {
    const cur = options.getValue();
    const isLeft = cur === options.leftValue;
    leftBtn.classList.toggle("active", isLeft);
    leftBtn.setAttribute("aria-pressed", String(isLeft));
    rightBtn.classList.toggle("active", !isLeft);
    rightBtn.setAttribute("aria-pressed", String(!isLeft));
  };
  sync();

  return { boxEl, sync };
}

export function createEtopsControlExperienceBox(): {
  readonly boxEl: HTMLElement;
  readonly sync: () => void;
} {
  const ctrl = createProfileSegmentedBox({
    boxId: "profile-etops-control-box",
    label: "ETOPS CONTROL",
    ariaLabel: "ETOPS CONTROL",
    leftId: "btn-etops-control-show",
    leftLabel: "SHOW",
    leftValue: "show" as const,
    rightId: "btn-etops-control-hide",
    rightLabel: "HIDE",
    rightValue: "hide" as const,
    getValue: () => getEtopsControlVisibility(),
    onSelect: (next) => {
      if (getEtopsControlVisibility() !== next) {
        void setEtopsControlVisibility(next);
      }
    }
  });
  onCompanyPackPrefsChange(() => ctrl.sync());
  return ctrl;
}

export function createPreLockCompanyPackOnboardingCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
} {
  const cardEl = document.createElement("div");
  cardEl.id = "profile-company-pack-card";
  cardEl.className = "card profile-quick-restore-card hidden";

  const head = document.createElement("h2");
  setTwoDisplayHeading(
    head,
    "HAVE A COMPANY MASTER PACK?",
    "PRE-FILL FLEETS & LIBRARY",
    " — "
  );

  const copyEl = document.createElement("div");
  copyEl.className = "unified-backup-tip";
  setNonDanglingText(
    copyEl,
    "PRE-FILLS MY FLEETS, CARRIER FILTER, FLEET ROSTER, ETOPS, DOCS, TASKS & PHONE / LINKS. ENTER YOUR OWN LAST NAME, INITIAL & STATION ABOVE TO UNLOCK."
  );

  const actionPair = document.createElement("div");
  actionPair.className = "profile-action-pair";

  const importPackBtn = document.createElement("button");
  importPackBtn.type = "button";
  importPackBtn.id = "btn-profile-import-company-pack";
  importPackBtn.className = "btn-primary";
  importPackBtn.textContent = "IMPORT COMPANY PACK (.ZIP)";
  importPackBtn.addEventListener("click", () => {
    void (async () => {
      const file = await pickLocalFile(".zip,application/zip");
      if (!file) return;
      try {
        const modals = await loadLazyChunk("COMPANY_PACK_ONBOARDING", () =>
          import("@features/backup-io/backup-modals")
        );
        await modals.openGuidedBackupRestoreFlow(".zip,application/zip", file);
      } catch {
        showToast("COMPANY PACK IMPORT UNAVAILABLE", "error");
      }
    })();
  });

  const scanPackQrBtn = document.createElement("button");
  scanPackQrBtn.type = "button";
  scanPackQrBtn.id = "btn-profile-scan-company-pack-qr";
  scanPackQrBtn.className = "btn-secondary";
  scanPackQrBtn.textContent = "SCAN COMPANY PACK QR";
  scanPackQrBtn.addEventListener("click", () => {
    void loadLazyChunk("QR_MODALS_COMPANY_PACK", () =>
      import("@features/qr-sync/qr-modals")
    )
      .then(({ openQrScannerModal }) =>
        openQrScannerModal({ title: "SCAN COMPANY PACK QR" })
      )
      .catch(() => showToast("QR SCANNER UNAVAILABLE", "error"));
  });

  actionPair.append(importPackBtn, scanPackQrBtn);
  cardEl.append(head, copyEl, actionPair);

  const refresh = (): void => {
    cardEl.classList.toggle("hidden", isProfileUnlocked());
  };

  return { cardEl, refresh };
}
