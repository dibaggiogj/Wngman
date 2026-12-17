import {
  formatTimerDisplay,
  sortAircraftTimers,
  validateAndParseTimerInput
} from "@entities/aircraft/model";
import {
  addAircraftTimer,
  commitStagedAircraftTimerDelete,
  getAircraftById,
  restoreStagedAircraftTimer,
  stageAircraftTimerDelete
} from "@entities/aircraft/store";
import { subscribeAircraftTimerTicks } from "@entities/aircraft/timers-attribution";
import {
  requestLibraryTab,
  type ToolbarPartitionResult
} from "@entities/toolkit/store";
import {
  getToolRegistryEntry,
  openToolModal
} from "@features/toolkit/registry";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

export function openAircraftToolBagModal(
  partitionOrGetter: ToolbarPartitionResult | (() => ToolbarPartitionResult)
): void {
  let closeBag = (): void => {};
  let teardown = (): void => {};

  const cfgShortcutBtn = createDomBtn(
    "btn-secondary btn-icon-sq",
    undefined,
    () => {
      closeBag();
      requestLibraryTab("toolbox", { toolboxConfig: true });
      emitAppEvent("navigate", { page: "library" });
    },
    "btn-tool-bag-config"
  );
  setButtonIcon(cfgShortcutBtn, "gear", "CONFIGURE TOOL BOX");

  openCustomModal({
    id: "modal_ac_tool_bag",
    title: "TOOL BAG",
    size: "md",
    headerActionsEl: cfgShortcutBtn,
    closeOnBackdrop: true,
    onClose: () => teardown(),
    render: (bodyEl, handle) => {
      closeBag = handle.close;
      const renderBagBody = (): void => {
        if (!bodyEl.isConnected) return;
        const partition = typeof partitionOrGetter === "function" ? partitionOrGetter() : partitionOrGetter;
        bodyEl.replaceChildren();

        const hintSpan = createDomEl("span", "tool-bag-top-hint");
        setNonDanglingText(
          hintSpan,
          partition.overflowBarIds.length > 0
            ? "INCLUDES OVERFLOW BAR TOOLS FOR THIS SCREEN WIDTH"
            : "QUICK-ACCESS BAG & OVERFLOW BAR TOOLS"
        );
        const topRow = createDomEl("div", "tool-bag-top-bar");
        topRow.appendChild(hintSpan);
        bodyEl.appendChild(topRow);

        if (partition.bagModalEntries.length === 0) {
          const emptyBox = createDomEl("div", "tool-bag-empty-box");
          const emptyTitle = createDomEl("div", "tool-bag-empty-title");
          setNonDanglingText(emptyTitle, "NO TOOLS IN YOUR BAG YET");
          const emptySub = createDomEl("div", "tool-bag-empty-sub");
          setNonDanglingText(emptySub, "CONFIGURE YOUR TOOL BAR & TOOL BAG IN LIBRARY → TOOL BOX");
          emptyBox.append(
            emptyTitle,
            emptySub,
            createDomBtn("btn-primary", "OPEN TOOL BOX", () => {
              handle.close();
              requestLibraryTab("toolbox", { toolboxConfig: false });
              emitAppEvent("navigate", { page: "library" });
            }, "btn-tool-bag-open-toolbox")
          );
          bodyEl.appendChild(emptyBox);
          return;
        }

        const grid = createDomEl("div", "tool-bag-grid");
        for (const item of partition.bagModalEntries) {
          const entry = getToolRegistryEntry(item.id);
          if (!entry) continue;
          const tile = createDomBtn("tool-bag-tile", undefined, () => {
            handle.close();
            void openToolModal(entry.id);
          }, undefined, `OPEN ${entry.label}`);
          tile.dataset.toolId = entry.id;
          tile.dataset.toolSource = item.source;
          const iconSpan = createDomEl("span", "tool-bag-tile-icon");
          iconSpan.appendChild(createUiIcon(entry.icon));
          tile.append(iconSpan, createDomEl("span", "tool-bag-tile-label", entry.label));
          if (item.source === "bar-overflow" && item.barRank !== undefined) {
            tile.appendChild(createDomEl("span", "tool-bag-overflow-tag", `BAR #${item.barRank}`));
          }
          grid.appendChild(tile);
        }
        bodyEl.appendChild(grid);
      };

      renderBagBody();
      window.addEventListener("resize", renderBagBody);
      const unsubLib = onAppEvent("library_changed", renderBagBody);
      teardown = () => {
        window.removeEventListener("resize", renderBagBody);
        unsubLib();
      };
    }
  });
}

