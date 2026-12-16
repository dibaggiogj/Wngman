import { copyTextWithToast } from "../tool-shell";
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

function mk<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, txt?: string, id?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (id) el.id = id;
  if (txt) el.textContent = txt;
  return el;
}

export function renderTool(bodyEl: HTMLElement, handle: ModalHandle): () => void {
  let activeTab: "calc" | "custom" = "calc";
  let disposed = false;

  const root = mk("div", "tool-modal-stack");
  const tabsRow = mk("div", "q19-tabs-2");
  tabsRow.dataset.singleRow = "true";

  const calcTabBtn = mk("button", "q19-tab-btn active", "CALC", "btn-calc-tab-std");
  calcTabBtn.type = "button";
  const customTabBtn = mk("button", "q19-tab-btn", "CUSTOM", "btn-calc-tab-custom");
  customTabBtn.type = "button";
  tabsRow.append(calcTabBtn, customTabBtn);

  // TAB 1: CALC
  let tokens: string[] = ["0"];
  let justEvaluated = false;
  let errorText: string | null = null;
  const historyTape: TapeEntry[] = [];

  const calcPane = mk("div", "tool-modal-stack");
  const readoutBox = mk("div", "calc-readout-box tool-output-card");
  readoutBox.title = "TAP TO COPY";
  const exprLine = mk("div", "calc-expr-line", undefined, "calc-expr-readout");
  const mainLine = mk("div", "calc-main-line tool-output-primary", undefined, "calc-primary-readout");
  readoutBox.append(exprLine, mainLine);
  readoutBox.addEventListener("click", () => {
    if (errorText === null && mainLine.textContent) copyTextWithToast(mainLine.textContent, "COPIED");
  });

  const keypadEl = mk("div", "calc-keypad-4");
  const tapeWrap = mk("div", "calc-tape-wrap");
  const tapeHead = mk("div", "calc-tape-head");
  const clearTapeBtn = mk("button", "btn-secondary btn-xs tool-min44 hidden", "CLEAR", "btn-calc-clear-tape");
  clearTapeBtn.type = "button";
  tapeHead.append(mk("span", "calc-tape-title", "HISTORY TAPE"), clearTapeBtn);
  const tapeList = mk("div", "calc-tape-list", undefined, "calc-history-tape");
  tapeWrap.append(tapeHead, tapeList);
  calcPane.append(readoutBox, keypadEl, tapeWrap);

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

    clearTapeBtn.classList.toggle("hidden", historyTape.length === 0);
    tapeList.replaceChildren();
    if (historyTape.length === 0) {
      tapeList.appendChild(mk("div", "q19-neutral-banner", "TAP = TO LOG CALCULATIONS (TAP ROW TO REUSE)"));
    } else {
      historyTape.forEach((entry, idx) => {
        const rowBtn = mk("button", "calc-tape-item");
        rowBtn.type = "button";
        rowBtn.dataset.tapeIndex = String(idx);
        rowBtn.append(mk("span", undefined, `${entry.expr} =`), mk("span", "calc-tape-res", entry.result));
        rowBtn.addEventListener("click", () => {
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
    const btn = mk("button", role === "o" ? "calc-key-btn is-op" : role === "e" ? "calc-key-btn is-eq" : "calc-key-btn");
    btn.type = "button";
    btn.dataset.calcKey = id;
    btn.setAttribute("aria-label", `KEY ${label}`);
    if (id === ".") btn.appendChild(mk("span", "calc-dot-glyph", "."));
    else btn.textContent = label;
    btn.addEventListener("click", () => handleCalcKey(id));
    keypadEl.appendChild(btn);
  }
  clearTapeBtn.addEventListener("click", () => { historyTape.length = 0; syncCalcUi(); });

  // TAB 2: CUSTOM (mounted strictly on first CUSTOM tab tap)
  const customPane = mk("div", "tool-modal-stack hidden", undefined, "calc-custom-pane");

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
    calcPane.classList.toggle("hidden", next !== "calc");
    customPane.classList.toggle("hidden", next !== "custom");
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

  root.append(tabsRow, calcPane, customPane);
  bodyEl.appendChild(root);
  syncCalcUi();

  return () => {
    disposed = true;
    teardownCustomPane?.();
    teardownCustomPane = null;
    window.removeEventListener("keydown", onKeyDown);
  };
}
