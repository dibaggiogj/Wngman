import {
  getEtopsControlVisibility,
  isCompanyPackEtopsLocked,
  onCompanyPackPrefsChange,
  setEtopsControlVisibility
} from "@entities/profile/company-pack-prefs";
import { isProfileUnlocked } from "@entities/profile/store";
import {
  launchProfileFileRestore,
  mkProfBtn,
  mkProfEl
} from "@pages/profile/profile-storage-ui";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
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
  readonly rightBtn: HTMLButtonElement;
  readonly sync: () => void;
} {
  const boxEl = mkProfEl("div", "work-tips-box", undefined, options.boxId);
  const seg = mkProfEl("div", "cc-seg-2");
  seg.dataset.singleRow = "true";
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", options.ariaLabel);

  const leftBtn = mkProfBtn(
    "step-pill-btn",
    options.leftLabel,
    () => options.onSelect(options.leftValue),
    options.leftId
  );
  const rightBtn = mkProfBtn(
    "step-pill-btn",
    options.rightLabel,
    () => options.onSelect(options.rightValue),
    options.rightId
  );

  seg.append(leftBtn, rightBtn);
  boxEl.append(mkProfEl("div", "work-tips-label", options.label), seg);

  const sync = (): void => {
    const isLeft = options.getValue() === options.leftValue;
    leftBtn.classList.toggle("active", isLeft);
    leftBtn.setAttribute("aria-pressed", String(isLeft));
    rightBtn.classList.toggle("active", !isLeft);
    rightBtn.setAttribute("aria-pressed", String(!isLeft));
  };
  sync();

  return { boxEl, rightBtn, sync };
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
      if (next === "hide" && isCompanyPackEtopsLocked()) {
        showToast("ETOPS REQUIRED BY COMPANY PACK", "info");
        return;
      }
      if (getEtopsControlVisibility() !== next) {
        void setEtopsControlVisibility(next);
      }
    }
  });

  const lockNoteEl = mkProfEl(
    "div",
    "work-tips-label hidden",
    "MANAGED BY COMPANY PACK",
    "profile-etops-pack-lock-note"
  );
  ctrl.boxEl.appendChild(lockNoteEl);

  const syncEtops = (): void => {
    ctrl.sync();
    const locked = isCompanyPackEtopsLocked();
    ctrl.rightBtn.classList.toggle("is-locked", locked);
    if (locked) {
      ctrl.rightBtn.classList.remove("active");
      ctrl.rightBtn.setAttribute("aria-pressed", "false");
      ctrl.rightBtn.setAttribute("aria-disabled", "true");
    } else {
      ctrl.rightBtn.removeAttribute("aria-disabled");
    }
    lockNoteEl.classList.toggle("hidden", !locked);
  };
  syncEtops();
  onCompanyPackPrefsChange(syncEtops);
  return { boxEl: ctrl.boxEl, sync: syncEtops };
}

export function createPreLockCompanyPackOnboardingCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
} {
  const cardEl = mkProfEl(
    "div",
    "card profile-quick-restore-card hidden",
    undefined,
    "profile-company-pack-card"
  );
  const head = mkProfEl("h2");
  setTwoDisplayHeading(head, "HAVE A COMPANY MASTER PACK?", "PRE-FILL FLEETS & LIBRARY", " — ");

  const copyEl = mkProfEl("div", "unified-backup-tip sentence-case");
  setNonDanglingText(
    copyEl,
    "Pre-fills My Fleets, Carrier Filter, fleet roster, ETOPS, Documents, Tasks, and Phone / Links. Enter your own Last Name, Initial, and Station above to unlock."
  );

  const actionPair = mkProfEl("div", "profile-action-pair");
  actionPair.append(
    mkProfBtn(
      "btn-primary",
      "IMPORT COMPANY PACK (.ZIP)",
      () => launchProfileFileRestore(".zip,application/zip", "COMPANY PACK IMPORT UNAVAILABLE"),
      "btn-profile-import-company-pack"
    ),
    mkProfBtn(
      "btn-secondary",
      "SCAN COMPANY PACK QR",
      () => {
        void loadLazyChunk("QR_MODALS_COMPANY_PACK", () =>
          import("@features/qr-sync/qr-modals")
        )
          .then(({ openQrScannerModal }) =>
            openQrScannerModal({ title: "SCAN COMPANY PACK QR" })
          )
          .catch(() => showToast("QR SCANNER UNAVAILABLE", "error"));
      },
      "btn-profile-scan-company-pack-qr"
    )
  );
  cardEl.append(head, copyEl, actionPair);

  return {
    cardEl,
    refresh: () => cardEl.classList.toggle("hidden", isProfileUnlocked())
  };
}
