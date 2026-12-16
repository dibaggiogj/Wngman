import {
  CUSTOM_CALC_ICONS,
  extractPreviewVariables,
  MAX_FORMULA_EXPR_LEN,
  type CustomCalcAngleUnit,
  type CustomCalcIconId,
  type CustomCalcMode
} from "@entities/toolkit/custom-calc-math";
import { expressionUsesTrig } from "@entities/toolkit/custom-calc-parser";
import {
  deleteCustomCalc,
  MAX_CUSTOM_CALC_NAME_LEN,
  MAX_CUSTOM_CALC_PURPOSE_LEN,
  MAX_CUSTOM_CALC_VAR_DEFAULT_LEN,
  MAX_CUSTOM_CALC_VAR_LABEL_LEN,
  MAX_CUSTOM_CALC_VAR_UNIT_LEN,
  normalizeFormulaExpressionText,
  saveCustomCalc,
  type CustomCalcRecord,
  type CustomCalcVariableMeta
} from "@entities/toolkit/custom-calcs";
import { createUiIcon } from "@shared/ui/icons";
import { openConfirmModal, openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const KEYPAD_SPECS = "+ \u2212:- \u00d7:* \u00f7:/ ( ) ^ \u221a:SQRT( \u03c0:PI sin:SIN( cos:COS( tan:TAN(".split(" ");

export function makeCcEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (id) el.id = id;
  if (text) el.textContent = text;
  return el;
}

export const makeCcDiv = (cls: string, id?: string): HTMLDivElement => makeCcEl("div", cls, undefined, id);

export function makeCcNd(cls: string, txt: string, id?: string): HTMLDivElement {
  const d = makeCcDiv(cls, id);
  setNonDanglingText(d, txt);
  return d;
}

export function makeCcRow(cls: string): HTMLDivElement {
  const d = makeCcDiv(cls);
  d.dataset.singleRow = "true";
  return d;
}

export function ccSetPressed(b: HTMLButtonElement, on: boolean): void {
  b.classList.toggle("active", on);
  b.setAttribute("aria-pressed", String(on));
}

export const ccSetHidden = (el: HTMLElement, hide: boolean): void => {
  el.classList.toggle("hidden", hide);
};

export function makeCcBtn(
  id: string,
  cls: string,
  label: string,
  onClick: () => void,
  aria?: string
): HTMLButtonElement {
  const btn = makeCcEl("button", cls, label || undefined, id || undefined);
  btn.type = "button";
  if (aria) btn.setAttribute("aria-label", aria);
  btn.addEventListener("click", onClick);
  return btn;
}

export function makeCcInput(
  val: string,
  onInput: ((v: string) => void) | undefined,
  ph?: string,
  max?: number,
  id?: string,
  cls?: string,
  aria?: string,
  decimal?: boolean
): HTMLInputElement {
  const inp = makeCcEl("input", cls, undefined, id);
  inp.type = "text";
  if (max) inp.maxLength = max;
  if (ph) inp.placeholder = ph;
  if (decimal) {
    inp.inputMode = "text";
    inp.autocapitalize = "off";
  }
  inp.setAttribute("autocorrect", "off");
  if (aria) inp.setAttribute("aria-label", aria);
  inp.autocomplete = "off";
  inp.spellcheck = false;
  inp.value = val;
  if (onInput) inp.addEventListener("input", () => onInput(inp.value));
  return inp;
}

export function makeCcField(labelText: string, child: HTMLElement, htmlFor?: string, cls = "field-group"): HTMLDivElement {
  const wrap = makeCcDiv(cls);
  const label = makeCcEl("label", undefined, labelText);
  if (htmlFor) label.htmlFor = htmlFor;
  wrap.append(label, child);
  return wrap;
}

