import {
  evaluateAstNode,
  formatAstDisplay,
  formatCalcNumber,
  parseEquationAst,
  solveEquationForVariable
} from "@entities/toolkit/custom-calc-math";
import {
  getCustomCalcById,
  onCustomCalcsChange,
  type CustomCalcRecord
} from "@entities/toolkit/custom-calcs";
import {
  createFourPartToolShell,
  toAviationSentenceCase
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

export function openCustomCalcWorkspaceModal(calcId: string, setParentHidden?: (hidden: boolean) => void): void {
  const initialCalc = getCustomCalcById(calcId);
  if (!initialCalc) return;

  let currentCalc: CustomCalcRecord = initialCalc;
  const enteredByVar = new Map<string, string>();
  let targetSolveVar = currentCalc.vars[0]?.name ?? "";
  let allowNegative = false;
  let startGuessRaw = "";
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
      const shell = createFourPartToolShell(bodyEl, currentCalc.purpose || "");
      shell.rootEl.classList.add("cc-ws", "slashed-nums");

      const navRow = makeCcRow("cc-wb");
      const backBtn = makeCcBtn("btn-cc-back", "btn-secondary cc-bb", "", handle.close, "BACK TO CUSTOM CALC");
      backBtn.append(createUiIcon("arrowLeft"), makeCcEl("span", undefined, "CUSTOM CALC"));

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

      const multiRootBanner = makeCcNd("tool-notice-banner hidden", "MULTIPLE SOLUTIONS POSSIBLE — VERIFY SIGN & RANGE", "cc-multi-root-banner");
      const backCheckEl = makeCcDiv("cc-bc slashed-nums hidden", "cc-solver-backcheck");
      shell.formulaBoxEl.appendChild(backCheckEl);
      shell.rootEl.prepend(navRow, titleRow);
      shell.purposeEl.after(disclosureBox);
      shell.formulaBoxEl.before(multiRootBanner);

      const setOut = (label: string, primary: string, warning = false): void =>
        shell.setOutput({ label, primary, warning });

      const evaluateWorkspace = (): void => {
        const parsed = parseEquationAst(currentCalc.expression, currentCalc.mode);
        ccSetHidden(multiRootBanner, true);
        ccSetHidden(backCheckEl, true);
        backCheckEl.textContent = "";

        if (!parsed.ok) {
          setOut("FORMULA ERROR", parsed.error, true);
          shell.setFormula(currentCalc.expression, "CHECK FORMULA IN EDIT");
          return;
        }

        const isSolver = parsed.mode === "solver";
        if (isSolver && !currentCalc.vars.some((v) => v.name === targetSolveVar)) {
          targetSolveVar = currentCalc.vars[0]?.name ?? "";
        }

        const known: Record<string, number> = {};
        const missing: string[] = [];
        let invalidVar: string | null = null;
        for (const v of currentCalc.vars) {
          if (isSolver && v.name === targetSolveVar) continue;
          const p = parseNum(enteredByVar.get(v.name) ?? "");
          if (p === null) { invalidVar = v.name; break; }
          if (p === undefined) missing.push(v.name);
          else known[v.name] = p;
        }

        const angleBadge = currentCalc.angleUnit.toUpperCase();
        const invErr = invalidVar ? `ENTER A VALID NUMBER FOR ${invalidVar}` : "";
        const fmt = formatAstDisplay;
        const fnum = formatCalcNumber;
        if (!isSolver) {
          const eq = `OUTPUT = ${fmt(parsed.rhs)}`;
          const sub = `OUTPUT = ${fmt(parsed.rhs, known)}`;
          shell.setFormula(eq, sub);
          if (invErr) return setOut("INVALID INPUT", invErr, true);
          if (missing.length) return setOut(`OUTPUT (${angleBadge})`, `ENTER ${missing.join(", ")} TO CALCULATE`);
          const evalRes = evaluateAstNode(parsed.rhs, known, currentCalc.angleUnit);
          if (!evalRes.ok) return setOut("MATH WARNING", evalRes.error, true);
          const formatted = fnum(evalRes.value);
          setOut(`OUTPUT (${angleBadge})`, formatted);
          shell.setFormula(eq, `${sub} = ${formatted}`);
          return;
        }

        const tm = currentCalc.vars.find((v) => v.name === targetSolveVar);
        const heading = tm?.label ? `SOLVED ${targetSolveVar} — ${tm.label}` : `SOLVED ${targetSolveVar}`;
        const eq = `${fmt(parsed.lhs)} = ${fmt(parsed.rhs)}`;
        shell.setFormula(eq, `${fmt(parsed.lhs, known)} = ${fmt(parsed.rhs, known)}`);
        if (invErr) return setOut("INVALID INPUT", invErr, true);

        const gp = parseNum(startGuessRaw);
        if (gp === null) return setOut("INVALID START GUESS", "ENTER NUMERIC START GUESS OR LEAVE BLANK", true);
        if (missing.length) return setOut(`${heading} (${angleBadge})`, `ENTER ${missing.join(", ")} TO SOLVE ${targetSolveVar}`);

        const solved = solveEquationForVariable({
          lhs: parsed.lhs, rhs: parsed.rhs, targetVar: targetSolveVar,
          knownVars: known, angleUnit: currentCalc.angleUnit, allowNegative, initialGuess: gp ?? null
        });
        if (solved.multipleSolutionsPossible) ccSetHidden(multiRootBanner, false);
        if (!solved.ok || solved.root === undefined) {
          return setOut(`${heading} — NO VALID SOLUTION`, solved.error ?? "NO REAL SOLUTION FOUND", true);
        }

        const fullSubs = { ...known, [targetSolveVar]: solved.root };
        setOut(`${heading} (${angleBadge})`, `${fnum(solved.root)}${tm?.unit ? ` ${tm.unit}` : ""}`);
        shell.setFormula(eq, `${fmt(parsed.lhs, fullSubs)} = ${fmt(parsed.rhs, fullSubs)}`);
        backCheckEl.textContent = `LEFT SIDE = ${fnum(solved.leftValue ?? 0)} | RIGHT SIDE = ${fnum(solved.rightValue ?? 0)} \u2713`;
        ccSetHidden(backCheckEl, false);
      };

      const rebuildDom = (): void => {
        const isSolver = currentCalc.mode === "solver";
        handle.boxEl.setAttribute("aria-label", currentCalc.name);
        iconHost.innerHTML = "";
        iconHost.appendChild(createUiIcon(currentCalc.icon));
        titleText.textContent = currentCalc.name;
        modePill.textContent = `${isSolver ? "SOLVER" : "FORMULA"} \u2022 ${currentCalc.angleUnit.toUpperCase()}`;

        ccSetHidden(shell.purposeEl, !currentCalc.purpose);
        if (currentCalc.purpose) {
          setNonDanglingText(
            shell.purposeEl,
            toAviationSentenceCase(currentCalc.purpose)
          );
        } else {
          shell.purposeEl.textContent = "";
        }

        if (isSolver && !currentCalc.vars.some((v) => v.name === targetSolveVar)) {
          targetSolveVar = currentCalc.vars[0]?.name ?? "";
        }

        shell.inputsEl.innerHTML = "";
        if (currentCalc.vars.length === 0) {
          shell.inputsEl.appendChild(makeCcEl("div", "cc-vh", "NO VARIABLE INPUTS REQUIRED"));
        } else {
          for (const v of currentCalc.vars) {
            const isTarget = isSolver && v.name === targetSolveVar;
            const inputId = `inp-cc-var-${v.name}`;
            const unitPart = v.unit ? ` [${v.unit}]` : "";
            const controlRow = makeCcRow("cc-vr");
            const inp = makeCcInput(
              isTarget ? "" : (enteredByVar.get(v.name) ?? ""),
              isTarget ? undefined : (val) => { enteredByVar.set(v.name, val); evaluateWorkspace(); },
              isTarget ? `SOLVING FOR ${v.name}...` : v.unit ? `${v.name} (${v.unit})` : v.name,
              undefined, inputId, "cc-vi slashed-nums", undefined, true
            );
            inp.disabled = inp.readOnly = isTarget;
            controlRow.appendChild(inp);

            if (isSolver) {
              const solveBtn = makeCcBtn("", "cc-st", "SOLVE", () => {
                if (targetSolveVar !== v.name) { targetSolveVar = v.name; rebuildDom(); }
              }, `SOLVE FOR ${v.name}`);
              solveBtn.dataset.solveVar = v.name;
              ccSetPressed(solveBtn, isTarget);
              controlRow.appendChild(solveBtn);
            }
            const fieldWrap = makeCcField(v.label ? `${v.name} — ${v.label}${unitPart}` : `${v.name}${unitPart}`, controlRow, inputId, "field-group cc-vg");
            fieldWrap.dataset.varName = v.name;
            shell.inputsEl.appendChild(fieldWrap);
          }
        }

        if (isSolver) {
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
          shell.inputsEl.appendChild(solverOpts);
        }
        evaluateWorkspace();
      };

      unsubStore = onCustomCalcsChange(() => {
        const latest = getCustomCalcById(calcId);
        if (!latest) return handle.close();
        currentCalc = latest;
        rebuildDom();
      });
      rebuildDom();
    }
  });
}
