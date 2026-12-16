import { tagOptionalWorkTipBlock } from "@entities/profile/work-tips";
import {
  ensureCustomCalcsLoaded,
  getCustomCalcs,
  onCustomCalcsChange
} from "@entities/toolkit/custom-calcs";
import {
  ccSetHidden,
  makeCcBtn,
  makeCcDiv,
  makeCcEl,
  makeCcNd,
  makeCcRow,
  openCustomCalcEditorModal
} from "@features/toolkit/tools/custom-calc-editor";
import { openCustomCalcWorkspaceModal } from "@features/toolkit/tools/custom-calc-workspace";
import { emitAppEvent } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";
import type { ModalHandle } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export function mountCustomCalcTabPane(
  hostEl: HTMLElement,
  handle: ModalHandle
): () => void {
  hostEl.replaceChildren();

  const stack = makeCcDiv("cc-gs");
  const actionsRow = makeCcRow("tsw-actions-2 cc-tab-actions");
  actionsRow.append(
    makeCcBtn("btn-cc-new", "btn-primary cc-hb", "+ NEW", () =>
      openCustomCalcEditorModal()
    ),
    makeCcBtn("btn-cc-scan-qr", "btn-secondary cc-hb", "SCAN QR", () =>
      emitAppEvent("open_custom_calc_qr_scanner", {})
    )
  );

  const gridHost = makeCcDiv("cc-th");
  stack.append(actionsRow, gridHost);
  hostEl.appendChild(stack);

  let unsub: (() => void) | null = null;
  const renderTiles = (): void => {
    if (!hostEl.isConnected && unsub) {
      unsub();
      unsub = null;
      return;
    }
    gridHost.replaceChildren();
    const list = getCustomCalcs();
    if (!list.length) {
      const emptyBox = makeCcDiv("empty-note cc-em", "cc-empty-state");
      setTwoDisplayHeading(
        emptyBox,
        "NO CUSTOM EQUATIONS YET",
        "TAP + NEW OR SCAN QR TO ADD ONE",
        " \u2014 "
      );
      const cueEl = makeCcNd(
        "cc-tip-cue",
        "E.G. FUEL UPLIFT, STEP / GAP RATIO, OR TORQUE EXTENSION",
        "cc-empty-example-cue"
      );
      tagOptionalWorkTipBlock(cueEl);
      gridHost.append(emptyBox, cueEl);
      return;
    }

    const grid = makeCcDiv("tool-bag-grid cc-tg");
    for (const calc of list) {
      const tile = makeCcBtn(
        "",
        "tool-bag-tile cc-tile",
        "",
        () =>
          openCustomCalcWorkspaceModal(calc.id, (hidden) =>
            ccSetHidden(handle.overlayEl, hidden)
          ),
        `OPEN ${calc.name}`
      );
      tile.dataset.calcId = calc.id;
      const iconWrap = makeCcEl("span", "tool-bag-tile-icon");
      iconWrap.appendChild(createUiIcon(calc.icon));
      tile.append(
        iconWrap,
        makeCcEl("span", "tool-bag-tile-label", calc.name)
      );
      if (calc.mode === "solver") {
        tile.appendChild(makeCcEl("span", "tool-bag-overflow-tag", "SOLVER"));
      }
      grid.appendChild(tile);
    }
    gridHost.appendChild(grid);
  };

  unsub = onCustomCalcsChange(renderTiles);
  renderTiles();
  void ensureCustomCalcsLoaded().then(() => {
    if (hostEl.isConnected) renderTiles();
  });

  return () => {
    unsub?.();
    unsub = null;
  };
}
