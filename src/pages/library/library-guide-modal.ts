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
      "Configure LOTO CONFIG first (OEM or GENERIC C/B display format, optional custom LOTO fields, and fleet DOOR / PANEL cards) so personal tasks match your workflow.",
      "Organize documents with up to 2 folder levels (FOLDERS › FOLDER › SUBFOLDER) using + NEW FOLDER and +. Folders stay scope-agnostic while fleet tags stay on documents for aircraft QUICK REF.",
      "Tap + in DOCUMENTS to store local PDF diagrams, IMG schematics or camera snaps, and text Quick Ref cards strictly on this device.",
      "Switch to TASKS and tap + NEW TASK to build reusable personal LOTO, COWLS / DOORS, and multi-line NOTE checklists."
    ]
  },
  {
    id: "import",
    label: "IMPORT",
    steps: [
      "Tap SCAN QR in LIBRARY to optically import compact personal tasks, Quick Ref cards, or LOTO configs directly offline from another screen or printed sheet.",
      "Scan an HTTPS .zip pack QR code to verify the source host and filename, then download in your browser and tap IMPORT LIBRARY (.ZIP).",
      "Tap the LIBRARY .ZIP BACKUP archive icon in the LIBRARY header and select IMPORT LIBRARY (.ZIP) to load a .zip pack. Matching folder names merge automatically with zero duplicates."
    ]
  },
  {
    id: "export",
    label: "EXPORT",
    steps: [
      "Tap the LIBRARY .ZIP BACKUP archive icon in the LIBRARY header and select EXPORT LIBRARY (.ZIP) to bundle all local documents, 2-level folders, personal tasks, and LOTO config into one versioned .zip pack.",
      "Tap ••• › SHARE on any compact Quick Ref card (or QR / SHARE on any task) to generate an offline QR code with PRINT QR, COPY QR IMAGE, and SAVE QR PNG options.",
      "Large PDF and IMG documents export natively through your device Share Sheet, AirDrop, Quick Share, or .zip library packs."
    ]
  },
  {
    id: "share",
    label: "SHARE",
    steps: [
      "Post black-on-white PRINT QR flyers in the breakroom or ready room for fast crew access to common personal tasks, LOTO configs, or hosted HTTPS .zip pack links.",
      "Share compact tasks and Quick Ref cards peer-to-peer inside dead-zone hangars or on the ramp with zero Wi-Fi or cellular connection required.",
      "Distribute updated station .zip packs anytime — mechanics can re-import revised packs cleanly without creating duplicate folders or overwriting local work."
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
      doneBtn.className = "btn-secondary";
      doneBtn.textContent = "CLOSE";
      doneBtn.addEventListener("click", handle.close);
      actions.appendChild(doneBtn);

      bodyEl.append(tabsBar, contentHost, actions);
      renderActiveTab();
    }
  });
}
