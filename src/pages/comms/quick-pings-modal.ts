import {
  createDefaultQuickPings,
  getQuickPings,
  MAX_QUICK_PINGS,
  MIN_QUICK_PINGS,
  QUICK_PING_COLORS,
  QUICK_PING_MAX_CHARS,
  sanitizeQuickPingLabel,
  saveQuickPings,
  type QuickPingChip,
  type QuickPingColor
} from "@entities/profile/quick-pings";
import { makeId } from "@shared/lib/format";
import { setButtonIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const COLOR_LABELS: Readonly<Record<QuickPingColor, string>> = {
  neutral: "NEUTRAL",
  green: "GREEN",
  amber: "AMBER",
  red: "RED"
};

function serializeDraft(list: readonly QuickPingChip[]): string {
  return JSON.stringify(
    list.map((c) => ({
      id: c.id,
      label: sanitizeQuickPingLabel(c.label),
      color: c.color
    }))
  );
}

export function openEditQuickPingsModal(): void {
  const baseline = getQuickPings().map((c) => ({ ...c }));
  let draft: QuickPingChip[] = baseline.map((c) => ({ ...c }));
  const baselineSig = serializeDraft(baseline);
  let allowDirectClose = false;
  let guardPromptOpen = false;

  const isDirty = (): boolean => serializeDraft(draft) !== baselineSig;

  openCustomModal({
    id: "modal_edit_quick_pings",
    title: "EDIT QUICK-PINGS",
    size: "md",
    closeOnBackdrop: false,
    closeOnEscape: false,
    render: (bodyEl, handle) => {
      const requestGuardedClose = (): void => {
        if (allowDirectClose || !isDirty()) {
          allowDirectClose = true;
          handle.close();
          return;
        }
        if (guardPromptOpen) return;
        guardPromptOpen = true;
        void openConfirmModal({
          title: "DISCARD UNSAVED QUICK-PINGS",
          message: "DISCARD UNSAVED QUICK-PING CHANGES?",
          cancelLabel: "CANCEL",
          confirmLabel: "DISCARD CHANGES",
          tone: "danger",
          closeOnBackdrop: false
        }).then((discard) => {
          guardPromptOpen = false;
          if (discard) {
            allowDirectClose = true;
            handle.close();
          }
        });
      };

      // Wire header ✕, backdrop tap, and Escape through Class 2B unsaved-edits guard
      const closeX = handle.boxEl.querySelector<HTMLButtonElement>(".modal-close-x");
      if (closeX) {
        const guardedX = closeX.cloneNode(true) as HTMLButtonElement;
        guardedX.addEventListener("click", requestGuardedClose);
        closeX.replaceWith(guardedX);
      }

      handle.overlayEl.addEventListener("click", (ev: MouseEvent) => {
        if (ev.target === handle.overlayEl && !isDirty()) {
          allowDirectClose = true;
          cleanupAndClose();
        }
      });

      const onKeyDown = (ev: KeyboardEvent): void => {
        if (ev.key === "Escape" && handle.overlayEl.isConnected && !guardPromptOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          requestGuardedClose();
        }
      };
      window.addEventListener("keydown", onKeyDown, true);
      const origClose = handle.close;
      const cleanupAndClose = (): void => {
        window.removeEventListener("keydown", onKeyDown, true);
        origClose();
      };

      const topToolbar = document.createElement("div");
      topToolbar.className = "qp-edit-toolbar";

      const countSpan = document.createElement("span");
      countSpan.className = "qp-edit-count slashed-nums";

      const topBtns = document.createElement("div");
      topBtns.className = "qp-edit-top-btns";

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "btn-secondary qp-edit-add-btn";
      addBtn.id = "btn-qp-add-chip";
      addBtn.textContent = "+ ADD PING";

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "btn-secondary qp-edit-reset-btn";
      resetBtn.id = "btn-qp-reset-defaults";
      resetBtn.textContent = "RESET DEFAULTS";

      topBtns.appendChild(addBtn);
      topToolbar.append(countSpan, topBtns);

      const listHost = document.createElement("div");
      listHost.className = "qp-edit-list";

      const resetRow = document.createElement("div");
      resetRow.className = "loto-cfg-bottom-util";
      resetRow.appendChild(resetBtn);
      resetBtn.className = "btn-secondary btn-full qp-edit-reset-btn";

      const footer = document.createElement("div");
      footer.className = "modal-actions qp-edit-footer";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.id = "btn-qp-edit-cancel";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", requestGuardedClose);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.id = "btn-qp-edit-save";
      saveBtn.textContent = "SAVE PINGS";

      footer.append(cancelBtn, saveBtn);
      bodyEl.append(topToolbar, listHost, resetRow, footer);

      const renderDraftRows = (): void => {
        countSpan.textContent = `${draft.length} / ${MAX_QUICK_PINGS} PINGS`;
        addBtn.disabled = draft.length >= MAX_QUICK_PINGS;
        listHost.innerHTML = "";

        draft.forEach((chip, idx) => {
          const row = document.createElement("div");
          row.className = `qp-edit-row qp-tone-${chip.color}`;
          row.dataset.qpIndex = String(idx);

          const topLine = document.createElement("div");
          topLine.className = "qp-edit-row-top";

          const input = document.createElement("input");
          input.type = "text";
          input.className = "qp-edit-input";
          input.maxLength = QUICK_PING_MAX_CHARS;
          input.placeholder = "PING LABEL (MAX 18)";
          input.value = chip.label;
          input.setAttribute("aria-label", `QUICK-PING ${idx + 1} LABEL`);
          input.addEventListener("input", () => {
            draft = draft.map((c, i) =>
              i === idx ? { ...c, label: input.value.toUpperCase().slice(0, QUICK_PING_MAX_CHARS) } : c
            );
          });
          input.addEventListener("blur", () => {
            const clean = sanitizeQuickPingLabel(input.value);
            if (clean) {
              input.value = clean;
              draft = draft.map((c, i) => (i === idx ? { ...c, label: clean } : c));
            }
          });

          const orderBtns = document.createElement("div");
          orderBtns.className = "qp-edit-order-btns";

          // Standard #4 line-art chevrons with fixed-width boundary hiding
          const upBtn = document.createElement("button");
          upBtn.type = "button";
          upBtn.className = "btn-secondary btn-icon-sq qp-move-up";
          setButtonIcon(upBtn, "chevronUp", `MOVE ${chip.label || "PING"} UP`);
          if (idx === 0) {
            upBtn.classList.add("is-boundary-hidden");
            upBtn.setAttribute("aria-hidden", "true");
            upBtn.tabIndex = -1;
          } else {
            upBtn.addEventListener("click", () => {
              const next = [...draft];
              const prev = next[idx - 1]!;
              next[idx - 1] = next[idx]!;
              next[idx] = prev;
              draft = next;
              renderDraftRows();
            });
          }

          const downBtn = document.createElement("button");
          downBtn.type = "button";
          downBtn.className = "btn-secondary btn-icon-sq qp-move-down";
          setButtonIcon(downBtn, "chevronDown", `MOVE ${chip.label || "PING"} DOWN`);
          if (idx === draft.length - 1) {
            downBtn.classList.add("is-boundary-hidden");
            downBtn.setAttribute("aria-hidden", "true");
            downBtn.tabIndex = -1;
          } else {
            downBtn.addEventListener("click", () => {
              const next = [...draft];
              const after = next[idx + 1]!;
              next[idx + 1] = next[idx]!;
              next[idx] = after;
              draft = next;
              renderDraftRows();
            });
          }

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "loto-del-x qp-delete-btn";
          delBtn.textContent = "✕";
          delBtn.setAttribute("aria-label", `DELETE ${chip.label || "PING"}`);
          delBtn.title = "DELETE PING";
          delBtn.disabled = draft.length <= MIN_QUICK_PINGS;
          delBtn.addEventListener("click", () => {
            if (draft.length <= MIN_QUICK_PINGS) return;
            draft = draft.filter((_, i) => i !== idx);
            renderDraftRows();
          });

          orderBtns.append(upBtn, downBtn, delBtn);
          topLine.append(input, orderBtns);

          const colorBar = document.createElement("div");
          colorBar.className = "qp-color-pills";
          colorBar.setAttribute("role", "group");
          colorBar.setAttribute("aria-label", `QUICK-PING ${idx + 1} COLOR`);

          for (const color of QUICK_PING_COLORS) {
            const pill = document.createElement("button");
            pill.type = "button";
            pill.className = `qp-color-pill qp-pill-${color}${chip.color === color ? " active" : ""}`;
            pill.setAttribute("aria-pressed", String(chip.color === color));
            setNonDanglingText(pill, COLOR_LABELS[color]);
            pill.addEventListener("click", () => {
              draft = draft.map((c, i) => (i === idx ? { ...c, color } : c));
              renderDraftRows();
            });
            colorBar.appendChild(pill);
          }

          row.append(topLine, colorBar);
          listHost.appendChild(row);
        });
      };

      addBtn.addEventListener("click", () => {
        if (draft.length >= MAX_QUICK_PINGS) return;
        draft = [
          ...draft,
          { id: makeId("qp"), label: `PING ${draft.length + 1}`, color: "neutral" }
        ];
        renderDraftRows();
        const inputs = listHost.querySelectorAll<HTMLInputElement>(".qp-edit-input");
        const last = inputs[inputs.length - 1];
        last?.focus();
        last?.select();
      });

      resetBtn.addEventListener("click", () => {
        void openConfirmModal({
          title: "RESET QUICK-PINGS",
          message: "RESET QUICK-PINGS TO THE 7 STARTER DEFAULTS?",
          cancelLabel: "CANCEL",
          confirmLabel: "RESET PINGS",
          tone: "danger",
          closeOnBackdrop: false
        }).then((confirmed) => {
          if (!confirmed) return;
          draft = createDefaultQuickPings();
          renderDraftRows();
          showToast("STARTER QUICK-PINGS RESTORED — TAP SAVE PINGS", "info");
        });
      });

      saveBtn.addEventListener("click", () => {
        const cleaned: QuickPingChip[] = [];
        for (const item of draft) {
          const cleanLbl = sanitizeQuickPingLabel(item.label);
          if (!cleanLbl) {
            showToast("ENTER A LABEL (1–18 CHARS) FOR EVERY PING", "error");
            return;
          }
          cleaned.push({ id: item.id, label: cleanLbl, color: item.color });
        }
        if (cleaned.length < MIN_QUICK_PINGS || cleaned.length > MAX_QUICK_PINGS) {
          showToast(`KEEP BETWEEN ${MIN_QUICK_PINGS} AND ${MAX_QUICK_PINGS} QUICK-PINGS`, "error");
          return;
        }
        void saveQuickPings(cleaned).then(() => {
          allowDirectClose = true;
          cleanupAndClose();
          showToast("QUICK-PINGS SAVED", "success");
        });
      });

      renderDraftRows();
    }
  });
}
