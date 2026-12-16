import {
  evaluateAstNode,
  formatAstDisplay,
  formatCalcNumber,
  parseEquationAst,
  solveEquationForVariable
} from "@entities/toolkit/custom-calc-math";
import { expressionUsesTrig } from "@entities/toolkit/custom-calc-parser";
import {
  getCustomCalcById,
  onCustomCalcsChange,
  type CustomCalcRecord
} from "@entities/toolkit/custom-calcs";
import {
  createCollapsibleDrawer,
  createFourPartToolShell,
  toAviationSentenceCase,
  type CollapsibleDrawerHandle,
  type ToolHeroState
} from "@features/toolkit/tool-shell";
import {
  ccSetHidden,
  ccSetPressed,
  makeCcBtn,
  makeCcDiv,
  makeCcEl,
  makeCcField,
  makeCcInput,
  makeCcNd,
  makeCcRow,
  openCustomCalcEditorModal
} from "@features/toolkit/tools/custom-calc-editor";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeSmartInputText } from "@shared/lib/format";
import { createUiIcon } from "@shared/ui/icons";
import { openCustomModal } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseNum(raw: string): number | null | undefined {
  const t = normalizeSmartInputText(raw).trim();
  if (!t) return undefined;
  if (!STRICT_DECIMAL_RE.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function openCustomCalcWorkspaceModal(
  calcId: string,
  setParentHidden?: (hidden: boolean) => void
): void {
  const initialCalc = getCustomCalcById(calcId);
  if (!initialCalc) return;

  let currentCalc: CustomCalcRecord = initialCalc;
  const enteredByVar = new Map<string, string>();
  const seedDefaults = (calc: CustomCalcRecord): void => {
    enteredByVar.clear();
    for (const v of calc.vars) {
      if (v.defaultValue) enteredByVar.set(v.name, v.defaultValue);
    }
  };
  seedDefaults(currentCalc);

  let targetSolveVar = currentCalc.vars[0]?.name ?? "";
  let allowNegative = false;
  let startGuessRaw = "";
  let solverOptionsExpanded = false;
  let unsubStore: (() => void) | null = null;

  setParentHidden?.(true);

  openCustomModal({
    id: "modal_custom_calc_workspace",
    ariaLabel: currentCalc.name,
    hideHeader: true,
    size: "md",
    closeOnBackdrop: true,
    onClose: () => {
      unsubStore?.();
      unsubStore = null;
      setParentHidden?.(false);
    },
    render: (bodyEl, handle) => {
      const shell = createFourPartToolShell(bodyEl, { formulaMode: "expanded" });
      shell.rootEl.classList.add("cc-ws", "slashed-nums");

      const navRow = makeCcRow("cc-wb");
      const backBtn = makeCcBtn("btn-cc-back", "btn-secondary cc-bb", "", handle.close, "BACK TO CUSTOM");
      backBtn.append(createUiIcon("arrowLeft"), makeCcEl("span", undefined, "CUSTOM"));

      const navRight = makeCcRow("cc-wa");
      navRight.append(
        makeCcBtn("btn-cc-share", "btn-secondary cc-wab", "SHARE", () =>
          emitAppEvent("open_custom_calc_qr_share", { calcId: currentCalc.id })
        ),
        makeCcBtn("btn-cc-edit", "btn-secondary cc-wab", "EDIT", () => openCustomCalcEditorModal(currentCalc))
      );
      navRow.append(backBtn, navRight);

      const titleRow = makeCcDiv("cc-wtr");
      const iconHost = makeCcEl("span", "toolbox-tool-icon cc-wti");
      const titleText = makeCcEl("h2", "modal-title cc-wtt");
      const modePill = makeCcEl("span", "toolbox-placement-tag");
      titleRow.append(iconHost, titleText, modePill);

      const disclosureBox = makeCcDiv("cc-nd", "cc-user-disclosure");
      disclosureBox.append(
        makeCcNd("cc-ndm", "USER FORMULA — VERIFY MATH & APPROVED DATA"),
        makeCcNd("cc-nds", "UNIT TAGS ARE DISPLAY LABELS ONLY (NO AUTO CONVERSION)")
      );

      const multiRootBanner = makeCcNd(
        "tool-notice-banner hidden",
        "MULTIPLE SOLUTIONS POSSIBLE — VERIFY SIGN & RANGE",
        "cc-multi-root-banner"
      );
      const backCheckEl = makeCcDiv("cc-bc slashed-nums hidden", "cc-solver-backcheck");
      shell.formulaBoxEl.appendChild(backCheckEl);
      shell.rootEl.prepend(navRow, titleRow);
      shell.purposeEl.after(disclosureBox);
      shell.formulaDrawer?.wrapEl.before(multiRootBanner);

      let resetClearBtn: HTMLButtonElement | null = null;
      let solverDrawer: CollapsibleDrawerHandle | null = null;
      const showFormula = (vis: boolean): void => {
        if (shell.formulaDrawer) ccSetHidden(shell.formulaDrawer.wrapEl, !vis);
      };
      const hasAnyDefault = (): boolean => currentCalc.vars.some((v) => Boolean(v.defaultValue));
      const setOut = (label: string, primary: string, state: ToolHeroState, copyText = ""): void =>
        shell.setOutput({ label, primary, state, copyText });
      const failOut = (label: string, msg: string, eq: string, sub: string): void => {
        showFormula(true);
        shell.setFormula(eq, sub);
        setOut(label, msg, "warning");
      };

      const evaluateWorkspace = (): void => {
        if (resetClearBtn) {
          const hasDef = hasAnyDefault();
          const activeVars = currentCalc.vars.filter(
            (v) => !(currentCalc.mode === "solver" && v.name === targetSolveVar)
          );
          const dirty = activeVars.some((v) =>
            hasDef
              ? (enteredByVar.get(v.name) ?? "").trim() !== (v.defaultValue ?? "").trim()
              : (enteredByVar.get(v.name) ?? "").trim().length > 0
          );
          resetClearBtn.textContent = hasDef ? "RESET" : "CLEAR";
          ccSetHidden(resetClearBtn, !dirty);
        }

        const parsed = parseEquationAst(currentCalc.expression, currentCalc.mode);
        ccSetHidden(multiRootBanner, true);
        ccSetHidden(backCheckEl, true);
        backCheckEl.textContent = "";

        if (!parsed.ok) {
          return failOut("FORMULA ERROR", parsed.error, currentCalc.expression, "CHECK FORMULA IN EDIT");
        }

        const isSolver = parsed.mode === "solver";
        if (isSolver && !currentCalc.vars.some((v) => v.name === targetSolveVar)) {
          targetSolveVar = currentCalc.vars[0]?.name ?? "";
        }

        const known: Record<string, number> = {};
        const missing: string[] = [];
        let invalidVar = "";
        for (const v of currentCalc.vars) {
          if (isSolver && v.name === targetSolveVar) continue;
          const p = parseNum(enteredByVar.get(v.name) ?? "");
          if (p === null) { invalidVar = v.name; break; }
          if (p === undefined) missing.push(v.name);
          else known[v.name] = p;
        }

        const invErr = invalidVar ? `ENTER A VALID NUMBER FOR ${invalidVar}` : "";
        const fmt = formatAstDisplay;
        const fnum = formatCalcNumber;

        if (!isSolver) {
          const outTitle = currentCalc.outputLabel || "OUTPUT";
          const outHead = currentCalc.outputUnit ? `${outTitle} (${currentCalc.outputUnit})` : outTitle;
          const eq = `${outTitle} = ${fmt(parsed.rhs)}`;
          const sub = `${outTitle} = ${fmt(parsed.rhs, known)}`;
          if (invErr) return failOut("INVALID INPUT", invErr, eq, sub);
          if (missing.length) {
            showFormula(false);
            return setOut(`${outHead} — ENTER ${missing.join(", ")}`, "---", "idle");
          }
          const evalRes = evaluateAstNode(parsed.rhs, known, currentCalc.angleUnit);
          if (!evalRes.ok) return failOut("MATH WARNING", evalRes.error, eq, sub);
          showFormula(true);
          const formatted = fnum(evalRes.value);
          setOut(outHead, currentCalc.outputUnit ? `${formatted} ${currentCalc.outputUnit}` : formatted, "solved", formatted);
          shell.setFormula(eq, `${sub} = ${formatted}`);
          return;
        }

        const tm = currentCalc.vars.find((v) => v.name === targetSolveVar);
        const labelSuffix = tm?.label && tm.label !== targetSolveVar ? ` — ${tm.label}` : "";
        const unitHeadSuffix = tm?.unit && tm.unit !== targetSolveVar && tm.unit !== tm.label ? ` (${tm.unit})` : "";
        const heading = `SOLVED ${targetSolveVar}${labelSuffix}${unitHeadSuffix}`;
        const eq = `${fmt(parsed.lhs)} = ${fmt(parsed.rhs)}`;
        const partialSub = `${fmt(parsed.lhs, known)} = ${fmt(parsed.rhs, known)}`;

        if (invErr) return failOut("INVALID INPUT", invErr, eq, partialSub);
        const gp = parseNum(startGuessRaw);
        if (gp === null) return failOut("INVALID START GUESS", "ENTER NUMERIC START GUESS OR LEAVE BLANK", eq, partialSub);
        if (missing.length) {
          showFormula(false);
          return setOut(`${heading} — ENTER ${missing.join(", ")}`, "---", "idle");
        }

        const solved = solveEquationForVariable({
          lhs: parsed.lhs, rhs: parsed.rhs, targetVar: targetSolveVar,
          knownVars: known, angleUnit: currentCalc.angleUnit, allowNegative, initialGuess: gp ?? null
        });
        if (solved.multipleSolutionsPossible) ccSetHidden(multiRootBanner, false);
        if (!solved.ok || solved.root === undefined) {
          if (solverDrawer && !solverDrawer.isExpanded()) {
            solverOptionsExpanded = true;
            solverDrawer.setExpanded(true);
          }
          return failOut(`${heading} — NO VALID SOLUTION`, solved.error ?? "NO REAL SOLUTION FOUND", eq, partialSub);
        }

        showFormula(true);
        const fullSubs = { ...known, [targetSolveVar]: solved.root };
        const cleanRoot = fnum(solved.root);
        setOut(heading, `${cleanRoot}${tm?.unit ? ` ${tm.unit}` : ""}`, "solved", cleanRoot);
        shell.setFormula(eq, `${fmt(parsed.lhs, fullSubs)} = ${fmt(parsed.rhs, fullSubs)}`);
        backCheckEl.textContent = `LEFT SIDE = ${fnum(solved.leftValue ?? 0)} | RIGHT SIDE = ${fnum(solved.rightValue ?? 0)} \u2713`;
        ccSetHidden(backCheckEl, false);
      };

      const rebuildDom = (): void => {
        const isSolver = currentCalc.mode === "solver";
        handle.boxEl.setAttribute("aria-label", currentCalc.name);
        iconHost.replaceChildren(createUiIcon(currentCalc.icon));
        titleText.textContent = currentCalc.name;
        modePill.textContent = `${isSolver ? "SOLVER" : "FORMULA"}${expressionUsesTrig(currentCalc.expression) ? ` \u2022 ${currentCalc.angleUnit.toUpperCase()}` : ""}`;

        ccSetHidden(shell.purposeEl, !currentCalc.purpose);
        if (currentCalc.purpose) setNonDanglingText(shell.purposeEl, toAviationSentenceCase(currentCalc.purpose));
        else shell.purposeEl.textContent = "";

        if (isSolver && !currentCalc.vars.some((v) => v.name === targetSolveVar)) {
          targetSolveVar = currentCalc.vars[0]?.name ?? "";
        }

        shell.inputsEl.replaceChildren();
        if (!currentCalc.vars.length) {
          resetClearBtn = null;
          shell.inputsEl.appendChild(makeCcEl("div", "cc-vh", "NO VARIABLE INPUTS REQUIRED"));
        } else {
          const headRow = makeCcRow("tool-head-row");
          resetClearBtn = makeCcBtn("btn-cc-vars-reset", "btn-secondary btn-xs tool-min44 hidden", "CLEAR", () => {
            if (hasAnyDefault()) seedDefaults(currentCalc);
            else enteredByVar.clear();
            rebuildDom();
          });
          headRow.append(makeCcEl("label", undefined, "INPUTS"), resetClearBtn);
          shell.inputsEl.appendChild(headRow);

          for (const v of currentCalc.vars) {
            const isTarget = isSolver && v.name === targetSolveVar;
            const inputId = `inp-cc-var-${v.name}`;
            const unitPart = v.unit && v.unit !== v.name && v.unit !== v.label ? ` [${v.unit}]` : "";
            const labelBase = v.label && v.label !== v.name ? `${v.name} — ${v.label}` : v.name;

            const controlRow = makeCcRow("cc-vr");
            const inp = makeCcInput(
              isTarget ? "" : (enteredByVar.get(v.name) ?? ""),
              isTarget ? undefined : (val) => { enteredByVar.set(v.name, val); evaluateWorkspace(); },
              isTarget ? "SOLVING..." : "ENTER VALUE",
              undefined, inputId, `cc-vi slashed-nums${isTarget ? " is-solving-target" : ""}`, undefined, true
            );
            inp.disabled = inp.readOnly = isTarget;
            controlRow.appendChild(inp);

            if (isSolver) {
              const solveBtn = makeCcBtn("", "cc-st", isTarget ? "SOLVING" : "SOLVE", () => {
                if (targetSolveVar !== v.name) { targetSolveVar = v.name; rebuildDom(); }
              }, `SOLVE FOR ${v.name}`);
              solveBtn.dataset.solveVar = v.name;
              ccSetPressed(solveBtn, isTarget);
              controlRow.appendChild(solveBtn);
            }
            const fieldWrap = makeCcField(`${labelBase}${unitPart}`, controlRow, inputId, "field-group cc-vg");
            fieldWrap.dataset.varName = v.name;
            shell.inputsEl.appendChild(fieldWrap);
          }
        }

        if (isSolver) {
          solverDrawer = createCollapsibleDrawer("SOLVER OPTIONS", solverOptionsExpanded, "btn-cc-solver-options");
          solverDrawer.buttonEl.addEventListener("click", () => { solverOptionsExpanded = solverDrawer!.isExpanded(); });
          const solverOpts = makeCcDiv("cc-so");
          const negBtn = makeCcBtn("btn-cc-allow-negative", "tool-chip-btn", "ALLOW NEGATIVE", () => {
            allowNegative = !allowNegative;
            ccSetPressed(negBtn, allowNegative);
            evaluateWorkspace();
          });
          ccSetPressed(negBtn, allowNegative);
          solverOpts.append(
            negBtn,
            makeCcInput(
              startGuessRaw, (val) => { startGuessRaw = val; evaluateWorkspace(); },
              "START GUESS (AUTO)", undefined, "inp-cc-start-guess", "cc-gi slashed-nums", "START GUESS", true
            )
          );
          solverDrawer.bodyEl.appendChild(solverOpts);
          shell.inputsEl.appendChild(solverDrawer.wrapEl);
        } else {
          solverDrawer = null;
        }
        evaluateWorkspace();
      };

      unsubStore = onCustomCalcsChange(() => {
        const latest = getCustomCalcById(calcId);
        if (!latest) return handle.close();
        const prevIds = new Set(currentCalc.vars.map((v) => v.name));
        currentCalc = latest;
        for (const v of currentCalc.vars) {
          if (!prevIds.has(v.name) && v.defaultValue && !enteredByVar.has(v.name)) {
            enteredByVar.set(v.name, v.defaultValue);
          }
        }
        rebuildDom();
      });
      rebuildDom();
    }
  });
}
