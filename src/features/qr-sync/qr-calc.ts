import { expressionUsesTrig, type CustomCalcIconId } from "@entities/toolkit/custom-calc-parser";
import { cleanToolkitUpper } from "@entities/toolkit/presets";
import {
  ensureCustomCalcsLoaded,
  findCustomCalcByName,
  getCustomCalcById,
  importCustomCalcWithResolution,
  validateAndSanitizeCustomCalcDraft,
  type CustomCalcDraft,
  type CustomCalcRecord
} from "@entities/toolkit/custom-calcs";
import { openQrShareCodeModal } from "@features/qr-sync/qr-modals";
import {
  getUtf8ByteLength,
  packCompressedJson,
  unpackCompressedJson
} from "@features/qr-sync/qr-payloads";
import { LIMITS } from "@shared/config/constants";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export const CUSTOM_CALC_QR_PREFIX = "DLCALC1:" as const;

const ALLOWED_WIRE_KEYS = new Set(["v", "n", "p", "i", "m", "u", "x", "k", "ol", "ou"]);
const fail = (error: string) => ({ ok: false as const, error });
const prefixLen = (t: string): number =>
  t.startsWith(CUSTOM_CALC_QR_PREFIX) ? CUSTOM_CALC_QR_PREFIX.length : 0;

export function isCustomCalcQrText(raw: string): boolean {
  return prefixLen(raw.trim()) > 0;
}

export function encodeCustomCalcQrPayload(calc: CustomCalcDraft): string {
  const up = (s: string): string => cleanToolkitUpper(s, 96);
  const k = calc.vars
    .filter((v) => Boolean(v.label || v.unit || v.defaultValue))
    .map((v): string[] =>
      v.defaultValue
        ? [up(v.name), up(v.label), up(v.unit), v.defaultValue.trim()]
        : [up(v.name), up(v.label), up(v.unit)]
    );
  const w: Record<string, unknown> = { v: 1, n: up(calc.name), x: calc.expression.trim() };
  if (calc.purpose.trim()) w.p = up(calc.purpose);
  if (calc.icon !== "fx") w.i = calc.icon;
  if (calc.mode === "solver") w.m = "s";
  if (calc.angleUnit === "rad") w.u = "r";
  if (calc.mode === "formula" && calc.outputLabel?.trim()) w.ol = up(calc.outputLabel);
  if (calc.mode === "formula" && calc.outputUnit?.trim()) w.ou = up(calc.outputUnit);
  if (k.length) w.k = k;
  return packCompressedJson(CUSTOM_CALC_QR_PREFIX, w);
}

export function decodeCustomCalcQrPayload(
  rawScannedText: string
):
  | { readonly ok: true; readonly draft: CustomCalcDraft }
  | { readonly ok: false; readonly error: string } {
  const t = rawScannedText.trim();
  const plen = prefixLen(t);
  if (!plen) return fail("NOT A FORMULA QR");
  if (getUtf8ByteLength(t) > LIMITS.QR_CARD_MAX_BYTES) return fail("QR TOO LARGE");
  const body = t.slice(plen);
  if (!body) return fail("EMPTY QR");

  let parsedRaw: unknown;
  try {
    parsedRaw = unpackCompressedJson(body, 4096);
  } catch {
    return fail("INVALID FORMULA QR");
  }
  if (!parsedRaw || typeof parsedRaw !== "object" || Array.isArray(parsedRaw))
    return fail("INVALID FORMULA QR");
  const obj = parsedRaw as Record<string, unknown>;
  if (
    Object.keys(obj).some((k) => !ALLOWED_WIRE_KEYS.has(k)) ||
    obj.v !== 1 ||
    (obj.m !== undefined && obj.m !== "s" && obj.m !== "f") ||
    (obj.u !== undefined && obj.u !== "r" && obj.u !== "d") ||
    (obj.ol !== undefined && typeof obj.ol !== "string") ||
    (obj.ou !== undefined && typeof obj.ou !== "string") ||
    typeof obj.x !== "string"
  ) {
    return fail("INVALID FORMULA QR");
  }

  if (
    obj.k !== undefined &&
    (!Array.isArray(obj.k) ||
      obj.k.some(
        (e) =>
          !Array.isArray(e) ||
          e.length < 2 ||
          e.length > 4 ||
          e.some((s) => s !== undefined && typeof s !== "string")
      ))
  ) {
    return fail("INVALID FORMULA QR");
  }
  const vars = ((obj.k as string[][] | undefined) ?? []).map((e) => ({
    name: e[0]!,
    label: e[1]!,
    unit: e[2] ?? "",
    ...(e[3] ? { defaultValue: e[3] } : {})
  }));

  return validateAndSanitizeCustomCalcDraft(
    {
      name: obj.n,
      purpose: obj.p,
      icon: obj.i as CustomCalcIconId,
      mode: obj.m === "s" ? "solver" : "formula",
      angleUnit: obj.u === "r" ? "rad" : "deg",
      expression: obj.x,
      outputLabel: obj.ol,
      outputUnit: obj.ou,
      vars
    } as Partial<CustomCalcDraft>,
    true
  );
}

