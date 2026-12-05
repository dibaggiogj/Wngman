import type { AircraftLotoItem } from "@entities/aircraft/model";
import { getLotoConfig, getLotoTypeById } from "@entities/loto-config/store";
import {
  normalizeLotoDuplicateKey,
  parseSmartLotoPaste,
  type ParsedPasteCowlItem,
  type ParsedPasteLotoItem
} from "@features/loto-paste/loto-paste-parser";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export interface PasteLotoConfirmPayload {
  readonly lotoItems: readonly ParsedPasteLotoItem[];
  readonly cowlItems: readonly ParsedPasteCowlItem[];
  readonly noteItems: readonly string[];
}

export interface OpenPasteLotoModalOptions {
  readonly mode: "loto_status" | "task_builder";
  readonly fleet?: string;
  readonly existingLoto?: readonly Pick<AircraftLotoItem, "location" | "description">[];
  readonly onConfirm: (selected: PasteLotoConfirmPayload) => Promise<void> | void;
}

interface SelectableLotoRow {
  readonly item: ParsedPasteLotoItem;
  readonly alreadyPresent: boolean;
  checked: boolean;
}

interface SelectableCowlRow {
  readonly item: ParsedPasteCowlItem;
  checked: boolean;
}

interface SelectableNoteRow {
  readonly text: string;
  checked: boolean;
}

