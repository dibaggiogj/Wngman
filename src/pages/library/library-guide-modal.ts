import {
  ensurePhoneLinksPackMetaLoaded,
  getPhoneLinksPackMeta
} from "@entities/docs/phone-links";
import { makeLibBtn } from "@pages/library/doc-editor-modal";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { pickLocalFile } from "@shared/ui/file-share";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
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
        const btn = makeLibBtn(
          "wn-tab-btn",
          tabDef.label,
          () => {
            activeTab = tabDef.id;
            renderActiveTab();
          },
          `tab-lib-guide-${tabDef.id}`
        );
        btn.role = "tab";
        tabButtons.set(tabDef.id, btn);
        tabsBar.appendChild(btn);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      actions.appendChild(makeLibBtn("btn-secondary", "CLOSE", handle.close));

      bodyEl.append(tabsBar, contentHost, actions);
      renderActiveTab();
    }
  });
}

export function openLibraryZipBackupModal(): void {
  const loadBackupModals = () =>
    loadLazyChunk("BACKUP_MODALS_LIB", () => import("@features/backup-io/backup-modals"));
  const mkBtn = (id: string, cls: string, label: string, onClick: () => void) =>
    makeLibBtn(cls, label, onClick, id || undefined);

  openCustomModal({
    id: "modal_lib_zip_backup",
    title: "LIBRARY .ZIP BACKUP",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const note = document.createElement("div");
      note.className = "muted";
      note.style.cssText = "font-size:0.78rem;font-weight:800;line-height:1.45;text-align:center";
      setNonDanglingText(
        note,
        "EXPORT OR IMPORT ALL LOCAL DOCUMENTS, 2-LEVEL FOLDERS, PERSONAL TASKS & LOTO CONFIG."
      );

      const packHost = document.createElement("div");
      const syncInstalledPackStrip = (): void => {
        packHost.textContent = "";
        const installed = [...getPhoneLinksPackMeta()]
          .filter((p) => Boolean(p.version || p.releaseHistory?.length))
          .sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (!installed) return;
        const strip = document.createElement("div");
        strip.id = "lib-installed-pack-strip";
        strip.className = "lib-installed-pack-strip";
        const meta = document.createElement("span");
        meta.className = "lib-installed-pack-meta slashed-nums";
        const ver = installed.version
          ? /^[vV]/.test(installed.version)
            ? installed.version.toUpperCase()
            : `V${installed.version.toUpperCase()}`
          : "";
        meta.textContent = ver ? `${installed.packName} • ${ver}` : installed.packName;
        const relBtn = mkBtn(
          "btn-lib-view-pack-release-notes",
          "btn-secondary",
          "VIEW RELEASE NOTES",
          () => {
            handle.close();
            void loadBackupModals()
              .then((m) => m.openInstalledCompanyPackReleaseNotesModal(installed.packId))
              .catch(() => showToast("RELEASE NOTES UNAVAILABLE", "error"));
          }
        );
        strip.append(meta, relBtn);
        packHost.appendChild(strip);
      };
      syncInstalledPackStrip();
      void ensurePhoneLinksPackMetaLoaded().then(() => {
        if (packHost.isConnected) syncInstalledPackStrip();
      });

      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";
      list.append(
        mkBtn("btn-lib-export-zip", "btn-primary", "EXPORT LIBRARY (.ZIP)", () => {
          handle.close();
          void loadBackupModals()
            .then((m) => m.exportLibraryZipArchive())
            .catch(() => showToast("LIBRARY EXPORT UNAVAILABLE", "error"));
        }),
        mkBtn("btn-lib-import-zip", "btn-secondary", "IMPORT LIBRARY (.ZIP)", () => {
          handle.close();
          void (async () => {
            const file = await pickLocalFile(".zip,.json,application/zip,application/json");
            if (!file) return;
            try {
              const modals = await loadBackupModals();
              const pkg = await modals.inspectBackupFile(file);
              if (pkg.kind === "company_pack_zip") {
                await modals.openCompanyPackPreviewModal(pkg);
                return;
              }
              const res = await modals.applyInspectedBackup(
                pkg,
                modals.createInteractiveBackupRestoreOptions()
              );
              showToast(`IMPORTED ${res.docsImported} DOC(S) & ${res.tasksImported} TASK(S)`, "success");
            } catch (err: unknown) {
              showToast(err instanceof Error ? err.message : "LIBRARY .ZIP IMPORT FAILED", "error");
            }
          })();
        })
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      actions.appendChild(mkBtn("", "btn-secondary", "CLOSE", handle.close));

      bodyEl.append(note, packHost, list, actions);
    }
  });
}
