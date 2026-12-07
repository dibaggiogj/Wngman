import { openCustomModal } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export type LibraryGuideTabId = "create" | "import" | "export" | "share";

interface LibraryGuideTabDef {
  readonly id: LibraryGuideTabId;
  readonly label: string;
  readonly steps: readonly string[];
}

const LIBRARY_GUIDE_TABS: readonly LibraryGuideTabDef[] = [
  {
    id: "create",
    label: "CREATE",
    steps: [
      "CONFIGURE ⚙ LOTO CONFIG FIRST (OEM OR GENERIC C/B DISPLAY FORMAT, OPTIONAL CUSTOM LOTO FIELDS, AND FLEET COWLS / DOORS CARDS) SO PERSONAL TASKS MATCH YOUR WORKFLOW.",
      "ORGANIZE DOCUMENTS WITH UP TO 2 FOLDER LEVELS (ROOT › FOLDER › SUBFOLDER) USING + NEW FOLDER AND + ADD HERE. FOLDERS STAY SCOPE-AGNOSTIC WHILE FLEET TAGS STAY ON DOCUMENTS FOR AIRCRAFT QUICK REF.",
      "TAP + IN DOCUMENTS TO STORE LOCAL PDF DIAGRAMS, IMG SCHEMATICS OR CAMERA SNAPS, AND TEXT QUICK REF CARDS STRICTLY ON THIS DEVICE.",
      "SWITCH TO TASKS AND TAP + TO BUILD REUSABLE PERSONAL LOTO, COWLS / DOORS, AND MULTI-LINE NOTE CHECKLISTS."
    ]
  },
  {
    id: "import",
    label: "IMPORT",
    steps: [
      "TAP SCAN QR IN LIBRARY TO OPTICALLY IMPORT COMPACT PERSONAL TASKS, QUICK REF CARDS, OR LOTO CONFIGS DIRECTLY OFFLINE FROM ANOTHER SCREEN OR PRINTED SHEET.",
      "SCAN AN HTTPS .ZIP PACK QR CODE TO VERIFY THE SOURCE HOST AND FILENAME, THEN FOLLOW: DOWNLOAD IN YOUR BROWSER, THEN TAP IMPORT LIBRARY.",
      "EXPAND LIBRARY .ZIP BACKUP AND TAP IMPORT LIBRARY TO LOAD A .ZIP PACK. MATCHING FOLDER NAMES UNDER THE SAME PARENT MERGE AUTOMATICALLY WITH ZERO DUPLICATE FOLDERS."
    ]
  },
  {
    id: "export",
    label: "EXPORT",
    steps: [
      "EXPAND LIBRARY .ZIP BACKUP AND TAP EXPORT LIBRARY TO BUNDLE ALL LOCAL DOCUMENTS, 2-LEVEL FOLDERS, PERSONAL TASKS, AND LOTO CONFIG INTO ONE VERSIONED .ZIP REVISION PACK.",
      "TAP ••• › SHARE ON ANY COMPACT QUICK REF CARD (OR QR / SHARE ON ANY TASK) TO GENERATE AN OFFLINE QR CODE WITH PRINT QR, COPY QR IMAGE, AND SAVE QR PNG OPTIONS.",
      "LARGE PDF AND IMG DOCUMENTS EXPORT NATIVELY THROUGH YOUR DEVICE SHARE SHEET, AIRDROP, QUICK SHARE, OR .ZIP LIBRARY PACKS."
    ]
  },
  {
    id: "share",
    label: "SHARE",
    steps: [
      "POST BLACK-ON-WHITE PRINT QR FLYERS IN THE BREAKROOM OR READY ROOM FOR FAST CREW ACCESS TO COMMON PERSONAL TASKS, LOTO CONFIGS, OR HOSTED HTTPS .ZIP PACK LINKS.",
      "SHARE COMPACT TASKS AND QUICK REF CARDS PEER-TO-PEER INSIDE DEAD-ZONE HANGARS OR ON THE RAMP WITH ZERO WI-FI OR CELLULAR CONNECTION REQUIRED.",
      "DISTRIBUTE UPDATED STATION .ZIP PACKS ANYTIME — MECHANICS CAN RE-IMPORT REVISED PACKS CLEANLY WITHOUT CREATING DUPLICATE FOLDERS OR OVERWRITING LOCAL WORK."
    ]
  }
];

function renderLibraryGuideSteps(
  parent: HTMLElement,
  steps: readonly string[]
): void {
  const list = document.createElement("div");
  list.className = "guide-steps-list";

  steps.forEach((stepText, idx) => {
    const row = document.createElement("div");
    row.className = "guide-step";

    const num = document.createElement("span");
    num.className = "guide-step-num";
    num.textContent = String(idx + 1);

    const copy = document.createElement("span");
    setNonDanglingText(copy, stepText);

    row.append(num, copy);
    list.appendChild(row);
  });

  parent.appendChild(list);
}

export function openLibraryGuideModal(
  initialTab: LibraryGuideTabId = "create"
): void {
  let activeTab: LibraryGuideTabId = initialTab;

  openCustomModal({
    title: "LIBRARY GUIDE",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const tabsBar = document.createElement("div");
      tabsBar.className = "wn-tabs-bar wn-tabs-bar-4";
      tabsBar.dataset.singleRow = "true";
      tabsBar.setAttribute("role", "tablist");
      tabsBar.setAttribute("aria-label", "LIBRARY GUIDE SECTIONS");

      const contentHost = document.createElement("div");
      contentHost.className = "wn-body";

      const tabButtons = new Map<LibraryGuideTabId, HTMLButtonElement>();

      const renderActiveTab = (): void => {
        for (const [id, btn] of tabButtons.entries()) {
          const isSelected = id === activeTab;
          btn.classList.toggle("active", isSelected);
          btn.setAttribute("aria-selected", String(isSelected));
        }
        contentHost.innerHTML = "";
        const current =
          LIBRARY_GUIDE_TABS.find((t) => t.id === activeTab) ??
          LIBRARY_GUIDE_TABS[0]!;
        renderLibraryGuideSteps(contentHost, current.steps);
      };

      for (const tabDef of LIBRARY_GUIDE_TABS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.role = "tab";
        btn.id = `tab-lib-guide-${tabDef.id}`;
        btn.className = "wn-tab-btn";
        btn.textContent = tabDef.label;
        btn.addEventListener("click", () => {
          activeTab = tabDef.id;
          renderActiveTab();
        });
        tabButtons.set(tabDef.id, btn);
        tabsBar.appendChild(btn);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-primary";
      doneBtn.textContent = "GOT IT";
      doneBtn.addEventListener("click", handle.close);
      actions.appendChild(doneBtn);

      bodyEl.append(tabsBar, contentHost, actions);
      renderActiveTab();
    }
  });
}
