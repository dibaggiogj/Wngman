import { toAviationSentenceCase } from "../tool-shell";
import { evaluateShopCalcExpression } from "./calc-math";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { showToast, type ModalHandle } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

interface TapeEntry {
  readonly expr: string;
  readonly result: string;
}

const KEYPAD_LAYOUT: readonly { readonly id: string; readonly label: string; readonly cls?: string }[] = [
  { id: "C", label: "C", cls: "is-op" },
  { id: "BKSP", label: "\u232b", cls: "is-op" },
  { id: "%", label: "%", cls: "is-op" },
  { id: "\u00f7", label: "\u00f7", cls: "is-op" },
  { id: "7", label: "7" },
  { id: "8", label: "8" },
  { id: "9", label: "9" },
  { id: "\u00d7", label: "\u00d7", cls: "is-op" },
  { id: "4", label: "4" },
  { id: "5", label: "5" },
  { id: "6", label: "6" },
  { id: "\u2212", label: "\u2212", cls: "is-op" },
  { id: "1", label: "1" },
  { id: "2", label: "2" },
  { id: "3", label: "3" },
  { id: "+", label: "+", cls: "is-op" },
  { id: "SIGN", label: "\u00b1", cls: "is-op" },
  { id: "0", label: "0" },
  { id: ".", label: "." },
  { id: "=", label: "=", cls: "is-eq" }
];

const isOpToken = (tok: string): boolean =>
  tok === "+" || tok === "\u2212" || tok === "\u00d7" || tok === "\u00f7";