export function openShareFormulaQrModal(calc: CustomCalcRecord): boolean {
  return openQrShareCodeModal({
    id: "modal_share_formula_qr",
    title: "SHARE FORMULA QR",
    qrText: encodeCustomCalcQrPayload(calc),
    subtitle: `${calc.name} • SCAN IN DOWNLOCK HUD TO IMPORT`,
    alwaysShowCopyImage: true
  });
}

export async function openShareFormulaQrById(calcId: string): Promise<void> {
  await ensureCustomCalcsLoaded();
  const calc = getCustomCalcById(calcId);
  if (!calc) return showToast("FORMULA NOT FOUND", "error");
  openShareFormulaQrModal(calc);
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
  nd?: boolean
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) {
    if (nd) setNonDanglingText(el, text);
    else el.textContent = text;
  }
  return el;
}

const makeBtn = (
  id: string,
  cls: string,
  label: string,
  onClick: () => void
): HTMLButtonElement => {
  const btn = makeEl("button", cls, label);
  btn.id = id;
  btn.type = "button";
  btn.addEventListener("click", onClick);
  return btn;
};

function openCollisionModal(
  existingName: string,
  onPick: (choice: "save_copy" | "replace") => void
): void {
  openCustomModal({
    id: "modal_import_formula_collision",
    title: "FORMULA NAME ALREADY EXISTS",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, h) => {
      const pick = (c: "save_copy" | "replace"): void => {
        h.close();
        onPick(c);
      };
      const acts = makeEl("div", "modal-actions");
      acts.append(
        makeBtn("btn-cc-collision-cancel", "btn-secondary", "CANCEL", h.close),
        makeBtn("btn-cc-collision-copy", "btn-primary", "SAVE AS COPY", () => pick("save_copy")),
        makeBtn("btn-cc-collision-replace", "btn-danger", "REPLACE EXISTING", () => pick("replace"))
      );
      bodyEl.append(
        makeEl(
          "div",
          "modal-message",
          `"${existingName}" ALREADY EXISTS. SAVE AS COPY OR REPLACE?`,
          true
        ),
        acts
      );
    }
  });
}

export async function openImportFormulaPreviewModal(
  draft: CustomCalcDraft,
  onImported?: (saved: CustomCalcRecord) => void
): Promise<void> {
  await ensureCustomCalcsLoaded();
  openCustomModal({
    id: "modal_import_formula_qr",
    title: "IMPORT FORMULA",
    size: "md",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const card = makeEl("div", "cc-ic");
      const metaRow = makeEl("div", "cc-im");
      const modeTag = draft.mode === "solver" ? "SOLVER (A = B)" : "FORMULA (Y = ...)";
      const trigSuffix = expressionUsesTrig(draft.expression)
        ? ` • ${draft.angleUnit.toUpperCase()}`
        : "";
      metaRow.append(
        makeEl("div", "cc-in", draft.name),
        makeEl("span", "pill", `${modeTag}${trigSuffix}`)
      );
      card.appendChild(metaRow);
      if (draft.purpose)
        card.appendChild(makeEl("div", "cc-iv", `PURPOSE: ${draft.purpose}`, true));
      const outHead = `${draft.outputLabel || "OUTPUT"}${draft.outputUnit ? ` (${draft.outputUnit})` : ""}`;
      card.appendChild(
        makeEl(
          "div",
          "cc-ie slashed-nums",
          draft.mode === "solver" ? draft.expression : `${outHead} = ${draft.expression}`
        )
      );
      const varsTxt = draft.vars.length
        ? draft.vars
            .map((v) => {
              const parts = [v.label, v.unit, v.defaultValue ? `=${v.defaultValue}` : ""].filter(
                Boolean
              );
              return parts.length ? `${v.name} (${parts.join(" • ")})` : v.name;
            })
            .join(", ")
        : "NONE";
      card.appendChild(makeEl("div", "cc-iv", `VARIABLES: ${varsTxt}`, true));

      const noticeEl = makeEl("div", "cc-nd");
      noticeEl.appendChild(
        makeEl(
          "div",
          "cc-ndm",
          "SHARED USER FORMULA — VERIFY MATH & APPROVED DATA BEFORE USE",
          true
        )
      );

      const commitImport = async (choice: "save_new" | "save_copy" | "replace"): Promise<void> => {
        saveBtn.disabled = true;
        const saved = await importCustomCalcWithResolution(draft, choice);
        saveBtn.disabled = false;
        if (!saved.ok) return showToast(saved.error, "error");
        handle.close();
        onImported?.(saved.record);
        showToast(`SAVED TO CUSTOM CALC: ${saved.record.name}`, "success");
      };

      const actions = makeEl("div", "modal-actions");
      const saveBtn = makeBtn("btn-cc-import-save", "btn-primary", "SAVE TO CUSTOM CALC", () => {
        const collision = findCustomCalcByName(draft.name);
        if (collision) openCollisionModal(collision.name, (c) => void commitImport(c));
        else void commitImport("save_new");
      });
      actions.append(
        makeBtn("btn-cc-import-cancel", "btn-secondary", "CANCEL", handle.close),
        saveBtn
      );
      bodyEl.append(card, noticeEl, actions);
    }
  });
}