export function openCustomCalcEditorModal(existing?: CustomCalcRecord): void {
  let mode: CustomCalcMode = existing?.mode ?? "formula";
  let angleUnit: CustomCalcAngleUnit = existing?.angleUnit ?? "deg";
  let icon: CustomCalcIconId = existing?.icon ?? "fx";
  let iconPickerOpen = false;
  let nameVal = existing?.name ?? "";
  let purposeVal = existing?.purpose ?? "";
  let exprVal = existing?.expression ?? "";
  let outLabelVal = existing?.outputLabel ?? "";
  let outUnitVal = existing?.outputUnit ?? "";
  const up = (s: string): string => s.trim().toUpperCase();

  const varMetaMap = new Map<string, [string, string, string]>();
  for (const v of existing?.vars ?? []) varMetaMap.set(up(v.name), [v.label, v.unit, v.defaultValue ?? ""]);

  const buildVars = (): CustomCalcVariableMeta[] =>
    extractPreviewVariables(exprVal, mode).map((n) => {
      const [l = "", u = "", d = ""] = varMetaMap.get(n) ?? [];
      return { name: n, label: up(l), unit: up(u), ...(d.trim() ? { defaultValue: d.trim() } : {}) };
    });

  const sig = (): string =>
    JSON.stringify([
      mode, angleUnit, icon, up(nameVal), up(purposeVal), up(normalizeFormulaExpressionText(exprVal)),
      mode === "formula" ? up(outLabelVal) : "", mode === "formula" ? up(outUnitVal) : "", buildVars()
    ]);

  const baseSig = sig();
  let allowClose = false;
  let guardOpen = false;

  openCustomModal({
    id: "modal_custom_calc_editor",
    title: existing ? "EDIT FORMULA" : "NEW FORMULA",
    size: "md",
    closeOnBackdrop: false,
    closeOnEscape: false,
    render: (bodyEl, handle) => {
      const onKey = (ev: KeyboardEvent): void => {
        if (ev.key === "Escape" && handle.overlayEl.isConnected && !guardOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          requestClose();
        }
      };
      const closeNow = (): void => {
        allowClose = true;
        window.removeEventListener("keydown", onKey, true);
        handle.close();
      };
      const askDanger = (title: string, message: string, cancelLabel: string, confirmLabel: string) =>
        openConfirmModal({ title, message, cancelLabel, confirmLabel, tone: "danger", closeOnBackdrop: false });

      const requestClose = (): void => {
        if (allowClose || sig() === baseSig) return closeNow();
        if (guardOpen) return;
        guardOpen = true;
        void askDanger("DISCARD UNSAVED FORMULA", "DISCARD UNSAVED FORMULA CHANGES?", "KEEP EDITING", "DISCARD CHANGES")
          .then((ok) => { guardOpen = false; if (ok) closeNow(); });
      };

      handle.boxEl.querySelector(".modal-close-x")?.addEventListener("click", (ev) => {
        ev.stopImmediatePropagation();
        requestClose();
      }, true);
      handle.overlayEl.addEventListener("click", (ev) => {
        if (ev.target === handle.overlayEl && sig() === baseSig) closeNow();
      });
      window.addEventListener("keydown", onKey, true);

      const stack = makeCcDiv("cc-es");
      const errBanner = makeCcDiv("cc-err hidden");
      const clearErr = (): void => { ccSetHidden(errBanner, true); errBanner.textContent = ""; };

      const makeSeg2 = (lbl: string, idA: string, txtA: string, onA: () => void, idB: string, txtB: string, onB: () => void) => {
        const row = makeCcRow("q19-tabs-2");
        const a = makeCcBtn(idA, "q19-tab-btn", txtA, onA);
        const b = makeCcBtn(idB, "q19-tab-btn", txtB, onB);
        row.append(a, b);
        return [makeCcField(lbl, row), a, b] as const;
      };

      const setMode = (m: CustomCalcMode): void => { mode = m; syncUi(); renderVars(); clearErr(); };
      const [modeWrap, modeBtnF, modeBtnS] = makeSeg2(
        "MODE", "btn-cc-mode-formula", "FORMULA (Y = ...)", () => setMode("formula"),
        "btn-cc-mode-solver", "SOLVER (A = B)", () => setMode("solver")
      );

      const nameBlock = makeCcDiv("field-group");
      const nameRow = makeCcDiv("cc-name-icon-row");
      const iconToggleBtn = makeCcBtn("btn-cc-icon-toggle", "btn-secondary tool-min44", "", () => {
        iconPickerOpen = !iconPickerOpen;
        syncUi();
      }, "CHOOSE TILE ICON");
      nameRow.append(
        makeCcField("NAME", makeCcInput(nameVal, (v) => { nameVal = v; }, "E.G. AERODYNAMIC SMOOTHNESS", MAX_CUSTOM_CALC_NAME_LEN, "inp-cc-name"), "inp-cc-name"),
        iconToggleBtn
      );

      const iconGrid = makeCcDiv("cc-ig hidden", "cc-icon-grid");
      const iconBtns = CUSTOM_CALC_ICONS.map((ic) => {
        const btn = makeCcBtn("", "cc-ib", "", () => { icon = ic; iconPickerOpen = false; syncUi(); }, `ICON ${ic.toUpperCase()}`);
        btn.dataset.iconId = ic;
        btn.appendChild(createUiIcon(ic));
        iconGrid.appendChild(btn);
        return btn;
      });
      nameBlock.append(nameRow, iconGrid);

      const exprInp = makeCcInput(
        exprVal, (v) => { exprVal = v; syncUi(); renderVars(); clearErr(); },
        undefined, MAX_FORMULA_EXPR_LEN, "inp-cc-expr", "cc-ei slashed-nums"
      );
      const insertToken = (ins: string): void => {
        const s = exprInp.selectionStart ?? exprInp.value.length;
        const e = exprInp.selectionEnd ?? exprInp.value.length;
        const next = `${exprInp.value.slice(0, s)}${ins}${exprInp.value.slice(e)}`.slice(0, MAX_FORMULA_EXPR_LEN);
        exprInp.value = exprVal = next;
        const c = Math.min(next.length, s + ins.length);
        exprInp.focus();
        exprInp.setSelectionRange(c, c);
        syncUi();
        renderVars();
        clearErr();
      };

      const exprField = makeCcDiv("field-group");
      const exprHead = makeCcRow("tool-head-row");
      const exprLabel = makeCcEl("label", undefined, "FORMULA (Y = ...)");
      exprLabel.htmlFor = "inp-cc-expr";
      const eqChip = makeCcBtn("btn-cc-chip-eq", "btn-secondary btn-xs tool-min44 hidden", "INSERT =", () => insertToken(" = "));
      eqChip.dataset.chipInsert = "=";
      exprHead.append(exprLabel, eqChip);

      const keypadEl = makeCcDiv("cc-kp");
      for (const spec of KEYPAD_SPECS) {
        const [lbl = "", rawIns] = spec.split(":");
        const ins = rawIns ?? lbl;
        const cBtn = makeCcBtn("", "cc-mc", lbl, () => insertToken(ins));
        cBtn.dataset.chipInsert = ins.trim();
        keypadEl.appendChild(cBtn);
      }
      exprField.append(exprHead, exprInp, keypadEl);

      const [angleWrap, angleBtnD, angleBtnR] = makeSeg2(
        "ANGLE", "btn-cc-angle-deg", "DEG", () => { angleUnit = "deg"; syncUi(); },
        "btn-cc-angle-rad", "RAD", () => { angleUnit = "rad"; syncUi(); }
      );
      angleWrap.id = "cc-angle-field";

      const outMetaRow = makeCcDiv("tool-pair-2", "cc-output-meta-row");
      outMetaRow.append(
        makeCcField("OUTPUT LABEL (OPTIONAL)", makeCcInput(outLabelVal, (v) => { outLabelVal = v; }, "E.G. RATIO", MAX_CUSTOM_CALC_VAR_LABEL_LEN, "inp-cc-out-label"), "inp-cc-out-label"),
        makeCcField("OUTPUT UNIT (OPTIONAL)", makeCcInput(outUnitVal, (v) => { outUnitVal = v; }, "E.G. %", MAX_CUSTOM_CALC_VAR_UNIT_LEN, "inp-cc-out-unit"), "inp-cc-out-unit")
      );

      const varsListEl = makeCcDiv("cc-vl");
      const varsField = makeCcField("VARIABLES", varsListEl);
      const setVarMeta = (vn: string, idx: 0 | 1 | 2, val: string): void => {
        const cur: [string, string, string] = [...(varMetaMap.get(vn) ?? ["", "", ""])];
        cur[idx] = val;
        varMetaMap.set(vn, cur);
      };

      const renderVars = (): void => {
        const vars = extractPreviewVariables(exprVal, mode);
        varsListEl.replaceChildren();
        if (!vars.length) {
          varsListEl.appendChild(makeCcNd("cc-vh", "TYPE VARIABLES IN FORMULA ABOVE TO ADD LABELS, UNITS & DEFAULTS"));
          return;
        }
        for (const vn of vars) {
          const [curL, curU, curD] = varMetaMap.get(vn) ?? ["", "", ""];
          const block = makeCcDiv("cc-vblock");
          block.dataset.varName = vn;
          const topRow = makeCcDiv("cc-ver-top");
          topRow.append(
            makeCcEl("span", "pill cc-vp", vn),
            makeCcInput(curL, (v) => setVarMeta(vn, 0, v), "E.G. STEP HEIGHT", MAX_CUSTOM_CALC_VAR_LABEL_LEN, undefined, "cc-vli", `${vn} LABEL`)
          );
          const botRow = makeCcDiv("tool-pair-2");
          botRow.append(
            makeCcInput(curU, (v) => setVarMeta(vn, 1, v), "UNIT (E.G. IN)", MAX_CUSTOM_CALC_VAR_UNIT_LEN, undefined, "cc-vui", `${vn} UNIT`),
            makeCcInput(curD, (v) => setVarMeta(vn, 2, v), "DEFAULT (OPTIONAL)", MAX_CUSTOM_CALC_VAR_DEFAULT_LEN, undefined, "cc-vdi slashed-nums", `${vn} DEFAULT`, true)
          );
          block.append(topRow, botRow);
          varsListEl.appendChild(block);
        }
      };

      const purposeField = makeCcField(
        "PURPOSE (OPTIONAL)",
        makeCcInput(purposeVal, (v) => { purposeVal = v; }, "E.G. STEP / GAP RATIO", MAX_CUSTOM_CALC_PURPOSE_LEN, "inp-cc-purpose"),
        "inp-cc-purpose"
      );

      const syncUi = (): void => {
        const isS = mode === "solver";
        ccSetPressed(modeBtnF, !isS);
        ccSetPressed(modeBtnS, isS);
        ccSetPressed(angleBtnD, angleUnit === "deg");
        ccSetPressed(angleBtnR, angleUnit === "rad");
        iconToggleBtn.replaceChildren(createUiIcon(icon));
        iconToggleBtn.setAttribute("aria-expanded", String(iconPickerOpen));
        ccSetHidden(iconGrid, !iconPickerOpen);
        for (const b of iconBtns) ccSetPressed(b, b.dataset.iconId === icon);
        exprLabel.textContent = isS ? "EQUATION (A = B)" : "FORMULA (Y = ...)";
        exprInp.placeholder = isS ? "E.G. TW * (L + EXT) = TA * L" : "E.G. (GAP / STEP) * 100";
        ccSetHidden(eqChip, !isS);
        ccSetHidden(outMetaRow, isS);
        ccSetHidden(angleWrap, !expressionUsesTrig(exprVal));
      };

      stack.append(modeWrap, nameBlock, exprField, angleWrap, outMetaRow, varsField, purposeField, errBanner);

      if (existing) {
        const dz = makeCcDiv("cc-dz");
        dz.appendChild(
          makeCcBtn("btn-cc-delete-formula", "btn-secondary btn-full", "DELETE FORMULA", () => {
            void askDanger("DELETE FORMULA", `DELETE "${existing.name}"?`, "CANCEL", "DELETE FORMULA").then(async (ok) => {
              if (!ok) return;
              await deleteCustomCalc(existing.id);
              closeNow();
              showToast("FORMULA DELETED", "info");
            });
          })
        );
        stack.appendChild(dz);
      }

      const footer = makeCcDiv("modal-actions");
      const saveBtn = makeCcBtn("btn-cc-editor-save", "btn-primary", "SAVE FORMULA", () => {
        void (async () => {
          saveBtn.disabled = true;
          try {
            const res = await saveCustomCalc(
              {
                name: nameVal, purpose: purposeVal, icon, mode, angleUnit, expression: exprVal, vars: buildVars(),
                ...(mode === "formula" && outLabelVal.trim() ? { outputLabel: outLabelVal } : {}),
                ...(mode === "formula" && outUnitVal.trim() ? { outputUnit: outUnitVal } : {})
              },
              existing?.id
            );
            if (!res.ok) {
              setNonDanglingText(errBanner, res.error);
              ccSetHidden(errBanner, false);
              return showToast(res.error, "error");
            }
            closeNow();
            showToast("FORMULA SAVED", "success");
          } finally {
            saveBtn.disabled = false;
          }
        })();
      });
      footer.append(makeCcBtn("btn-cc-editor-cancel", "btn-secondary", "CANCEL", requestClose), saveBtn);
      stack.appendChild(footer);
      bodyEl.appendChild(stack);
      syncUi();
      renderVars();
    }
  });
}
