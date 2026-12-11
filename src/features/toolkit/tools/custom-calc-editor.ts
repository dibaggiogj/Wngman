import {
  CUSTOM_CALC_ICONS,
  extractPreviewVariables,
  MAX_FORMULA_EXPR_LEN,
  type CustomCalcAngleUnit,
  type CustomCalcIconId,
  type CustomCalcMode
} from "@entities/toolkit/custom-calc-math";
import {
  deleteCustomCalc,
  MAX_CUSTOM_CALC_NAME_LEN,
  MAX_CUSTOM_CALC_PURPOSE_LEN,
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

const KEYPAD_SPECS = "+ - \u00d7:* \u00f7:/ ( ) ^ \u221a:SQRT( \u03c0:PI sin:SIN( cos:COS( tan:TAN( =:_=_".split(" ");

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

export function makeCcDiv(cls: string, id?: string): HTMLDivElement {
  return makeCcEl("div", cls, undefined, id);
}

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

export function ccSetHidden(el: HTMLElement, hide: boolean): void {
  el.classList.toggle("hidden", hide);
}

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
    inp.setAttribute("autocorrect", "off");
  }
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
  let nameVal = existing?.name ?? "";
  let purposeVal = existing?.purpose ?? "";
  let exprVal = existing?.expression ?? "";
  const up = (s: string): string => s.trim().toUpperCase();

  const varMetaMap = new Map<string, [string, string]>();
  for (const v of existing?.vars ?? []) varMetaMap.set(up(v.name), [v.label, v.unit]);

  const buildVars = (): CustomCalcVariableMeta[] =>
    extractPreviewVariables(exprVal, mode).map((n) => {
      const m = varMetaMap.get(n);
      return { name: n, label: up(m?.[0] ?? ""), unit: up(m?.[1] ?? "") };
    });

  const sig = (): string =>
    JSON.stringify([mode, angleUnit, icon, up(nameVal), up(purposeVal), up(normalizeFormulaExpressionText(exprVal)), buildVars()]);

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
      const askDanger = (title: string, message: string, cancelLabel: string, confirmLabel: string): Promise<boolean> =>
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
      const showErr = (msg: string): void => {
        setNonDanglingText(errBanner, msg);
        ccSetHidden(errBanner, false);
        showToast(msg, "error");
      };

      const makeSeg2 = (lbl: string, idA: string, txtA: string, onA: () => void, idB: string, txtB: string, onB: () => void) => {
        const row = makeCcRow("cc-seg-2");
        const a = makeCcBtn(idA, "toolbox-seg-btn", txtA, onA);
        const b = makeCcBtn(idB, "toolbox-seg-btn", txtB, onB);
        row.append(a, b);
        return [makeCcField(lbl, row), a, b] as const;
      };

      const setMode = (m: CustomCalcMode): void => { mode = m; syncUi(); renderVars(); clearErr(); };
      const [modeWrap, modeBtnF, modeBtnS] = makeSeg2("EQUATION MODE", "btn-cc-mode-formula", "OUTPUT = ...", () => setMode("formula"), "btn-cc-mode-solver", "LHS = RHS", () => setMode("solver"));

      const nameField = makeCcField("NAME", makeCcInput(nameVal, (v) => { nameVal = v; }, "AERODYNAMIC SMOOTHNESS", MAX_CUSTOM_CALC_NAME_LEN, "inp-cc-name"), "inp-cc-name");
      const purposeField = makeCcField("PURPOSE (OPTIONAL)", makeCcInput(purposeVal, (v) => { purposeVal = v; }, "STEP / GAP RATIO", MAX_CUSTOM_CALC_PURPOSE_LEN, "inp-cc-purpose"), "inp-cc-purpose");

      const iconAngleRow = makeCcDiv("cc-mg");
      const iconGrid = makeCcDiv("cc-ig");
      const iconBtns: HTMLButtonElement[] = [];
      for (const ic of CUSTOM_CALC_ICONS) {
        const btn = makeCcBtn("", "cc-ib", "", () => { icon = ic; syncUi(); }, `ICON ${ic.toUpperCase()}`);
        btn.dataset.iconId = ic;
        btn.appendChild(createUiIcon(ic));
        iconBtns.push(btn);
        iconGrid.appendChild(btn);
      }

      const [angleWrap, angleBtnD, angleBtnR] = makeSeg2("TRIG ANGLE UNIT", "btn-cc-angle-deg", "DEG", () => { angleUnit = "deg"; syncUi(); }, "btn-cc-angle-rad", "RAD", () => { angleUnit = "rad"; syncUi(); });
      iconAngleRow.append(makeCcField("TILE ICON", iconGrid), angleWrap);

      const exprInp = makeCcInput(exprVal, (v) => { exprVal = v; renderVars(); clearErr(); }, undefined, MAX_FORMULA_EXPR_LEN, "inp-cc-expr", "cc-ei slashed-nums");
      const exprField = makeCcField("FORMULA (OUTPUT = ...)", exprInp, "inp-cc-expr");
      const exprLabel = exprField.firstElementChild as HTMLLabelElement;

      const keypadEl = makeCcDiv("cc-kp");
      keypadEl.setAttribute("role", "group");
      keypadEl.setAttribute("aria-label", "MATH KEYPAD");

      let eqChip: HTMLButtonElement | null = null;
      for (const spec of KEYPAD_SPECS) {
        const [lbl = "", rawIns] = spec.split(":");
        const ins = (rawIns ?? lbl).replace(/_/g, " ");
        const isEq = lbl === "=";
        const cBtn = makeCcBtn(isEq ? "btn-cc-chip-eq" : "", "cc-mc", lbl, () => {
          const s = exprInp.selectionStart ?? exprInp.value.length;
          const e = exprInp.selectionEnd ?? exprInp.value.length;
          const next = `${exprInp.value.slice(0, s)}${ins}${exprInp.value.slice(e)}`.slice(0, MAX_FORMULA_EXPR_LEN);
          exprInp.value = exprVal = next;
          const c = Math.min(next.length, s + ins.length);
          exprInp.focus();
          exprInp.setSelectionRange(c, c);
          renderVars();
          clearErr();
        });
        cBtn.dataset.chipInsert = ins.trim();
        if (isEq) eqChip = cBtn;
        keypadEl.appendChild(cBtn);
      }
      exprField.appendChild(keypadEl);

      const varsListEl = makeCcDiv("cc-vl");
      const varsField = makeCcField("VARIABLES (OPTIONAL LABELS & UNITS)", varsListEl);
      const setVarMeta = (vn: string, idx: 0 | 1, val: string): void => {
        const cur: [string, string] = [...(varMetaMap.get(vn) ?? ["", ""])];
        cur[idx] = val;
        varMetaMap.set(vn, cur);
      };

      const renderVars = (): void => {
        const vars = extractPreviewVariables(exprVal, mode);
        varsListEl.innerHTML = "";
        if (!vars.length) {
          varsListEl.appendChild(makeCcNd("cc-vh", "ENTER VARIABLES IN FORMULA TO ADD LABELS & UNITS"));
          return;
        }
        for (const vn of vars) {
          const [curL, curU] = varMetaMap.get(vn) ?? ["", ""];
          const row = makeCcDiv("cc-ver");
          row.dataset.varName = vn;
          row.append(
            makeCcEl("span", "pill pill-amber cc-vp", vn),
            makeCcInput(curL, (v) => setVarMeta(vn, 0, v), "LABEL", MAX_CUSTOM_CALC_VAR_LABEL_LEN, undefined, "cc-vli", `${vn} LABEL`),
            makeCcInput(curU, (v) => setVarMeta(vn, 1, v), "UNIT", MAX_CUSTOM_CALC_VAR_UNIT_LEN, undefined, "cc-vui", `${vn} UNIT`)
          );
          varsListEl.appendChild(row);
        }
      };

      const syncUi = (): void => {
        const isS = mode === "solver";
        ccSetPressed(modeBtnF, !isS);
        ccSetPressed(modeBtnS, isS);
        ccSetPressed(angleBtnD, angleUnit === "deg");
        ccSetPressed(angleBtnR, angleUnit === "rad");
        for (const b of iconBtns) ccSetPressed(b, b.dataset.iconId === icon);
        exprLabel.textContent = isS ? "EQUATION (LHS = RHS)" : "FORMULA (OUTPUT = ...)";
        exprInp.placeholder = isS ? "TW * (L + EXT) = TA * L" : "(GAP / STEP) * 100";
        if (eqChip) ccSetHidden(eqChip, !isS);
      };

      stack.append(modeWrap, nameField, purposeField, iconAngleRow, exprField, varsField, errBanner);

      if (existing) {
        const dz = makeCcDiv("cc-dz");
        dz.appendChild(makeCcBtn("btn-cc-delete-formula", "btn-danger btn-full", "DELETE FORMULA", () => {
          void askDanger("DELETE FORMULA", `DELETE "${existing.name}"?`, "CANCEL", "DELETE FORMULA").then(async (ok) => {
            if (!ok) return;
            await deleteCustomCalc(existing.id);
            closeNow();
            showToast("FORMULA DELETED", "info");
          });
        }));
        stack.appendChild(dz);
      }

      const footer = makeCcDiv("modal-actions");
      const saveBtn = makeCcBtn("btn-cc-editor-save", "btn-primary", "SAVE FORMULA", () => {
        void (async () => {
          saveBtn.disabled = true;
          try {
            const res = await saveCustomCalc({ name: nameVal, purpose: purposeVal, icon, mode, angleUnit, expression: exprVal, vars: buildVars() }, existing?.id);
            if (!res.ok) return showErr(res.error);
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
