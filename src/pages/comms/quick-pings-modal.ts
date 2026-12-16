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
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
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

  let triggerHeaderReset: (() => void) | null = null;
  const headerActions = createDomEl("div");
  const resetBtn = createDomBtn(
    "btn-secondary modal-head-util-btn",
    "RESET",
    () => {
      triggerHeaderReset?.();
    },
    "btn-qp-reset-defaults"
  );
  resetBtn.setAttribute("aria-label", "RESET QUICK-PINGS TO DEFAULTS");
  headerActions.appendChild(resetBtn);

  openCustomModal({
    id: "modal_edit_quick_pings",
    title: "EDIT QUICK-PINGS",
    size: "md",
    headerActionsEl: headerActions,
    closeOnBackdrop: false,
    closeOnEscape: false,
    onClose: () => {
      triggerHeaderReset = null;
    },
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

      const closeX =
        handle.boxEl.querySelector<HTMLButtonElement>(".modal-close-x");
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
        if (
          ev.key === "Escape" &&
          handle.overlayEl.isConnected &&
          !guardPromptOpen
        ) {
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

      const topToolbar = createDomEl("div", "qp-edit-toolbar");
      const countSpan = createDomEl("span", "qp-edit-count slashed-nums");
      const topBtns = createDomEl("div", "qp-edit-top-btns");

      const addBtn = createDomBtn(
        "btn-secondary qp-edit-add-btn",
        "+ ADD PING",
        undefined,
        "btn-qp-add-chip"
      );

      topBtns.appendChild(addBtn);
      topToolbar.append(countSpan, topBtns);

      const listHost = createDomEl("div", "qp-edit-list");

      const footer = createDomEl("div", "modal-actions qp-edit-footer");
      const cancelBtn = createDomBtn(
        "btn-secondary",
        "CANCEL",
        requestGuardedClose,
        "btn-qp-edit-cancel"
      );
      const saveBtn = createDomBtn(
        "btn-primary",
        "SAVE PINGS",
        undefined,
        "btn-qp-edit-save"
      );

      footer.append(cancelBtn, saveBtn);
      bodyEl.append(topToolbar, listHost, footer);

      const renderDraftRows = (): void => {
        countSpan.textContent = `${draft.length} / ${MAX_QUICK_PINGS} PINGS`;
        addBtn.disabled = draft.length >= MAX_QUICK_PINGS;
        listHost.innerHTML = "";

        draft.forEach((chip, idx) => {
          const row = createDomEl("div", `qp-edit-row qp-tone-${chip.color}`);
          row.dataset.qpIndex = String(idx);

          const topLine = createDomEl("div", "qp-edit-row-top");

          const input = createDomEl("input", "qp-edit-input");
          input.type = "text";
          input.maxLength = QUICK_PING_MAX_CHARS;
          input.placeholder = "E.G., CHOCKS IN";
          setNonLoginAutofillOff(input);
          input.value = chip.label;
          input.setAttribute("aria-label", `QUICK-PING ${idx + 1} LABEL`);
          input.addEventListener("input", () => {
            draft = draft.map((c, i) =>
              i === idx
                ? {
                    ...c,
                    label: input.value
                      .toUpperCase()
                      .slice(0, QUICK_PING_MAX_CHARS)
                  }
                : c
            );
          });
          input.addEventListener("blur", () => {
            const clean = sanitizeQuickPingLabel(input.value);
            if (clean) {
              input.value = clean;
              draft = draft.map((c, i) =>
                i === idx ? { ...c, label: clean } : c
              );
            }
          });

          const orderBtns = createDomEl("div", "qp-edit-order-btns");
          const makeMoveBtn = (
            dir: "up" | "down",
            atBoundary: boolean,
            swapIdx: number
          ): HTMLButtonElement => {
            const b = createDomBtn(
              `btn-secondary btn-icon-sq qp-move-${dir}`,
              undefined,
              atBoundary
                ? undefined
                : () => {
                    const next = [...draft];
                    const other = next[swapIdx]!;
                    next[swapIdx] = next[idx]!;
                    next[idx] = other;
                    draft = next;
                    renderDraftRows();
                  }
            );
            setButtonIcon(
              b,
              dir === "up" ? "chevronUp" : "chevronDown",
              `MOVE ${chip.label || "PING"} ${dir.toUpperCase()}`
            );
            if (atBoundary) {
              b.classList.add("is-boundary-hidden");
              b.setAttribute("aria-hidden", "true");
              b.tabIndex = -1;
            }
            return b;
          };

          const delBtn = createDomBtn(
            "loto-del-x qp-delete-btn",
            "✕",
            () => {
              if (draft.length <= MIN_QUICK_PINGS) return;
              draft = draft.filter((_, i) => i !== idx);
              renderDraftRows();
            },
            undefined,
            `DELETE ${chip.label || "PING"}`
          );
          delBtn.title = "DELETE PING";
          delBtn.disabled = draft.length <= MIN_QUICK_PINGS;

          orderBtns.append(
            makeMoveBtn("up", idx === 0, idx - 1),
            makeMoveBtn("down", idx === draft.length - 1, idx + 1),
            delBtn
          );
          topLine.append(input, orderBtns);

          const colorBar = createDomEl("div", "qp-color-pills");
          colorBar.setAttribute("role", "group");
          colorBar.setAttribute("aria-label", `QUICK-PING ${idx + 1} COLOR`);

          for (const color of QUICK_PING_COLORS) {
            const pill = createDomBtn(
              `qp-color-pill qp-pill-${color}${chip.color === color ? " active" : ""}`,
              undefined,
              () => {
                draft = draft.map((c, i) => (i === idx ? { ...c, color } : c));
                renderDraftRows();
              }
            );
            pill.setAttribute("aria-pressed", String(chip.color === color));
            setNonDanglingText(pill, COLOR_LABELS[color]);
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
          {
            id: makeId("qp"),
            label: `PING ${draft.length + 1}`,
            color: "neutral"
          }
        ];
        renderDraftRows();
        const inputs =
          listHost.querySelectorAll<HTMLInputElement>(".qp-edit-input");
        const last = inputs[inputs.length - 1];
        last?.focus();
        last?.select();
      });

      triggerHeaderReset = (): void => {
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
      };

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
        if (
          cleaned.length < MIN_QUICK_PINGS ||
          cleaned.length > MAX_QUICK_PINGS
        ) {
          showToast(
            `KEEP BETWEEN ${MIN_QUICK_PINGS} AND ${MAX_QUICK_PINGS} QUICK-PINGS`,
            "error"
          );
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