export function openPasteLotoModal(options: OpenPasteLotoModalOptions): void {
  const existingKeys = new Set(
    (options.existingLoto ?? []).map((x) =>
      normalizeLotoDuplicateKey(x.location, x.description)
    )
  );

  let lotoRows: SelectableLotoRow[] = [];
  let cowlRows: SelectableCowlRow[] = [];
  let noteRows: SelectableNoteRow[] = [];
  let showRestoreWarn = false;

  openCustomModal({
    title:
      options.mode === "task_builder"
        ? "PASTE AMM / TASK CARD → TASK BUILDER"
        : "PASTE AMM / TASK CARD → LOTO STATUS",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const topRow = document.createElement("div");
      topRow.className = "card-head-row";

      const hintEl = document.createElement("span");
      hintEl.className = "muted";
      hintEl.style.fontSize = "0.74rem";
      hintEl.style.fontWeight = "800";
      hintEl.textContent = "PASTE CIRCUIT BREAKER TABLES OR ISOLATION STEPS BELOW:";

      const clipBtn = document.createElement("button");
      clipBtn.type = "button";
      clipBtn.className = "btn-secondary btn-xs";
      clipBtn.id = "btn-paste-from-clipboard";
      clipBtn.textContent = "PASTE FROM CLIPBOARD";

      topRow.append(hintEl, clipBtn);

      const pasteArea = document.createElement("textarea");
      pasteArea.id = "paste-loto-textarea";
      pasteArea.rows = 5;
      pasteArea.placeholder =
        "P18-2\nB5  ENGINE 1 THRUST REVERSER (C00276)\nCONT\n(2) INSTALL SAFETY PIN SPL-1676...";
      pasteArea.autocomplete = "off";

      const restoreWarnBanner = document.createElement("div");
      restoreWarnBanner.className = "amber-warn-banner hidden";
      restoreWarnBanner.id = "paste-loto-restore-warning";
      restoreWarnBanner.textContent =
        "⚠ CLOSE / RESTORE TEXT DETECTED — VERIFY YOU ARE LOGGING OPEN ISOLATION ITEMS, NOT CLOSEOUT STEPS";

      const previewHost = document.createElement("div");
      previewHost.style.display = "flex";
      previewHost.style.flexDirection = "column";
      previewHost.style.gap = "10px";

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const applyBtn = document.createElement("button");
      applyBtn.type = "button";
      applyBtn.className = "btn-primary";
      applyBtn.id = "btn-confirm-paste-loto";
      applyBtn.disabled = true;
      applyBtn.textContent = "ADD SELECTED (0)";

      actions.append(cancelBtn, applyBtn);

      const syncApplyButton = (): void => {
        const count =
          lotoRows.filter((r) => r.checked).length +
          cowlRows.filter((r) => r.checked).length +
          noteRows.filter((r) => r.checked).length;
        applyBtn.disabled = count === 0;
        applyBtn.textContent = `ADD SELECTED (${count})`;
      };

      const renderPreview = (): void => {
        const showCompId = getLotoConfig().displayComponentId;
        restoreWarnBanner.classList.toggle("hidden", !showRestoreWarn);
        previewHost.innerHTML = "";

        if (
          lotoRows.length === 0 &&
          cowlRows.length === 0 &&
          noteRows.length === 0
        ) {
          const empty = document.createElement("div");
          empty.className = "empty-note";
          empty.textContent = pasteArea.value.trim()
            ? "NO CIRCUIT BREAKERS OR LOTO ITEMS DETECTED IN PASTED TEXT"
            : "PASTE TASK CARD OR AMM TEXT TO PREVIEW ITEMS AUTOMATICALLY";
          previewHost.appendChild(empty);
          syncApplyButton();
          return;
        }

        const cbGroup = lotoRows.filter((r) => r.item.category === "cb");
        const devGroup = lotoRows.filter((r) => r.item.category !== "cb");

        const appendLotoSection = (
          heading: string,
          rows: readonly SelectableLotoRow[]
        ): void => {
          if (rows.length === 0) return;
          const head = document.createElement("div");
          head.className = "loto-group-title";
          head.textContent = `${heading} (${rows.length})`;
          previewHost.appendChild(head);

          const stack = document.createElement("div");
          stack.className = "paste-loto-group-list";

          for (const row of rows) {
            const card = document.createElement("div");
            card.className = "paste-loto-row";

            const hit = document.createElement("label");
            hit.className = "check-hit-box";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = row.checked;
            cb.addEventListener("change", () => {
              row.checked = cb.checked;
              syncApplyButton();
            });
            hit.appendChild(cb);

            const body = document.createElement("div");
            body.className = "assign-row-body";

            const top = document.createElement("div");
            top.className = "assign-row-top";

            const title = document.createElement("span");
            title.className = "loto-card-title";
            title.textContent = `${row.item.location} — ${row.item.description}`;

            const badges = document.createElement("div");
            badges.className = "tail-match-badges";

            if (showCompId && row.item.componentId) {
              const compPill = document.createElement("span");
              compPill.className = "pill pill-amber";
              compPill.textContent = row.item.componentId;
              badges.appendChild(compPill);
            }

            if (row.alreadyPresent) {
              const dupPill = document.createElement("span");
              dupPill.className = "pill pill-red";
              dupPill.textContent = "ALREADY IN LOTO";
              badges.appendChild(dupPill);
            } else {
              const typePill = document.createElement("span");
              typePill.className = "pill";
              typePill.textContent = getLotoTypeById(row.item.type).label;
              badges.appendChild(typePill);
            }

            top.append(title, badges);
            body.appendChild(top);
            card.append(hit, body);
            stack.appendChild(card);
          }
          previewHost.appendChild(stack);
        };

        appendLotoSection("CIRCUIT BREAKERS", cbGroup);
        appendLotoSection("LOCKOUT / TAGOUT DEVICES", devGroup);

        if (options.mode === "task_builder" && cowlRows.length > 0) {
          const cowlHead = document.createElement("div");
          cowlHead.className = "loto-group-title";
          cowlHead.textContent = `COWLS / DOORS — OPTIONAL (${cowlRows.length})`;
          previewHost.appendChild(cowlHead);

          const stack = document.createElement("div");
          stack.className = "paste-loto-group-list";
          for (const cRow of cowlRows) {
            const card = document.createElement("div");
            card.className = "paste-loto-row";
            const hit = document.createElement("label");
            hit.className = "check-hit-box";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = cRow.checked;
            cb.addEventListener("change", () => {
              cRow.checked = cb.checked;
              syncApplyButton();
            });
            hit.appendChild(cb);

            const lbl = document.createElement("div");
            lbl.className = "loto-card-title";
            lbl.style.alignSelf = "center";
            lbl.textContent = cRow.item.label;
            card.append(hit, lbl);
            stack.appendChild(card);
          }
          previewHost.appendChild(stack);
        }

        if (options.mode === "task_builder" && noteRows.length > 0) {
          const noteHead = document.createElement("div");
          noteHead.className = "loto-group-title";
          noteHead.textContent = `NOTES — UNCONFIGURED PANELS (${noteRows.length})`;
          previewHost.appendChild(noteHead);

          const stack = document.createElement("div");
          stack.className = "paste-loto-group-list";
          for (const nRow of noteRows) {
            const card = document.createElement("div");
            card.className = "paste-loto-row";
            const hit = document.createElement("label");
            hit.className = "check-hit-box";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = nRow.checked;
            cb.addEventListener("change", () => {
              nRow.checked = cb.checked;
              syncApplyButton();
            });
            hit.appendChild(cb);

            const lbl = document.createElement("div");
            lbl.className = "loto-card-title";
            lbl.style.alignSelf = "center";
            lbl.textContent = nRow.text;
            card.append(hit, lbl);
            stack.appendChild(card);
          }
          previewHost.appendChild(stack);
        }

        syncApplyButton();
      };

      const runInstantParse = (): void => {
        const parsed = parseSmartLotoPaste(pasteArea.value, {
          mode: options.mode,
          fleet: options.fleet
        });
        showRestoreWarn = parsed.hasRestoreWarning;
        lotoRows = parsed.lotoItems.map((item) => {
          const dup = existingKeys.has(
            normalizeLotoDuplicateKey(item.location, item.description)
          );
          return {
            item,
            alreadyPresent: dup,
            checked: !dup
          };
        });
        cowlRows = parsed.cowlItems.map((item) => ({ item, checked: false }));
        noteRows = parsed.noteItems.map((text) => ({ text, checked: false }));
        renderPreview();
      };

      pasteArea.addEventListener("input", runInstantParse);

      clipBtn.addEventListener("click", () => {
        void (async () => {
          if (
            typeof navigator !== "undefined" &&
            navigator.clipboard &&
            typeof navigator.clipboard.readText === "function"
          ) {
            try {
              const clipText = await navigator.clipboard.readText();
              if (clipText && clipText.trim()) {
                pasteArea.value = clipText;
                runInstantParse();
                return;
              }
            } catch {
              // iPadOS standalone PWA may require native touch-paste inside focused textarea
            }
          }
          pasteArea.focus();
          showToast("TAP INSIDE THE BOX AND SELECT PASTE", "info");
        })();
      });

      applyBtn.addEventListener("click", () => {
        const payload: PasteLotoConfirmPayload = {
          lotoItems: lotoRows.filter((r) => r.checked).map((r) => r.item),
          cowlItems: cowlRows.filter((r) => r.checked).map((r) => r.item),
          noteItems: noteRows.filter((r) => r.checked).map((r) => r.text)
        };
        if (
          payload.lotoItems.length === 0 &&
          payload.cowlItems.length === 0 &&
          payload.noteItems.length === 0
        ) {
          return;
        }
        applyBtn.disabled = true;
        void Promise.resolve(options.onConfirm(payload)).then(() => {
          handle.close();
        });
      });

      bodyEl.append(topRow, pasteArea, restoreWarnBanner, previewHost, actions);
      renderPreview();
      setTimeout(() => {
        pasteArea.focus();
      }, 30);
    }
  });
}
