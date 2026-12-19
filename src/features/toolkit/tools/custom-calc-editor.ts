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
import {
  createSegmentedPillBar,
  mkBtn,
  mkEl,
  mkNd,
  mkRow,
  pairEls,
  setBtnActive,
  setHidden
} from "@features/toolkit/tool-shell";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { setNonLoginAutofillOff } from "@shared/ui/dom";
import { createUiIcon } from "@shared/ui/icons";
import { openConfirmModal, openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const KEYPAD_SPECS =
  "+ \u2212:- \u00d7:* \u00f7:/ ( ) ^ \u221a:SQRT( \u03c0:PI sin:SIN( cos:COS( tan:TAN(".split(" ");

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
  const inp = mkEl("input", cls, undefined, id);
  inp.type = "text";
  if (max) inp.maxLength = max;
  if (ph) inp.placeholder = ph;
  if (decimal) {
    inp.inputMode = "text";
    inp.autocapitalize = "off";
  }
  inp.setAttribute("autocorrect", "off");
  if (aria) inp.setAttribute("aria-label", aria);
  setNonLoginAutofillOff(inp);
  inp.spellcheck = false;
  inp.value = val;
  if (onInput) inp.addEventListener("input", () => onInput(inp.value));
  return inp;
}

export function makeCcField(
  labelText: string,
  child: HTMLElement,
  htmlFor?: string,
  cls = "field-group"
): HTMLDivElement {
  const label = mkEl("label", undefined, labelText);
  if (htmlFor) label.htmlFor = htmlFor;
  return pairEls(cls, label, child);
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
  for (const v of existing?.vars ?? [])
    varMetaMap.set(up(v.name), [v.label, v.unit, v.defaultValue ?? ""]);

  const buildVars = (): CustomCalcVariableMeta[] =>
    extractPreviewVariables(exprVal, mode).map((n) => {
      const [l = "", u = "", d = ""] = varMetaMap.get(n) ?? [];
      return {
        name: n,
        label: up(l),
        unit: up(u),
        ...(d.trim() ? { defaultValue: d.trim() } : {})
      };
    });

  const sig = (): string =>
    JSON.stringify([
      mode,
      angleUnit,
      icon,
      up(nameVal),
      up(purposeVal),
      up(normalizeFormulaExpressionText(exprVal)),
      mode === "formula" ? up(outLabelVal) : "",
      mode === "formula" ? up(outUnitVal) : "",
      buildVars()
    ]);

  const baseSig = sig();

  openCustomModal({
    id: "modal_custom_calc_editor",
    title: existing ? "EDIT FORMULA" : "NEW FORMULA",
    size: "md",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const guard = attachClass2BDirtyGuard(handle, () => sig() !== baseSig, {
        message: "DISCARD UNSAVED FORMULA CHANGES?",
        keepLabel: "KEEP EDITING",
        discardLabel: "DISCARD CHANGES"
      });
      const askDanger = (
        title: string,
        message: string,
        cancelLabel: string,
        confirmLabel: string
      ) =>
        openConfirmModal({
          title,
          message,
          cancelLabel,
          confirmLabel,
          tone: "danger",
          closeOnBackdrop: false
        });

      const stack = mkEl("div", "cc-es");
      const errBanner = mkEl("div", "cc-err hidden");
      const clearErr = (): void => {
        setHidden(errBanner, true);
        errBanner.textContent = "";
      };

      const modeSeg = createSegmentedPillBar<CustomCalcMode>(
        [
          { value: "formula", label: "FORMULA (Y = ...)", id: "btn-cc-mode-formula" },
          { value: "solver", label: "SOLVER (A = B)", id: "btn-cc-mode-solver" }
        ],
        mode,
        (m) => {
          mode = m;
          syncUi();
          renderVars();
          clearErr();
        }
      );
      const modeWrap = makeCcField("MODE", modeSeg.rowEl);

      const iconToggleBtn = mkBtn(
        "btn-secondary tool-min44",
        "",
        () => {
          iconPickerOpen = !iconPickerOpen;
          syncUi();
        },
        "btn-cc-icon-toggle",
        "CHOOSE TILE ICON"
      );
      const nameRow = pairEls(
        "cc-name-icon-row",
        makeCcField(
          "NAME",
          makeCcInput(
            nameVal,
            (v) => {
              nameVal = v;
            },
            "E.G. AERODYNAMIC SMOOTHNESS",
            MAX_CUSTOM_CALC_NAME_LEN,
            "inp-cc-name"
          ),
          "inp-cc-name"
        ),
        iconToggleBtn
      );

      const iconGrid = mkEl("div", "cc-ig hidden", undefined, "cc-icon-grid");
      const iconBtns = CUSTOM_CALC_ICONS.map((ic) => {
        const btn = mkBtn(
          "cc-ib",
          "",
          () => {
            icon = ic;
            iconPickerOpen = false;
            syncUi();
          },
          undefined,
          `ICON ${ic.toUpperCase()}`
        );
        btn.dataset.iconId = ic;
        btn.appendChild(createUiIcon(ic));
        iconGrid.appendChild(btn);
        return btn;
      });
      const nameBlock = pairEls("field-group", nameRow, iconGrid);

      const exprInp = makeCcInput(
        exprVal,
        (v) => {
          exprVal = v;
          syncUi();
          renderVars();
          clearErr();
        },
        undefined,
        MAX_FORMULA_EXPR_LEN,
        "inp-cc-expr",
        "cc-ei slashed-nums"
      );
      const insertToken = (ins: string): void => {
        const s = exprInp.selectionStart ?? exprInp.value.length;
        const e = exprInp.selectionEnd ?? exprInp.value.length;
        const next = `${exprInp.value.slice(0, s)}${ins}${exprInp.value.slice(e)}`.slice(
          0,
          MAX_FORMULA_EXPR_LEN
        );
        exprInp.value = exprVal = next;
        const c = Math.min(next.length, s + ins.length);
        exprInp.focus();
        exprInp.setSelectionRange(c, c);
        syncUi();
        renderVars();
        clearErr();
      };

      const exprLabel = mkEl("label", undefined, "FORMULA (Y = ...)");
      exprLabel.htmlFor = "inp-cc-expr";
      const eqChip = mkBtn(
        "btn-secondary btn-xs tool-min44 hidden",
        "INSERT =",
        () => insertToken(" = "),
        "btn-cc-chip-eq"
      );
      eqChip.dataset.chipInsert = "=";
      const exprHead = mkRow("tool-head-row", exprLabel, eqChip);

      const keypadEl = mkEl("div", "cc-kp");
      for (const spec of KEYPAD_SPECS) {
        const [lbl = "", rawIns] = spec.split(":");
        const ins = rawIns ?? lbl;
        const cBtn = mkBtn("cc-mc", lbl, () => insertToken(ins));
        cBtn.dataset.chipInsert = ins.trim();
        keypadEl.appendChild(cBtn);
      }
      const exprField = pairEls("field-group", exprHead, exprInp, keypadEl);

      const angleSeg = createSegmentedPillBar<CustomCalcAngleUnit>(
        [
          { value: "deg", label: "DEG", id: "btn-cc-angle-deg" },
          { value: "rad", label: "RAD", id: "btn-cc-angle-rad" }
        ],
        angleUnit,
        (u) => {
          angleUnit = u;
          syncUi();
        }
      );
      const angleWrap = makeCcField("ANGLE", angleSeg.rowEl);
      angleWrap.id = "cc-angle-field";

      const outMetaRow = pairEls(
        "tool-pair-2",
        makeCcField(
          "OUTPUT LABEL (OPTIONAL)",
          makeCcInput(
            outLabelVal,
            (v) => {
              outLabelVal = v;
            },
            "E.G. RATIO",
            MAX_CUSTOM_CALC_VAR_LABEL_LEN,
            "inp-cc-out-label"
          ),
          "inp-cc-out-label"
        ),
        makeCcField(
          "OUTPUT UNIT (OPTIONAL)",
          makeCcInput(
            outUnitVal,
            (v) => {
              outUnitVal = v;
            },
            "E.G. %",
            MAX_CUSTOM_CALC_VAR_UNIT_LEN,
            "inp-cc-out-unit"
          ),
          "inp-cc-out-unit"
        )
      );
      outMetaRow.id = "cc-output-meta-row";

      const varsListEl = mkEl("div", "cc-vl");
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
          varsListEl.appendChild(
            mkNd("cc-vh", "TYPE VARIABLES IN FORMULA ABOVE TO ADD LABELS, UNITS & DEFAULTS")
          );
          return;
        }
        for (const vn of vars) {
          const [curL, curU, curD] = varMetaMap.get(vn) ?? ["", "", ""];
          const block = pairEls(
            "cc-vblock",
            pairEls(
              "cc-ver-top",
              mkEl("span", "pill cc-vp", vn),
              makeCcInput(
                curL,
                (v) => setVarMeta(vn, 0, v),
                "E.G. STEP HEIGHT",
                MAX_CUSTOM_CALC_VAR_LABEL_LEN,
                undefined,
                "cc-vli",
                `${vn} LABEL`
              )
            ),
            pairEls(
              "tool-pair-2",
              makeCcInput(
                curU,
                (v) => setVarMeta(vn, 1, v),
                "UNIT (E.G. IN)",
                MAX_CUSTOM_CALC_VAR_UNIT_LEN,
                undefined,
                "cc-vui",
                `${vn} UNIT`
              ),
              makeCcInput(
                curD,
                (v) => setVarMeta(vn, 2, v),
                "DEFAULT (OPTIONAL)",
                MAX_CUSTOM_CALC_VAR_DEFAULT_LEN,
                undefined,
                "cc-vdi slashed-nums",
                `${vn} DEFAULT`,
                true
              )
            )
          );
          block.dataset.varName = vn;
          varsListEl.appendChild(block);
        }
      };

      const purposeField = makeCcField(
        "PURPOSE (OPTIONAL)",
        makeCcInput(
          purposeVal,
          (v) => {
            purposeVal = v;
          },
          "E.G. STEP / GAP RATIO",
          MAX_CUSTOM_CALC_PURPOSE_LEN,
          "inp-cc-purpose"
        ),
        "inp-cc-purpose"
      );

      const syncUi = (): void => {
        const isS = mode === "solver";
        modeSeg.setActive(mode);
        angleSeg.setActive(angleUnit);
        iconToggleBtn.replaceChildren(createUiIcon(icon));
        iconToggleBtn.setAttribute("aria-expanded", String(iconPickerOpen));
        setHidden(iconGrid, !iconPickerOpen);
        for (const b of iconBtns) setBtnActive(b, b.dataset.iconId === icon);
        exprLabel.textContent = isS ? "EQUATION (A = B)" : "FORMULA (Y = ...)";
        exprInp.placeholder = isS ? "E.G. TW * (L + EXT) = TA * L" : "E.G. (GAP / STEP) * 100";
        setHidden(eqChip, !isS);
        setHidden(outMetaRow, isS);
        setHidden(angleWrap, !expressionUsesTrig(exprVal));
      };

      stack.append(
        modeWrap,
        nameBlock,
        exprField,
        angleWrap,
        outMetaRow,
        varsField,
        purposeField,
        errBanner
      );

      if (existing) {
        stack.appendChild(
          pairEls(
            "cc-dz",
            mkBtn(
              "btn-secondary btn-full",
              "DELETE FORMULA",
              () => {
                void askDanger(
                  "DELETE FORMULA",
                  `DELETE "${existing.name}"?`,
                  "CANCEL",
                  "DELETE FORMULA"
                ).then(async (ok) => {
                  if (!ok) return;
                  await deleteCustomCalc(existing.id);
                  guard.closeCleanly();
                  showToast("FORMULA DELETED", "info");
                });
              },
              "btn-cc-delete-formula"
            )
          )
        );
      }

      const saveBtn = mkBtn(
        "btn-primary",
        "SAVE FORMULA",
        () => {
          void (async () => {
            saveBtn.disabled = true;
            try {
              const res = await saveCustomCalc(
                {
                  name: nameVal,
                  purpose: purposeVal,
                  icon,
                  mode,
                  angleUnit,
                  expression: exprVal,
                  vars: buildVars(),
                  ...(mode === "formula" && outLabelVal.trim() ? { outputLabel: outLabelVal } : {}),
                  ...(mode === "formula" && outUnitVal.trim() ? { outputUnit: outUnitVal } : {})
                },
                existing?.id
              );
              if (!res.ok) {
                setNonDanglingText(errBanner, res.error);
                setHidden(errBanner, false);
                return showToast(res.error, "error");
              }
              guard.closeCleanly();
              showToast("FORMULA SAVED", "success");
            } finally {
              saveBtn.disabled = false;
            }
          })();
        },
        "btn-cc-editor-save"
      );
      const actionsRow = pairEls(
        "modal-actions",
        mkBtn("btn-secondary", "CANCEL", guard.requestClose, "btn-cc-editor-cancel"),
        saveBtn
      );
      bodyEl.append(stack, actionsRow);
      syncUi();
      renderVars();
    }
  });
}
