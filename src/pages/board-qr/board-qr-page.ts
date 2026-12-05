import { isProfileUnlocked } from "@entities/profile/store";
import {
  buildAssignmentNoteLines,
  encodeAssignmentBoardQrs,
  encodeTailCardQr,
  parseBoardSpreadsheet,
  parseHangarCardsInput,
  type AssignmentRow,
  type BoardColumnRole
} from "@features/qr-sync/assignment-qr";
import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import {
  copyQrCanvasToClipboard,
  downloadQrCanvasAsPng,
  printQrSheetEntries,
  type PrintableQrEntry
} from "@pages/board-qr/board-qr-helpers";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { showToast } from "@shared/ui/toast-modal";

type GeneratorMode = "board" | "hangar";

const COLUMN_ROLE_OPTIONS: readonly { readonly value: BoardColumnRole; readonly label: string }[] = [
  { value: "ac", label: "A/C • TAIL / NOSE" },
  { value: "check", label: "CHECK TYPE" },
  { value: "gate", label: "GATE / STAND" },
  { value: "ron", label: "BAY / RON / HGR" },
  { value: "eta", label: "TIME IN / ETA" },
  { value: "mechanics", label: "MECHANICS" },
  { value: "items", label: "MEL / SPECIAL / TASKS" },
  { value: "req", label: "REQ / PARTS" },
  { value: "ignore", label: "IGNORE COLUMN" }
];