export function renderTool(bodyEl: HTMLElement, handle: ModalHandle): () => void {
  let activeTab: "calc" | "custom" = "calc";
  let disposed = false;

  const root = document.createElement("div");
  root.className = "tool-modal-stack";

  const purposeEl = document.createElement("div");
  purposeEl.className = "tool-purpose-banner";
  setNonDanglingText(
    purposeEl,
    toAviationSentenceCase(
      "GLOVED RAMP SCRATCHPAD CALCULATOR WITH REUSABLE TAPE & SAVED CUSTOM USER EQUATIONS."
    )
  );

  const tabsRow = document.createElement("div");
  tabsRow.className = "q19-tabs-2";
  tabsRow.dataset.singleRow = "true";

  const calcTabBtn = document.createElement("button");
  calcTabBtn.type = "button";
  calcTabBtn.id = "btn-calc-tab-std";
  calcTabBtn.className = "q19-tab-btn active";
  calcTabBtn.textContent = "CALC";

  const customTabBtn = document.createElement("button");
  customTabBtn.type = "button";
  customTabBtn.id = "btn-calc-tab-custom";
  customTabBtn.className = "q19-tab-btn";
  customTabBtn.textContent = "CUSTOM";
  tabsRow.append(calcTabBtn, customTabBtn);

  const formulaBox = document.createElement("div");
  formulaBox.className = "tool-formula-box";
  const formulaHead = document.createElement("div");
  formulaHead.className = "tool-formula-head";
  formulaHead.textContent = "DISCLOSED FORMULA & LIVE SUBSTITUTED MATH";
  const formulaEq = document.createElement("div");
  formulaEq.className = "tool-formula-eq";
  const formulaSub = document.createElement("div");
  formulaSub.className = "tool-formula-sub";
  formulaBox.append(formulaHead, formulaEq, formulaSub);

  const setFormula = (eq: string, sub: string): void => {
    formulaEq.textContent = eq;
    formulaSub.textContent = sub;
  };

  // TAB 1: CALC
  let tokens: string[] = ["0"];
  let justEvaluated = false;
  let errorText: string | null = null;
  let lastFormulaSub = "0 = 0";
  const historyTape: TapeEntry[] = [];

  const calcPane = document.createElement("div");
  calcPane.className = "tool-modal-stack";

  const readoutBox = document.createElement("div");
  readoutBox.className = "calc-readout-box tool-output-card";
  const exprLine = document.createElement("div");
  exprLine.id = "calc-expr-readout";
  exprLine.className = "calc-expr-line";
  const mainLine = document.createElement("div");
  mainLine.id = "calc-primary-readout";
  mainLine.className = "calc-main-line tool-output-primary";
  readoutBox.append(exprLine, mainLine);

  const keypadEl = document.createElement("div");
  keypadEl.className = "calc-keypad-4";

  const tapeWrap = document.createElement("div");
  tapeWrap.className = "calc-tape-wrap";
  const tapeHead = document.createElement("div");
  tapeHead.className = "calc-tape-head";
  const tapeTitle = document.createElement("span");
  tapeTitle.className = "calc-tape-title";
  tapeTitle.textContent = "HISTORY TAPE (TAP ROW TO REUSE)";
  const clearTapeBtn = document.createElement("button");
  clearTapeBtn.type = "button";
  clearTapeBtn.id = "btn-calc-clear-tape";
  clearTapeBtn.className = "btn-secondary btn-xs hidden";
  clearTapeBtn.textContent = "CLEAR TAPE";
  tapeHead.append(tapeTitle, clearTapeBtn);

  const tapeList = document.createElement("div");
  tapeList.id = "calc-history-tape";
  tapeList.className = "calc-tape-list";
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
      const empty = document.createElement("div");
      empty.className = "q19-neutral-banner";
      empty.textContent = "NO TAPE ENTRIES YET — TAP = TO LOG CALCULATIONS";
      tapeList.appendChild(empty);
    } else {
      historyTape.forEach((entry, idx) => {
        const rowBtn = document.createElement("button");
        rowBtn.type = "button";
        rowBtn.className = "calc-tape-item";
        rowBtn.dataset.tapeIndex = String(idx);
        const left = document.createElement("span");
        left.textContent = `${entry.expr} =`;
        const right = document.createElement("span");
        right.className = "calc-tape-res";
        right.textContent = entry.result;
        rowBtn.append(left, right);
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

    if (activeTab === "calc") {
      const eqRule = "ORDER: \u00d7 / \u00f7 BEFORE + / \u2212   |   A \u00b1 B% = A \u00b1 (A \u00d7 B / 100)";
      if (errorText !== null) {
        setFormula(eqRule, `${exprJoined} \u2192 ${errorText}`);
      } else if (!justEvaluated) {
        const preview = evaluateShopCalcExpression(
          isOpToken(tokens[tokens.length - 1] ?? "") ? tokens.slice(0, -1).join(" ") : exprJoined
        );
        setFormula(eqRule, preview.ok ? preview.expandedFormula : lastFormulaSub);
      } else {
        setFormula(eqRule, lastFormulaSub);
      }
    }
  };

  const handleCalcKey = (keyId: string): void => {
    if (keyId === "C") {
      tokens = ["0"];
      errorText = null;
      justEvaluated = false;
      lastFormulaSub = "0 = 0";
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
        lastFormulaSub = res.expandedFormula;
        errorText = null;
      }
      justEvaluated = true;
      syncCalcUi();
    }
  };

  for (const key of KEYPAD_LAYOUT) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = key.cls ? `calc-key-btn ${key.cls}` : "calc-key-btn";
    btn.dataset.calcKey = key.id;
    btn.setAttribute("aria-label", `KEY ${key.label}`);
    btn.textContent = key.label;
    btn.addEventListener("click", () => handleCalcKey(key.id));
    keypadEl.appendChild(btn);
  }
  clearTapeBtn.addEventListener("click", () => { historyTape.length = 0; syncCalcUi(); });

  // TAB 2: CUSTOM (dynamically imported strictly on first CUSTOM tab tap)
  const customPane = document.createElement("div");
  customPane.id = "calc-custom-pane";
  customPane.className = "tool-modal-stack hidden";

  let customLoaded = false;
  let customLoading: Promise<void> | null = null;
  let teardownCustomPane: (() => void) | null = null;

  const ensureCustomPaneMounted = (): void => {
    if (customLoaded || customLoading) return;
    const loadingMsg = document.createElement("div");
    loadingMsg.className = "empty-note";
    loadingMsg.textContent = "LOADING CUSTOM EQUATIONS...";
    customPane.replaceChildren(loadingMsg);

    customLoading = loadLazyChunk("TOOL_CALC_CUSTOM", () =>
      import("./custom-calc")
    )
      .then((mod) => {
        customLoading = null;
        if (disposed || !customPane.isConnected) return;
        customLoaded = true;
        teardownCustomPane = mod.mountCustomCalcTabPane(customPane, handle);
      })
      .catch(() => {
        customLoading = null;
        if (disposed) return;
        recordDiagnosticError("TOOLKIT", "LOAD_ERR_CALC_CUSTOM");
        customPane.replaceChildren();
        showToast("COULD NOT OPEN CUSTOM EQUATIONS", "error");
      });
  };

  const switchTab = (next: "calc" | "custom"): void => {
    activeTab = next;
    calcTabBtn.classList.toggle("active", next === "calc");
    customTabBtn.classList.toggle("active", next === "custom");
    calcPane.classList.toggle("hidden", next !== "calc");
    formulaBox.classList.toggle("hidden", next !== "calc");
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
    if (ev.key >= "0" && ev.key <= "9") handleCalcKey(ev.key);
    else if (ev.key === ".") handleCalcKey(".");
    else if (ev.key === "+") handleCalcKey("+");
    else if (ev.key === "-") handleCalcKey("\u2212");
    else if (ev.key === "*") handleCalcKey("\u00d7");
    else if (ev.key === "/") { ev.preventDefault(); handleCalcKey("\u00f7"); }
    else if (ev.key === "%") handleCalcKey("%");
    else if (ev.key === "Enter" || ev.key === "=") { ev.preventDefault(); handleCalcKey("="); }
    else if (ev.key === "Backspace") handleCalcKey("BKSP");
    else if (ev.key === "Delete") handleCalcKey("C");
  };
  window.addEventListener("keydown", onKeyDown);

  root.append(purposeEl, tabsRow, calcPane, customPane, formulaBox);
  bodyEl.appendChild(root);
  syncCalcUi();

  return () => {
    disposed = true;
    teardownCustomPane?.();
    teardownCustomPane = null;
    window.removeEventListener("keydown", onKeyDown);
  };
}
