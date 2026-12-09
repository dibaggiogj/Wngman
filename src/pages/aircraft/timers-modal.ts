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
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

export function openAircraftToolBagModal(
  partition: ToolbarPartitionResult
): void {
  openCustomModal({
    id: "modal_ac_tool_bag",
    title: "TOOL BAG",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const topRow = document.createElement("div");
      topRow.className = "tool-bag-top-bar";
      topRow.dataset.singleRow = "true";

      const hintSpan = document.createElement("span");
      hintSpan.className = "tool-bag-top-hint";
      setNonDanglingText(
        hintSpan,
        partition.overflowBarIds.length > 0
          ? "INCLUDES OVERFLOW BAR TOOLS FOR THIS SCREEN WIDTH"
          : "QUICK-ACCESS BAG & OVERFLOW BAR TOOLS"
      );

      const cfgShortcutBtn = document.createElement("button");
      cfgShortcutBtn.type = "button";
      cfgShortcutBtn.id = "btn-tool-bag-config";
      cfgShortcutBtn.className = "btn-secondary btn-icon-sq";
      setButtonIcon(cfgShortcutBtn, "gear", "CONFIGURE TOOL BOX");
      cfgShortcutBtn.addEventListener("click", () => {
        handle.close();
        requestLibraryTab("toolbox", { toolboxConfig: true });
        emitAppEvent("navigate", { page: "library" });
      });

      topRow.append(hintSpan, cfgShortcutBtn);
      bodyEl.appendChild(topRow);

      if (partition.bagModalEntries.length === 0) {
        const emptyBox = document.createElement("div");
        emptyBox.className = "tool-bag-empty-box";

        const emptyTitle = document.createElement("div");
        emptyTitle.className = "tool-bag-empty-title";
        setNonDanglingText(emptyTitle, "NO TOOLS IN YOUR BAG YET");

        const emptySub = document.createElement("div");
        emptySub.className = "tool-bag-empty-sub";
        setNonDanglingText(
          emptySub,
          "CONFIGURE YOUR TOOL BAR & TOOL BAG IN LIBRARY → TOOL BOX"
        );

        const openBoxBtn = document.createElement("button");
        openBoxBtn.type = "button";
        openBoxBtn.id = "btn-tool-bag-open-toolbox";
        openBoxBtn.className = "btn-primary";
        openBoxBtn.textContent = "OPEN TOOL BOX";
        openBoxBtn.addEventListener("click", () => {
          handle.close();
          requestLibraryTab("toolbox", { toolboxConfig: false });
          emitAppEvent("navigate", { page: "library" });
        });

        emptyBox.append(emptyTitle, emptySub, openBoxBtn);
        bodyEl.appendChild(emptyBox);
        return;
      }

      const grid = document.createElement("div");
      grid.className = "tool-bag-grid";

      for (const item of partition.bagModalEntries) {
        const entry = getToolRegistryEntry(item.id);
        if (!entry) continue;

        const tile = document.createElement("button");
        tile.type = "button";
        tile.className = "tool-bag-tile";
        tile.dataset.toolId = entry.id;
        tile.dataset.toolSource = item.source;
        tile.setAttribute("aria-label", `OPEN ${entry.label}`);

        const iconSpan = document.createElement("span");
        iconSpan.className = "tool-bag-tile-icon";
        iconSpan.appendChild(createUiIcon(entry.icon));
        tile.appendChild(iconSpan);

        const labelSpan = document.createElement("span");
        labelSpan.className = "tool-bag-tile-label";
        labelSpan.textContent = entry.label;
        tile.appendChild(labelSpan);

        if (item.source === "bar-overflow" && item.barRank !== undefined) {
          const badge = document.createElement("span");
          badge.className = "pill pill-amber tool-bag-overflow-tag";
          badge.textContent = `BAR #${item.barRank}`;
          tile.appendChild(badge);
        }

        tile.addEventListener("click", () => {
          handle.close();
          void openToolModal(entry.id);
        });

        grid.appendChild(tile);
      }

      bodyEl.appendChild(grid);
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
      const stack = document.createElement("div");
      stack.className = "timers-modal-stack";

      // 1. Compact Single Add Row: [+] [HH] : [MM] [DESCRIPTION...]
      const addRow = document.createElement("div");
      addRow.className = "timer-add-row";
      addRow.dataset.singleRow = "true";

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.id = "btn-timer-add";
      addBtn.className = "btn-primary btn-icon-sq timer-add-btn";
      setButtonIcon(addBtn, "plus", "ADD TIMER");

      const hhInput = document.createElement("input");
      hhInput.type = "text";
      hhInput.id = "timer-input-hh";
      hhInput.className = "timer-hm-input slashed-nums";
      hhInput.inputMode = "numeric";
      hhInput.setAttribute("pattern", "[0-9]*");
      hhInput.maxLength = 2;
      hhInput.placeholder = "HH";
      hhInput.autocomplete = "off";
      hhInput.setAttribute("aria-label", "TIMER HOURS");

      const sepSpan = document.createElement("span");
      sepSpan.className = "timer-hm-sep";
      sepSpan.textContent = ":";
      sepSpan.setAttribute("aria-hidden", "true");

      const mmInput = document.createElement("input");
      mmInput.type = "text";
      mmInput.id = "timer-input-mm";
      mmInput.className = "timer-hm-input slashed-nums";
      mmInput.inputMode = "numeric";
      mmInput.setAttribute("pattern", "[0-9]*");
      mmInput.maxLength = 2;
      mmInput.placeholder = "MM";
      mmInput.autocomplete = "off";
      mmInput.setAttribute("aria-label", "TIMER MINUTES");

      const descInput = document.createElement("input");
      descInput.type = "text";
      descInput.id = "timer-input-desc";
      descInput.className = "timer-desc-input";
      descInput.maxLength = 40;
      descInput.placeholder = "DESCRIPTION...";
      descInput.autocomplete = "off";
      descInput.setAttribute("aria-label", "TIMER DESCRIPTION");

      const enforceDigits2 = (inp: HTMLInputElement): void => {
        const cleaned = inp.value.replace(/\D+/g, "").slice(0, 2);
        if (inp.value !== cleaned) {
          inp.value = cleaned;
        }
      };

      hhInput.addEventListener("input", () => enforceDigits2(hhInput));
      mmInput.addEventListener("input", () => enforceDigits2(mmInput));

      addRow.append(addBtn, hhInput, sepSpan, mmInput, descInput);

      // 2. Active Timer Rows Host (up to 5, sorted soonest-expiring / most-overdue first)
      const listEl = document.createElement("div");
      listEl.className = "timers-active-list";
      listEl.id = "timers-active-list";

      // 3. Explicit CLOSE Footer Action
      const actionsEl = document.createElement("div");
      actionsEl.className = "modal-actions";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.id = "btn-timers-modal-close";
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      actionsEl.appendChild(closeBtn);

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

      const syncCapButtonVisual = (count: number): void => {
        const atCap = count >= LIMITS.MAX_AIRCRAFT_TIMERS;
        addBtn.classList.toggle("is-at-cap", atCap);
      };

      const renderRows = (nowMs = Date.now()): void => {
        const ac = getAircraftById(aircraftId);
        if (!ac) {
          handle.close();
          return;
        }

        const sorted = sortAircraftTimers(ac.timers);
        syncCapButtonVisual(sorted.length);

        if (sorted.length === 0) {
          boundRowMap.clear();
          listEl.innerHTML = "";
          const empty = document.createElement("div");
          empty.className = "empty-note";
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

          const rowEl = document.createElement("div");
          rowEl.className = disp.isOverdue ? "timer-row is-overdue" : "timer-row";
          rowEl.dataset.timerId = timer.id;

          const labelEl = document.createElement("span");
          labelEl.className = "timer-row-label";
          labelEl.textContent = timer.label;
          labelEl.title = timer.label;

          const connectorEl = document.createElement("span");
          connectorEl.className = "timer-row-connector";
          connectorEl.setAttribute("aria-hidden", "true");

          const timeEl = document.createElement("span");
          timeEl.className = "timer-row-time slashed-nums";
          timeEl.textContent = disp.text;

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "timer-del-x";
          delBtn.textContent = "✕";
          delBtn.title = `REMOVE ${timer.label}`;
          delBtn.setAttribute("aria-label", `REMOVE ${timer.label} TIMER`);
          delBtn.addEventListener("click", () => {
            void (async () => {
              const staged = await stageAircraftTimerDelete(aircraftId, timer.id);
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
          });

          rowEl.append(labelEl, connectorEl, timeEl, delBtn);
          listEl.appendChild(rowEl);
          boundRowMap.set(timer.id, { endsAt: timer.endsAt, rowEl, labelEl, timeEl });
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
          if (!res.ok) {
            showToast(res.error, "info");
          }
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
