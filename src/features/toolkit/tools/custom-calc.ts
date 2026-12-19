import { tagOptionalWorkTipBlock } from "@entities/profile/work-tips";
import {
  ensureCustomCalcsLoaded,
  getCustomCalcs,
  onCustomCalcsChange
} from "@entities/toolkit/custom-calcs";
import { mkBtn, mkEl, mkNd, mkRow, pairEls, setHidden } from "@features/toolkit/tool-shell";
import { openCustomCalcEditorModal } from "@features/toolkit/tools/custom-calc-editor";
import { openCustomCalcWorkspaceModal } from "@features/toolkit/tools/custom-calc-workspace";
import { emitAppEvent } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";
import type { ModalHandle } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export function mountCustomCalcTabPane(hostEl: HTMLElement, handle: ModalHandle): () => void {
  hostEl.replaceChildren();

  const actionsRow = mkRow(
    "tsw-actions-2 cc-tab-actions",
    mkBtn("btn-primary cc-hb", "+ NEW", () => openCustomCalcEditorModal(), "btn-cc-new"),
    mkBtn(
      "btn-secondary cc-hb",
      "SCAN QR",
      () => emitAppEvent("open_custom_calc_qr_scanner", {}),
      "btn-cc-scan-qr"
    )
  );

  const gridHost = mkEl("div", "cc-th");
  hostEl.appendChild(pairEls("cc-gs", actionsRow, gridHost));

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
      const emptyBox = mkEl("div", "empty-note cc-em", undefined, "cc-empty-state");
      setTwoDisplayHeading(
        emptyBox,
        "NO CUSTOM EQUATIONS YET",
        "TAP + NEW OR SCAN QR TO ADD ONE",
        " \u2014 "
      );
      const cueEl = mkNd(
        "cc-tip-cue",
        "E.G. FUEL UPLIFT, STEP / GAP RATIO, OR TORQUE EXTENSION",
        "cc-empty-example-cue"
      );
      tagOptionalWorkTipBlock(cueEl);
      gridHost.append(emptyBox, cueEl);
      return;
    }

    const grid = mkEl("div", "tool-bag-grid cc-tg");
    for (const calc of list) {
      const tile = mkBtn(
        "tool-bag-tile cc-tile",
        "",
        () =>
          openCustomCalcWorkspaceModal(calc.id, (hidden) => setHidden(handle.overlayEl, hidden)),
        undefined,
        `OPEN ${calc.name}`
      );
      tile.dataset.calcId = calc.id;
      const iconWrap = mkEl("span", "tool-bag-tile-icon");
      iconWrap.appendChild(createUiIcon(calc.icon));
      tile.append(iconWrap, mkEl("span", "tool-bag-tile-label", calc.name));
      if (calc.mode === "solver") {
        tile.appendChild(mkEl("span", "tool-bag-overflow-tag", "SOLVER"));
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
