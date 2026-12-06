import { getActiveAircraft } from "@entities/aircraft/store";
import {
  type LotoFormatColumnDef,
  type LotoFormatColumnRole,
  type LotoFormatLayoutMode,
  type LotoFormatProfile
} from "@entities/loto-config/oem-formats";
import {
  getLotoConfig,
  renameCustomLotoFormat,
  saveCustomLotoFormat
} from "@entities/loto-config/store";
import { getProfile } from "@entities/profile/store";
import {
  ALL_OEM_GROUPS,
  getFleetManufacturerId,
  getManufacturerLabel
} from "@shared/config/fleets";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

interface EditableColumnEntry {
  readonly role: LotoFormatColumnRole;
  header: string;
  enabled: boolean;
}

const ALL_COLUMN_ROLE_DEFAULTS: readonly {
  readonly role: LotoFormatColumnRole;
  readonly defaultHeader: string;
  readonly roleHint: string;
}[] = [
  { role: "panel", defaultHeader: "PANEL", roleHint: "PANEL / BUS" },
  { role: "row", defaultHeader: "ROW", roleHint: "GRID ROW" },
  { role: "col", defaultHeader: "COL", roleHint: "GRID COL" },
  { role: "grid", defaultHeader: "LOC", roleHint: "COMBINED GRID" },
  { role: "id", defaultHeader: "NUMBER", roleHint: "COMP / FIN ID" },
  { role: "name", defaultHeader: "NAME", roleHint: "BREAKER NAME" }
];

export function formatColumnsSummary(fmt: LotoFormatProfile): string {
  const cols = fmt.columns
    .filter((c) => c.role !== "skip")
    .map((c) => (c.role === "id" ? `[${c.header}]` : c.header))
    .join(" | ");
  const prefix =
    fmt.layoutMode === "panel_grouped"
      ? `${fmt.panelGroupLabel || "PANEL"} → `
      : "";
  return `${prefix}${cols}`;
}

export function resolveDefaultMfrIds(): string[] {
  const prof = getProfile();
  const activeAc = getActiveAircraft();
  const mfrSet = new Set<string>();
  if (activeAc?.fleet) {
    const m = getFleetManufacturerId(activeAc.fleet);
    if (m) mfrSet.add(m);
  }
  for (const fl of prof.myFleets.fleets) {
    const m = getFleetManufacturerId(fl);
    if (m) mfrSet.add(m);
  }
  if (mfrSet.size === 0) {
    mfrSet.add("BOEING");
    mfrSet.add("AIRBUS");
  }
  return Array.from(mfrSet);
}

export function openFormatPreviewModal(fmt: LotoFormatProfile): void {
  openCustomModal({
    title: `PREVIEW — ${fmt.name}`,
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const meta = document.createElement("div");
      meta.className = "muted";
      meta.style.fontSize = "0.76rem";
      meta.style.fontWeight = "800";
      const mfrNames =
        fmt.manufacturers.length > 0
          ? fmt.manufacturers.map((m) => getManufacturerLabel(m)).join(", ")
          : "ANY MANUFACTURER";
      meta.textContent = `${fmt.layoutMode === "panel_grouped" ? "PANEL-GROUPED TABLE" : "INLINE TABLE"} • ${mfrNames}`;

      const sampleCard = document.createElement("div");
      sampleCard.className = "cb-panel-group";

      if (fmt.layoutMode === "panel_grouped") {
        const hdr = document.createElement("div");
        hdr.className = "cb-panel-header";
        const pTitle = document.createElement("span");
        pTitle.className = "cb-panel-title";
        pTitle.textContent = fmt.manufacturers.includes("EMBRAER")
          ? "ICC-1"
          : fmt.manufacturers.includes("CRJ")
            ? "CBP-1"
            : "P18-2";
        const pSub = document.createElement("span");
        pSub.className = "cb-panel-sub";
        pSub.textContent = `${fmt.panelGroupLabel || "PANEL"} • SAMPLE`;
        hdr.append(pTitle, pSub);
        sampleCard.appendChild(hdr);
      }

      const colsSummary = document.createElement("div");
      colsSummary.style.padding = "10px 12px";
      colsSummary.style.fontSize = "0.82rem";
      colsSummary.style.fontWeight = "900";
      colsSummary.textContent = `COLUMNS: ${formatColumnsSummary(fmt)}`;
      sampleCard.appendChild(colsSummary);

      const note = document.createElement("div");
      note.className = "muted";
      note.style.fontSize = "0.74rem";
      note.style.fontWeight = "800";
      note.textContent =
        "NOTE: BRACKETED [ID] COLUMN APPEARS ONLY WHEN 'DISPLAY COMPONENT ID' IS ENABLED IN LOTO ITEMS.";

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-primary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);

      bodyEl.append(meta, sampleCard, note, actions);
    }
  });
}

