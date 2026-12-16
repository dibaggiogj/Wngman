import { copyTextWithToast, mkBtn, mkEl, mkRow, pairEls, setHidden } from "../tool-shell";
import { evaluateShopCalcExpression } from "./calc-math";
import { mountCustomCalcTabPane } from "./custom-calc";
import type { ModalHandle } from "@shared/ui/toast-modal";

interface TapeEntry {
  readonly expr: string;
  readonly result: string;
}

const KEYPAD_SPECS = "C:C:o BKSP:\u232b:o %:%:o \u00f7:\u00f7:o 7 8 9 \u00d7:\u00d7:o 4 5 6 \u2212:\u2212:o 1 2 3 +:+:o SIGN:\u00b1:o 0 . =:=:e".split(" ");
const KEY_ALIAS: Readonly<Record<string, string>> = {
  ".": ".", "+": "+", "-": "\u2212", "*": "\u00d7", "%": "%", Backspace: "BKSP", Delete: "C"
};

const isOpToken = (tok: string): boolean =>
  tok === "+" || tok === "\u2212" || tok === "\u00d7" || tok === "\u00f7";

export function renderTool(bodyEl: HTMLElement, handle: ModalHandle): () => void {
  let activeTab: "calc" | "custom" = "calc";
  let disposed = false;

  const calcTabBtn = mkBtn("q19-tab-btn active", "CALC", undefined, "btn-calc-tab-std");
  const customTabBtn = mkBtn("q19-tab-btn", "CUSTOM", undefined, "btn-calc-tab-custom");
  const tabsRow = mkRow("q19-tabs-2", calcTabBtn, customTabBtn);

  // TAB 1: CALC
  let tokens: string[] = ["0"];
  let justEvaluated = false;
  let errorText: string | null = null;
  const historyTape: TapeEntry[] = [];

  const exprLine = mkEl("div", "calc-expr-line", undefined, "calc-expr-readout");
  const mainLine = mkEl("div", "calc-main-line tool-output-primary", undefined, "calc-primary-readout");
  const readoutBox = pairEls("calc-readout-box tool-output-card", exprLine, mainLine);
  readoutBox.title = "TAP TO COPY";
  readoutBox.addEventListener("click", () => {
    if (errorText === null && mainLine.textContent) copyTextWithToast(mainLine.textContent, "COPIED");
  });

  const keypadEl = mkEl("div", "calc-keypad-4");
  const clearTapeBtn = mkBtn("btn-secondary btn-xs tool-min44 hidden", "CLEAR", undefined, "btn-calc-clear-tape");
  const tapeList = mkEl("div", "calc-tape-list", undefined, "calc-history-tape");
  const calcPane = pairEls(
    "tool-modal-stack",
    readoutBox,
    keypadEl,
    pairEls("calc-tape-wrap", pairEls("calc-tape-head", mkEl("span", "calc-tape-title", "HISTORY TAPE"), clearTapeBtn), tapeList)
  );

  const syncCalcUi = (): void => {
    const exprJoined = tokens.join(" ");
    readoutBox.classList.toggle("is-error", errorText !== null);
    if (errorText !== null) {
      exprLine.textContent = exprJoined;
      mainLine.textContent = errorText;
    } else {
      const last = tokens[tokens.length - 1] ?? "0";
      exprLine.textContent = tokens.length > 1 || justEvaluated ? exprJoined : "READY";
      mainLine.textContent = isOpToken(last) ? (tokens[tokens.length - 2] ?? "0") : last;
    }

    setHidden(clearTapeBtn, historyTape.length === 0);
    tapeList.replaceChildren();
    if (historyTape.length === 0) {
      tapeList.appendChild(mkEl("div", "q19-neutral-banner", "TAP = TO LOG CALCULATIONS (TAP ROW TO REUSE)"));
    } else {
      historyTape.forEach((entry, idx) => {
        const rowBtn = mkBtn("calc-tape-item", "", () => {
          if (errorText !== null || justEvaluated || (tokens.length === 1 && tokens[0] === "0")) {
            tokens = [entry.result];
          } else if (isOpToken(tokens[tokens.length - 1] ?? "")) {
            tokens.push(entry.result);
          } else {
            tokens[tokens.length - 1] = entry.result;
          }
          errorText = null;
          justEvaluated = false;
          syncCalcUi();
        });
        rowBtn.dataset.tapeIndex = String(idx);
        rowBtn.append(mkEl("span", undefined, `${entry.expr} =`), mkEl("span", "calc-tape-res", entry.result));
        tapeList.appendChild(rowBtn);
      });
    }
  };

  const handleCalcKey = (keyId: string): void => {
    if (keyId === "C") {
      tokens = ["0"];
      errorText = null;
      justEvaluated = false;
      return syncCalcUi();
    }
    if (keyId === "BKSP") {
      if (errorText !== null || justEvaluated) {
        tokens = ["0"];
        errorText = null;
        justEvaluated = false;
      } else {
        const last = tokens[tokens.length - 1] ?? "0";
        if (isOpToken(last)) {
          tokens.pop();
        } else {
          const next = last.slice(0, -1);
          if (!next || next === "-") {
            if (tokens.length === 1) tokens[0] = "0";
            else tokens.pop();
          } else {
            tokens[tokens.length - 1] = next;
          }
        }
      }
      return syncCalcUi();
    }
    if (keyId >= "0" && keyId <= "9") {
      if (errorText !== null || justEvaluated) {
        tokens = [keyId];
        errorText = null;
        justEvaluated = false;
      } else {
        const last = tokens[tokens.length - 1] ?? "0";
        if (isOpToken(last)) tokens.push(keyId);
        else if (!last.endsWith("%") && last.length < 16) {
          tokens[tokens.length - 1] = last === "0" ? keyId : last === "-0" ? `-${keyId}` : `${last}${keyId}`;
        }
      }
      return syncCalcUi();
    }
    if (keyId === ".") {
      if (errorText !== null || justEvaluated) {
        tokens = ["0."];
        errorText = null;
        justEvaluated = false;
      } else {
        const last = tokens[tokens.length - 1] ?? "0";
        if (isOpToken(last)) tokens.push("0.");
        else if (!last.includes(".") && !last.endsWith("%")) tokens[tokens.length - 1] = `${last}.`;
      }
      return syncCalcUi();
    }
    if (keyId === "SIGN") {
      if (errorText !== null) {
        tokens = ["0"];
        errorText = null;
      } else {
        const last = tokens[tokens.length - 1] ?? "0";
        if (isOpToken(last)) tokens.push("-0");
        else if (last !== "0" && last !== "0.") {
          tokens[tokens.length - 1] = last.startsWith("-") ? last.slice(1) : `-${last}`;
        }
        justEvaluated = false;
      }
      return syncCalcUi();
    }
    if (keyId === "%") {
      if (errorText !== null) return;
      const last = tokens[tokens.length - 1] ?? "0";
      if (!isOpToken(last) && !last.endsWith("%")) {
        tokens[tokens.length - 1] = `${last.endsWith(".") ? last.slice(0, -1) : last}%`;
        justEvaluated = false;
        syncCalcUi();
      }
      return;
    }
    if (isOpToken(keyId)) {
      if (errorText !== null) {
        tokens = ["0", keyId];
        errorText = null;
      } else {
        const last = tokens[tokens.length - 1] ?? "0";
        if (isOpToken(last)) tokens[tokens.length - 1] = keyId;
        else {
          if (last.endsWith(".")) tokens[tokens.length - 1] = last.slice(0, -1);
          tokens.push(keyId);
        }
      }
      justEvaluated = false;
      return syncCalcUi();
    }
    if (keyId === "=") {
      if (errorText !== null) return;
      const evalTokens = isOpToken(tokens[tokens.length - 1] ?? "") ? tokens.slice(0, -1) : [...tokens];
      if (evalTokens.length === 0) return;
      const lastTok = evalTokens[evalTokens.length - 1]!;
      if (lastTok.endsWith(".")) evalTokens[evalTokens.length - 1] = lastTok.slice(0, -1);
      const exprStr = evalTokens.join(" ");
      const res = evaluateShopCalcExpression(exprStr);
      if (!res.ok) {
        errorText = res.error;
      } else {
        historyTape.unshift({ expr: exprStr, result: res.formatted });
        if (historyTape.length > 20) historyTape.pop();
        tokens = [res.formatted];
        errorText = null;
      }
      justEvaluated = true;
      syncCalcUi();
    }
  };

  for (const spec of KEYPAD_SPECS) {
    const [id = "", rawLbl, role] = spec.split(":");
    const label = rawLbl ?? id;
    const btn = mkBtn(
      role === "o" ? "calc-key-btn is-op" : role === "e" ? "calc-key-btn is-eq" : "calc-key-btn",
      id === "." ? "" : label,
      () => handleCalcKey(id),
      undefined,
      `KEY ${label}`
    );
    btn.dataset.calcKey = id;
    if (id === ".") btn.appendChild(mkEl("span", "calc-dot-glyph", "."));
    keypadEl.appendChild(btn);
  }
  clearTapeBtn.addEventListener("click", () => { historyTape.length = 0; syncCalcUi(); });

  // TAB 2: CUSTOM (mounted strictly on first CUSTOM tab tap)
  const customPane = mkEl("div", "tool-modal-stack hidden", undefined, "calc-custom-pane");

  let customLoaded = false;
  let teardownCustomPane: (() => void) | null = null;

  const ensureCustomPaneMounted = (): void => {
    if (customLoaded || disposed) return;
    customLoaded = true;
    teardownCustomPane = mountCustomCalcTabPane(customPane, handle);
  };

  const switchTab = (next: "calc" | "custom"): void => {
    activeTab = next;
    calcTabBtn.classList.toggle("active", next === "calc");
    customTabBtn.classList.toggle("active", next === "custom");
    setHidden(calcPane, next !== "calc");
    setHidden(customPane, next !== "custom");
    if (next === "calc") {
      syncCalcUi();
    } else {
      ensureCustomPaneMounted();
    }
  };

  calcTabBtn.addEventListener("click", () => switchTab("calc"));
  customTabBtn.addEventListener("click", () => switchTab("custom"));

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (activeTab !== "calc" || ev.repeat) return;
    const t = ev.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
    const mapped = KEY_ALIAS[ev.key];
    if (ev.key >= "0" && ev.key <= "9") handleCalcKey(ev.key);
    else if (mapped) handleCalcKey(mapped);
    else if (ev.key === "/") { ev.preventDefault(); handleCalcKey("\u00f7"); }
    else if (ev.key === "Enter" || ev.key === "=") { ev.preventDefault(); handleCalcKey("="); }
  };
  window.addEventListener("keydown", onKeyDown);

  bodyEl.appendChild(pairEls("tool-modal-stack", tabsRow, calcPane, customPane));
  syncCalcUi();

  return () => {
    disposed = true;
    teardownCustomPane?.();
    teardownCustomPane = null;
    window.removeEventListener("keydown", onKeyDown);
  };
}