export function mountBoardQrPage(container: HTMLElement): void {
  container.innerHTML = "";

  // Strictly volatile RAM state — NEVER persisted to IndexedDB, localStorage, or OPFS
  let mode: GeneratorMode = "board";
  let rawBoardText = "";
  let rawHangarText = "";
  let colOverrides: Record<number, BoardColumnRole> = {};
  let activePartIdx = 0;
  let volatileBatchId = "";

  const header = document.createElement("div");
  header.className = "page-header";

  const titleEl = document.createElement("h1");
  titleEl.textContent = "ASSIGNMENT QR GENERATOR";

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-danger";
  clearBtn.id = "btn-board-qr-clear";
  clearBtn.textContent = "CLEAR BOARD";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.id = "btn-board-qr-back";
  backBtn.textContent = "← BACK";

  headerActions.append(clearBtn, backBtn);
  header.append(titleEl, headerActions);

  const zeroTraceBanner = document.createElement("div");
  zeroTraceBanner.className = "board-qr-zero-banner";
  zeroTraceBanner.textContent =
    "100% OFFLINE • RAM-ONLY ZERO-TRACE TOOL — PASTED SHIFT DATA IS NEVER SAVED OR TRANSMITTED";

  const modeTabs = document.createElement("div");
  modeTabs.className = "mode-tabs";

  const fullBoardTabBtn = document.createElement("button");
  fullBoardTabBtn.type = "button";
  fullBoardTabBtn.className = "mode-tab-btn active";
  fullBoardTabBtn.id = "btn-mode-full-board";
  fullBoardTabBtn.textContent = "FULL BOARD (LINE RON)";

  const hangarTabBtn = document.createElement("button");
  hangarTabBtn.type = "button";
  hangarTabBtn.className = "mode-tab-btn";
  hangarTabBtn.id = "btn-mode-hangar-cards";
  hangarTabBtn.textContent = "PER-TAIL CARDS (HANGAR RON)";

  modeTabs.append(fullBoardTabBtn, hangarTabBtn);

  const inputCard = document.createElement("div");
  inputCard.className = "card";

  const inputLabel = document.createElement("label");
  inputLabel.htmlFor = "board-qr-paste-input";
  inputLabel.style.fontSize = "0.76rem";
  inputLabel.style.fontWeight = "900";
  inputLabel.style.color = "var(--accent)";

  const pasteArea = document.createElement("textarea");
  pasteArea.id = "board-qr-paste-input";
  pasteArea.rows = 6;
  pasteArea.autocomplete = "off";

  const colOverridesHost = document.createElement("div");
  colOverridesHost.className = "board-col-override-grid hidden";

  inputCard.append(inputLabel, pasteArea, colOverridesHost);

  const outputHost = document.createElement("div");
  outputHost.style.display = "flex";
  outputHost.style.flexDirection = "column";
  outputHost.style.gap = "12px";

  container.append(header, zeroTraceBanner, modeTabs, inputCard, outputHost);

  const syncBackButtonLabel = (): void => {
    backBtn.textContent = isProfileUnlocked() ? "← LIBRARY" : "← PROFILE";
  };

  const wipeVolatileBoard = (toastMsg?: string): void => {
    rawBoardText = "";
    rawHangarText = "";
    colOverrides = {};
    activePartIdx = 0;
    volatileBatchId = "";
    pasteArea.value = "";
    renderGenerator();
    if (toastMsg) showToast(toastMsg, "info");
  };

  clearBtn.addEventListener("click", () => {
    wipeVolatileBoard("VOLATILE BOARD CLEARED FROM MEMORY");
  });

  backBtn.addEventListener("click", () => {
    emitAppEvent("navigate", {
      page: isProfileUnlocked() ? "library" : "profile"
    });
  });

  const renderFullBoardOutput = (): void => {
    const parsed = parseBoardSpreadsheet(rawBoardText, colOverrides, "gate");

    if (parsed.headers.length > 0 && rawBoardText.trim()) {
      colOverridesHost.classList.remove("hidden");
      colOverridesHost.innerHTML = "";
      parsed.headers.forEach((hdr, colIdx) => {
        const box = document.createElement("div");
        box.className = "board-col-override-item";
        const lbl = document.createElement("label");
        lbl.textContent = hdr;

        const sel = document.createElement("select");
        for (const optDef of COLUMN_ROLE_OPTIONS) {
          const opt = document.createElement("option");
          opt.value = optDef.value;
          opt.textContent = optDef.label;
          sel.appendChild(opt);
        }
        sel.value = parsed.effectiveRoles[colIdx] ?? "ignore";
        sel.addEventListener("change", () => {
          colOverrides = {
            ...colOverrides,
            [colIdx]: sel.value as BoardColumnRole
          };
          activePartIdx = 0;
          renderOutputOnly();
        });

        box.append(lbl, sel);
        colOverridesHost.appendChild(box);
      });
    } else {
      colOverridesHost.classList.add("hidden");
      colOverridesHost.innerHTML = "";
    }

    if (parsed.rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent =
        "PASTE EXCEL / SPREADSHEET ROWS ABOVE (CTRL+V) TO GENERATE HIGH-CONTRAST SHIFT BOARD QR";
      outputHost.appendChild(empty);
      return;
    }

    let qrParts: readonly string[] = [];
    try {
      qrParts = encodeAssignmentBoardQrs(parsed.rows, volatileBatchId || undefined);
      const batchMatch = /^WNGASSN1:\d+\/\d+:([0-9A-Z]+):/.exec(qrParts[0] ?? "");
      if (batchMatch?.[1]) volatileBatchId = batchMatch[1];
    } catch (err: unknown) {
      const errNote = document.createElement("div");
      errNote.className = "empty-note";
      errNote.textContent =
        err instanceof Error ? err.message : "COULD NOT ENCODE ASSIGNMENT BOARD";
      outputHost.appendChild(errNote);
      return;
    }

    if (activePartIdx >= qrParts.length) activePartIdx = 0;
    const currentQr = qrParts[activePartIdx]!;

    const stageCard = document.createElement("div");
    stageCard.className = "card board-qr-stage";

    const summaryPill = document.createElement("div");
    summaryPill.className = "pill pill-amber";
    summaryPill.textContent =
      qrParts.length > 1
        ? `${parsed.rows.length} AIRCRAFT • AUTO-SPLIT INTO ${qrParts.length} PARTS (PART ${activePartIdx + 1} OF ${qrParts.length})`
        : `${parsed.rows.length} AIRCRAFT ENCODED IN 1 HIGH-DENSITY OFFLINE QR`;
    stageCard.appendChild(summaryPill);

    if (qrParts.length > 1) {
      const partBar = document.createElement("div");
      partBar.className = "board-qr-part-bar";
      qrParts.forEach((_, idx) => {
        const pBtn = document.createElement("button");
        pBtn.type = "button";
        pBtn.className = idx === activePartIdx ? "btn-primary" : "btn-secondary";
        pBtn.textContent = `PART ${idx + 1} OF ${qrParts.length}`;
        pBtn.addEventListener("click", () => {
          activePartIdx = idx;
          renderOutputOnly();
        });
        partBar.appendChild(pBtn);
      });
      stageCard.appendChild(partBar);
    }

    const canvasWrap = document.createElement("div");
    canvasWrap.className = "board-qr-large-wrap";
    const qrCanvas = document.createElement("canvas");
    const matrix = renderQrToCanvas(currentQr, qrCanvas, 520);
    canvasWrap.appendChild(qrCanvas);

    const verMeta = document.createElement("div");
    verMeta.className = "muted";
    verMeta.style.fontSize = "0.72rem";
    verMeta.style.fontWeight = "800";
    verMeta.textContent = `ISO QR V${matrix.version} (${matrix.mode.toUpperCase()}) • SCAN FROM HOME SCREEN`;

    const labelTop =
      qrParts.length > 1
        ? `LINE RON BOARD — PART ${activePartIdx + 1} OF ${qrParts.length}`
        : `LINE RON BOARD (${parsed.rows.length} A/C)`;

    const actionsRow = document.createElement("div");
    actionsRow.className = "lib-io-bar";

    const copyImgBtn = document.createElement("button");
    copyImgBtn.type = "button";
    copyImgBtn.className = "btn-primary";
    copyImgBtn.textContent = "COPY QR IMAGE";
    copyImgBtn.addEventListener("click", () => {
      void copyQrCanvasToClipboard(qrCanvas, labelTop, "SCAN ON MX WNGMAN HOME");
    });

    const savePngBtn = document.createElement("button");
    savePngBtn.type = "button";
    savePngBtn.className = "btn-secondary";
    savePngBtn.textContent = "SAVE PNG";
    savePngBtn.addEventListener("click", () => {
      downloadQrCanvasAsPng(
        qrCanvas,
        `line-board-part-${activePartIdx + 1}`,
        labelTop,
        "SCAN ON MX WNGMAN HOME"
      );
    });

    const printBtn = document.createElement("button");
    printBtn.type = "button";
    printBtn.className = "btn-secondary";
    printBtn.textContent = "PRINT QR SHEET";
    printBtn.addEventListener("click", () => {
      const entries: PrintableQrEntry[] = qrParts.map((qr, idx) => ({
        heading:
          qrParts.length > 1
            ? `SHIFT ASSIGNMENT BOARD — PART ${idx + 1} OF ${qrParts.length}`
            : `SHIFT ASSIGNMENT BOARD (${parsed.rows.length} AIRCRAFT)`,
        subheading: "SCAN WITH MX WNGMAN HOME SCANNER",
        items: [],
        qrText: qr
      }));
      printQrSheetEntries(entries, qrParts.length === 1);
    });

    actionsRow.append(copyImgBtn, savePngBtn, printBtn);
    stageCard.append(canvasWrap, verMeta, actionsRow);
    outputHost.appendChild(stageCard);
  };

  const renderHangarCardsOutput = (): void => {
    colOverridesHost.classList.add("hidden");
    colOverridesHost.innerHTML = "";

    const rows: AssignmentRow[] = parseHangarCardsInput(rawHangarText);
    if (rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent =
        "PASTE HANGAR SPREADSHEET ROWS OR PER-TAIL BLOCKS (SEPARATE AIRCRAFT WITH --- OR BLANK LINES)";
      outputHost.appendChild(empty);
      return;
    }

    const topActions = document.createElement("div");
    topActions.className = "card-head-row";

    const countPill = document.createElement("span");
    countPill.className = "pill pill-amber";
    countPill.textContent = `${rows.length} PER-TAIL HANGAR QR CARD(S)`;

    const printAllBtn = document.createElement("button");
    printAllBtn.type = "button";
    printAllBtn.className = "btn-primary";
    printAllBtn.textContent = "PRINT QR SHEET";

    const printableEntries: PrintableQrEntry[] = [];
    const cardsGrid = document.createElement("div");
    cardsGrid.className = "hangar-cards-grid";

    for (const row of rows) {
      let qrText = "";
      try {
        qrText = encodeTailCardQr(row);
      } catch {
        continue;
      }

      const locText = [row.ron, row.gate, row.eta ? `ETA ${row.eta}` : ""]
        .filter(Boolean)
        .join(" • ");
      const subText = [locText, row.mechanics].filter(Boolean).join(" | ");
      const taskLines = buildAssignmentNoteLines(row);

      printableEntries.push({
        heading: `A/C ${row.acRaw}`,
        subheading: subText || "HANGAR RON CARD",
        items: taskLines,
        qrText
      });

      const cardEl = document.createElement("div");
      cardEl.className = "hangar-qr-card";

      const headRow = document.createElement("div");
      headRow.className = "hangar-qr-card-head";
      const tailSpan = document.createElement("span");
      tailSpan.className = "hangar-qr-card-tail";
      tailSpan.textContent = row.acRaw;
      const locPill = document.createElement("span");
      locPill.className = "pill";
      locPill.textContent = locText || "RON";
      headRow.append(tailSpan, locPill);

      const qrBox = document.createElement("div");
      qrBox.className = "hangar-qr-canvas-box";
      const canvas = document.createElement("canvas");
      renderQrToCanvas(qrText, canvas, 260);
      qrBox.appendChild(canvas);

      const metaDiv = document.createElement("div");
      metaDiv.className = "doc-item-meta";
      metaDiv.textContent =
        `${row.mechanics ? `${row.mechanics} • ` : ""}${taskLines.length} TASK ITEM(S)`;

      const btnRow = document.createElement("div");
      btnRow.className = "lib-io-bar";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-primary btn-xs";
      copyBtn.textContent = "COPY QR IMAGE";
      copyBtn.addEventListener("click", () => {
        void copyQrCanvasToClipboard(canvas, `A/C ${row.acRaw}`, subText);
      });

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-secondary btn-xs";
      saveBtn.textContent = "SAVE PNG";
      saveBtn.addEventListener("click", () => {
        downloadQrCanvasAsPng(canvas, `tail-${row.acRaw}`, `A/C ${row.acRaw}`, subText);
      });

      btnRow.append(copyBtn, saveBtn);
      cardEl.append(headRow, qrBox, metaDiv, btnRow);
      cardsGrid.appendChild(cardEl);
    }

    printAllBtn.addEventListener("click", () => {
      printQrSheetEntries(printableEntries, false);
    });

    topActions.append(countPill, printAllBtn);
    outputHost.append(topActions, cardsGrid);
  };

  const renderOutputOnly = (): void => {
    outputHost.innerHTML = "";
    if (mode === "board") renderFullBoardOutput();
    else renderHangarCardsOutput();
  };

  const renderGenerator = (): void => {
    syncBackButtonLabel();
    fullBoardTabBtn.classList.toggle("active", mode === "board");
    hangarTabBtn.classList.toggle("active", mode === "hangar");

    if (mode === "board") {
      inputLabel.textContent = "PASTE LINE RON SPREADSHEET (EXCEL CTRL+V TSV / CSV)";
      pasteArea.placeholder =
        "A/C\tCHECK\tGATE\tTIME IN\tMECHANICS\tLOG/MEL/SPECIAL ITEMS\tREQ\n8712\tSC\tC14\t2305\tROGERS K.BROWN\tMEL 21-31 PACK VALVE\tRII";
      if (document.activeElement !== pasteArea) pasteArea.value = rawBoardText;
    } else {
      inputLabel.textContent =
        "PASTE HANGAR TABLE OR PER-TAIL TEXT BLOCKS (SEPARATE TAILS WITH ---)";
      pasteArea.placeholder =
        "N8712L | BAY 2 | FULLER1\n- LUBRICATE FLAP TRACKS\n- INSPECT #1 IDG FILTER\n---\nN963WN | HGR 1 | K.BROWN\n- REPLACE NOSE TIRE";
      if (document.activeElement !== pasteArea) pasteArea.value = rawHangarText;
    }

    renderOutputOnly();
  };

  pasteArea.addEventListener("input", () => {
    if (mode === "board") {
      rawBoardText = pasteArea.value;
      colOverrides = {};
      activePartIdx = 0;
      volatileBatchId = "";
    } else {
      rawHangarText = pasteArea.value;
    }
    renderOutputOnly();
  });

  fullBoardTabBtn.addEventListener("click", () => {
    mode = "board";
    pasteArea.value = rawBoardText;
    renderGenerator();
  });

  hangarTabBtn.addEventListener("click", () => {
    mode = "hangar";
    pasteArea.value = rawHangarText;
    renderGenerator();
  });

  onAppEvent("profile_changed", syncBackButtonLabel);
  onAppEvent("navigate", ({ page }) => {
    if (page === "board-qr") {
      syncBackButtonLabel();
    }
  });

  renderGenerator();
}