export function openRenameFormatModal(
  fmt: LotoFormatProfile,
  onDone: () => void
): void {
  openCustomModal({
    title: "RENAME C/B FORMAT",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const grp = document.createElement("div");
      grp.className = "field-group";
      const lbl = document.createElement("label");
      lbl.textContent = "FORMAT NAME";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.id = "inp-rename-loto-format";
      inp.maxLength = 44;
      inp.value = fmt.name;
      grp.append(lbl, inp);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE NAME";
      saveBtn.addEventListener("click", () => {
        const next = inp.value.trim();
        if (!next) {
          showToast("ENTER A FORMAT NAME", "error");
          return;
        }
        void renameCustomLotoFormat(fmt.id, next).then((updated) => {
          if (updated) {
            handle.close();
            showToast(`RENAMED TO ${updated.name}`, "success");
            onDone();
          }
        });
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(grp, actions);
      setTimeout(() => inp.focus(), 30);
    }
  });
}

function buildInitialEditableColumns(
  source?: LotoFormatProfile
): EditableColumnEntry[] {
  const initialCols: LotoFormatColumnDef[] = source
    ? [...source.columns]
    : [
        { role: "row", header: "ROW" },
        { role: "col", header: "COL" },
        { role: "id", header: "NUMBER" },
        { role: "name", header: "NAME" }
      ];

  const entries: EditableColumnEntry[] = initialCols.map((c) => ({
    role: c.role,
    header: c.header,
    enabled: true
  }));

  for (const def of ALL_COLUMN_ROLE_DEFAULTS) {
    if (!entries.some((e) => e.role === def.role)) {
      entries.push({
        role: def.role,
        header: def.defaultHeader,
        enabled: false
      });
    }
  }
  return entries;
}

export function openFormatEditorModal(options: {
  readonly mode: "create" | "duplicate" | "edit";
  readonly source?: LotoFormatProfile;
  readonly onSaved: () => void;
}): void {
  const { mode, source, onSaved } = options;
  let layoutMode: LotoFormatLayoutMode = source?.layoutMode ?? "panel_grouped";
  const colEntries = buildInitialEditableColumns(source);

  const selectedMfrs = new Set<string>(
    source && source.manufacturers.length > 0
      ? source.manufacturers
      : resolveDefaultMfrIds().slice(0, 1)
  );

  const cfg = getLotoConfig();
  const isCurrentlyActive =
    mode === "edit" && source
      ? Object.values(cfg.activeFormatsByMfr).includes(source.id)
      : true;
  let setActive =
    mode === "create" || mode === "duplicate" ? true : isCurrentlyActive;

  openCustomModal({
    title:
      mode === "edit"
        ? `EDIT FORMAT — ${source?.name ?? ""}`
        : mode === "duplicate"
          ? `DUPLICATE — ${source?.name ?? ""}`
          : "NEW CUSTOM C/B FORMAT",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const nameGroup = document.createElement("div");
      nameGroup.className = "field-group";
      const nameLbl = document.createElement("label");
      nameLbl.textContent = "FORMAT NAME";
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.id = "inp-loto-fmt-name";
      nameInput.maxLength = 44;
      nameInput.placeholder = "E.G., FLEET TASK CARD FORMAT...";
      nameInput.value =
        mode === "edit"
          ? (source?.name ?? "")
          : mode === "duplicate" && source
            ? `${source.name} COPY`.slice(0, 44)
            : "";
      nameGroup.append(nameLbl, nameInput);

      const layoutGroup = document.createElement("div");
      layoutGroup.className = "field-group";
      const layoutLbl = document.createElement("label");
      layoutLbl.textContent = "TABLE LAYOUT MODE";
      const layoutSelect = document.createElement("select");
      layoutSelect.id = "sel-loto-fmt-layout";
      const optGrouped = document.createElement("option");
      optGrouped.value = "panel_grouped";
      optGrouped.textContent = "PANEL-GROUPED (PANEL HEADER ABOVE TABLE)";
      const optInline = document.createElement("option");
      optInline.value = "inline_table";
      optInline.textContent = "INLINE TABLE (PANEL COLUMN ON EVERY ROW)";
      layoutSelect.append(optGrouped, optInline);
      layoutSelect.value = layoutMode;
      layoutSelect.addEventListener("change", () => {
        layoutMode =
          layoutSelect.value === "inline_table" ? "inline_table" : "panel_grouped";
      });
      layoutGroup.append(layoutLbl, layoutSelect);

      const colsCard = document.createElement("div");
      colsCard.className = "card";
      const colsHead = document.createElement("h3");
      colsHead.textContent = "COLUMNS & ORDER";
      const colsHost = document.createElement("div");
      colsHost.className = "doc-items-stack";
      colsCard.append(colsHead, colsHost);

      const renderColumnsEditor = (): void => {
        colsHost.innerHTML = "";
        colEntries.forEach((entry, idx) => {
          const row = document.createElement("div");
          row.className = "fmt-col-edit-row";

          const hit = document.createElement("label");
          hit.className = "check-hit-box";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = entry.role === "name" ? true : entry.enabled;
          cb.disabled = entry.role === "name";
          cb.addEventListener("change", () => {
            entry.enabled = cb.checked;
          });
          hit.appendChild(cb);

          const roleBadge = document.createElement("span");
          roleBadge.className = "pill";
          const hintObj = ALL_COLUMN_ROLE_DEFAULTS.find(
            (d) => d.role === entry.role
          );
          roleBadge.textContent = hintObj?.roleHint ?? entry.role.toUpperCase();

          const hdrInput = document.createElement("input");
          hdrInput.type = "text";
          hdrInput.maxLength = 20;
          hdrInput.value = entry.header;
          hdrInput.placeholder = "COLUMN HEADER";
          hdrInput.addEventListener("input", () => {
            entry.header = hdrInput.value.toUpperCase();
          });

          const moveWrap = document.createElement("div");
          moveWrap.className = "fmt-col-move-btns";

          const upBtn = document.createElement("button");
          upBtn.type = "button";
          upBtn.className = "btn-secondary btn-xs";
          upBtn.textContent = "↑";
          upBtn.disabled = idx === 0;
          upBtn.setAttribute("aria-label", `MOVE ${entry.role.toUpperCase()} UP`);
          upBtn.addEventListener("click", () => {
            if (idx === 0) return;
            const prev = colEntries[idx - 1]!;
            colEntries[idx - 1] = entry;
            colEntries[idx] = prev;
            renderColumnsEditor();
          });

          const downBtn = document.createElement("button");
          downBtn.type = "button";
          downBtn.className = "btn-secondary btn-xs";
          downBtn.textContent = "↓";
          downBtn.disabled = idx === colEntries.length - 1;
          downBtn.setAttribute("aria-label", `MOVE ${entry.role.toUpperCase()} DOWN`);
          downBtn.addEventListener("click", () => {
            if (idx >= colEntries.length - 1) return;
            const next = colEntries[idx + 1]!;
            colEntries[idx + 1] = entry;
            colEntries[idx] = next;
            renderColumnsEditor();
          });

          moveWrap.append(upBtn, downBtn);
          row.append(hit, roleBadge, hdrInput, moveWrap);
          colsHost.appendChild(row);
        });
      };
      renderColumnsEditor();

      const mfrCard = document.createElement("div");
      mfrCard.className = "card";
      const mfrHead = document.createElement("h3");
      mfrHead.textContent = "APPLICABLE MANUFACTURERS";
      const mfrGrid = document.createElement("div");
      mfrGrid.className = "fmt-mfr-check-grid";

      for (const grp of ALL_OEM_GROUPS) {
        const lbl = document.createElement("label");
        lbl.className = "loto-toggle-check-row fmt-mfr-check-item";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = grp.id;
        cb.checked = selectedMfrs.has(grp.id);
        cb.addEventListener("change", () => {
          if (cb.checked) selectedMfrs.add(grp.id);
          else selectedMfrs.delete(grp.id);
        });
        const span = document.createElement("span");
        span.textContent = grp.label;
        lbl.append(cb, span);
        mfrGrid.appendChild(lbl);
      }
      mfrCard.append(mfrHead, mfrGrid);

      const activeToggleRow = document.createElement("label");
      activeToggleRow.className = "loto-toggle-check-row";
      const activeCheck = document.createElement("input");
      activeCheck.type = "checkbox";
      activeCheck.id = "chk-loto-fmt-set-active";
      activeCheck.checked = setActive;
      activeCheck.addEventListener("change", () => {
        setActive = activeCheck.checked;
      });
      const activeSpan = document.createElement("span");
      activeSpan.textContent =
        "SET AS ACTIVE DISPLAY FORMAT FOR SELECTED MANUFACTURERS";
      activeToggleRow.append(activeCheck, activeSpan);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.id = "btn-save-loto-format";
      saveBtn.textContent = "SAVE FORMAT";
      saveBtn.addEventListener("click", () => {
        const cleanName = nameInput.value.trim();
        if (!cleanName) {
          showToast("ENTER A FORMAT NAME", "error");
          return;
        }
        const activeCols: LotoFormatColumnDef[] = colEntries
          .filter((e) => e.enabled || e.role === "name")
          .map((e) => ({
            role: e.role,
            header: e.header.trim().toUpperCase() || e.role.toUpperCase()
          }));

        void saveCustomLotoFormat(
          {
            id: mode === "edit" ? source?.id : undefined,
            name: cleanName,
            layoutMode,
            panelGroupLabel: source?.panelGroupLabel ?? "PANEL",
            manufacturers: Array.from(selectedMfrs),
            columns: activeCols
          },
          { setActiveForLinkedMfrs: setActive }
        ).then((saved) => {
          if (!saved) {
            showToast("COULD NOT SAVE FORMAT", "error");
            return;
          }
          handle.close();
          showToast(`SAVED FORMAT: ${saved.name}`, "success");
          onSaved();
        });
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(
        nameGroup,
        layoutGroup,
        colsCard,
        mfrCard,
        activeToggleRow,
        actions
      );
    }
  });
}