export function openAircraftTimersModal(aircraftId: string): void {
  if (!getAircraftById(aircraftId)) return;

  let unsubAc: (() => void) | null = null;
  let unsubTick: (() => void) | null = null;

  openCustomModal({
    id: "modal_ac_timers",
    title: "TIMERS",
    ariaLabel: "TIMERS",
    size: "md",
    closeOnBackdrop: true,
    closeOnEscape: true,
    onClose: () => {
      unsubAc?.();
      unsubAc = null;
      unsubTick?.();
      unsubTick = null;
    },
    render: (bodyEl, handle) => {
      const stack = createDomEl("div", "timers-modal-stack");

      // 1. Compact Single Add Row: [HH] : [MM] [DESCRIPTION...] [+] (G-10 / WT-4)
      const addRow = createDomEl("div", "timer-add-row");
      addRow.dataset.singleRow = "true";

      const addBtn = createDomBtn(
        "btn-primary btn-icon-sq timer-add-btn",
        undefined,
        undefined,
        "btn-timer-add"
      );
      setButtonIcon(addBtn, "plus", "ADD TIMER");

      const makeHmInput = (
        id: string,
        placeholder: string,
        aria: string
      ): HTMLInputElement => {
        const inp = createDomEl("input", "timer-hm-input slashed-nums", undefined, id);
        inp.type = "text";
        inp.inputMode = "numeric";
        inp.setAttribute("pattern", "[0-9]*");
        inp.maxLength = 2;
        inp.placeholder = placeholder;
        setNonLoginAutofillOff(inp);
        inp.setAttribute("aria-label", aria);
        inp.addEventListener("input", () => {
          const cleaned = inp.value.replace(/\D+/g, "").slice(0, 2);
          if (inp.value !== cleaned) inp.value = cleaned;
        });
        return inp;
      };

      const hhInput = makeHmInput("timer-input-hh", "HH", "TIMER HOURS");
      const sepSpan = createDomEl("span", "timer-hm-sep", ":");
      sepSpan.setAttribute("aria-hidden", "true");
      const mmInput = makeHmInput("timer-input-mm", "MM", "TIMER MINUTES");

      const descInput = createDomEl(
        "input",
        "timer-desc-input",
        undefined,
        "timer-input-desc"
      );
      descInput.type = "text";
      descInput.maxLength = 40;
      descInput.placeholder = "E.G. B-2 SEALANT CURE";
      setNonLoginAutofillOff(descInput);
      descInput.setAttribute("aria-label", "TIMER DESCRIPTION");

      addRow.append(hhInput, sepSpan, mmInput, descInput, addBtn);

      const listEl = createDomEl(
        "div",
        "timers-active-list",
        undefined,
        "timers-active-list"
      );

      const actionsEl = createDomEl("div", "modal-actions");
      actionsEl.appendChild(
        createDomBtn(
          "btn-secondary",
          "CLOSE",
          handle.close,
          "btn-timers-modal-close"
        )
      );

      stack.append(addRow, listEl, actionsEl);
      bodyEl.appendChild(stack);

      const boundRowMap = new Map<
        string,
        {
          endsAt: number;
          readonly rowEl: HTMLDivElement;
          readonly labelEl: HTMLSpanElement;
          readonly timeEl: HTMLSpanElement;
        }
      >();

      const renderRows = (nowMs = Date.now()): void => {
        const ac = getAircraftById(aircraftId);
        if (!ac) {
          handle.close();
          return;
        }

        const sorted = sortAircraftTimers(ac.timers);
        addBtn.classList.toggle(
          "is-at-cap",
          sorted.length >= LIMITS.MAX_AIRCRAFT_TIMERS
        );

        if (sorted.length === 0) {
          boundRowMap.clear();
          listEl.innerHTML = "";
          const empty = createDomEl("div", "empty-note");
          setNonDanglingText(empty, `NO ACTIVE TIMERS FOR ${ac.tail}`);
          listEl.appendChild(empty);
          return;
        }

        listEl.querySelector(".empty-note")?.remove();
        const activeIds = new Set(sorted.map((t) => t.id));
        for (const [id, ref] of boundRowMap.entries()) {
          if (!activeIds.has(id)) {
            ref.rowEl.remove();
            boundRowMap.delete(id);
          }
        }

        for (const timer of sorted) {
          const disp = formatTimerDisplay(timer.endsAt, nowMs);
          const existing = boundRowMap.get(timer.id);
          if (existing) {
            existing.endsAt = timer.endsAt;
            if (existing.labelEl.textContent !== timer.label) {
              existing.labelEl.textContent = timer.label;
              existing.labelEl.title = timer.label;
            }
            if (existing.timeEl.textContent !== disp.text) {
              existing.timeEl.textContent = disp.text;
            }
            existing.rowEl.classList.toggle("is-overdue", disp.isOverdue);
            listEl.appendChild(existing.rowEl);
            continue;
          }

          const rowEl = createDomEl(
            "div",
            disp.isOverdue ? "timer-row is-overdue" : "timer-row"
          );
          rowEl.dataset.timerId = timer.id;

          const labelEl = createDomEl("span", "timer-row-label", timer.label);
          labelEl.title = timer.label;

          const connectorEl = createDomEl("span", "timer-row-connector");
          connectorEl.setAttribute("aria-hidden", "true");

          const timeEl = createDomEl(
            "span",
            "timer-row-time slashed-nums",
            disp.text
          );

          const delBtn = createDomBtn(
            "timer-del-x",
            "✕",
            () => {
              void (async () => {
                const staged = await stageAircraftTimerDelete(
                  aircraftId,
                  timer.id
                );
                if (!staged) return;
                showGlobalUndoToast({
                  actionLabel: "REMOVING",
                  itemTitle: staged.timer.label,
                  originTailId: aircraftId,
                  onCommit: async () => {
                    await commitStagedAircraftTimerDelete(
                      aircraftId,
                      staged.turnId,
                      staged.tail,
                      staged.timer.id
                    );
                  },
                  onUndo: async () => {
                    await restoreStagedAircraftTimer(
                      aircraftId,
                      staged.turnId,
                      staged.tail,
                      staged.timer
                    );
                  }
                });
              })();
            },
            undefined,
            `REMOVE ${timer.label} TIMER`
          );
          delBtn.title = `REMOVE ${timer.label}`;

          rowEl.append(labelEl, connectorEl, timeEl, delBtn);
          listEl.appendChild(rowEl);
          boundRowMap.set(timer.id, {
            endsAt: timer.endsAt,
            rowEl,
            labelEl,
            timeEl
          });
        }
      };

      const updateRowTimesInPlace = (nowMs: number): void => {
        for (const ref of boundRowMap.values()) {
          const disp = formatTimerDisplay(ref.endsAt, nowMs);
          if (ref.timeEl.textContent !== disp.text) {
            ref.timeEl.textContent = disp.text;
          }
          ref.rowEl.classList.toggle("is-overdue", disp.isOverdue);
        }
      };

      let addChain: Promise<void> = Promise.resolve();

      const handleAddSubmit = (): void => {
        const ac = getAircraftById(aircraftId);
        if (!ac) return;
        const hhRaw = hhInput.value;
        const mmRaw = mmInput.value;
        const descRaw = descInput.value;
        const check = validateAndParseTimerInput(
          hhRaw,
          mmRaw,
          descRaw,
          ac.timers
        );
        if (!check.ok) {
          showToast(check.error, "info");
          return;
        }
        hhInput.value = "";
        mmInput.value = "";
        descInput.value = "";
        addChain = addChain.then(async () => {
          const res = await addAircraftTimer(aircraftId, {
            hhRaw,
            mmRaw,
            descRaw
          });
          if (!res.ok) showToast(res.error, "info");
        });
      };

      addBtn.addEventListener("click", handleAddSubmit);
      for (const inp of [hhInput, mmInput, descInput]) {
        inp.addEventListener("keydown", (ev: KeyboardEvent) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            handleAddSubmit();
          }
        });
      }

      unsubAc = onAppEvent("aircraft_changed", () => {
        renderRows(Date.now());
      });
      unsubTick = subscribeAircraftTimerTicks((nowMs) => {
        updateRowTimesInPlace(nowMs);
      });

      renderRows(Date.now());
    }
  });
}
