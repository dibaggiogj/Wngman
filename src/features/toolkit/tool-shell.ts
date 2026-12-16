import {
  deleteToolPresetWithUndo,
  ensureToolPresetsLoaded,
  getToolPresetsSnapshot,
  onToolPresetsChange,
  upsertToolPreset,
  type ToolPresetKind,
  type ToolPresetsSnapshot
} from "@entities/toolkit/presets";
import { UNDO_TOAST_MS } from "@shared/config/constants";
import { normalizeSmartInputText } from "@shared/lib/format";
import { createStatusSilhouette, setDisclosureChevron } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

const AVIATION_MIXED_TOKENS: Readonly<Record<string, string>> = {
  "ohm's": "Ohm's", "part a": "Part A", "part b": "Part B"
};

export function toAviationSentenceCase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[a-z]/.test(trimmed)) return trimmed;
  const capped = trimmed
    .toLowerCase()
    .replace(/\u03b4/g, "\u0394")
    .replace(/^([^a-z0-9]*)([a-z])/, (_m, pre: string, ch: string) => `${pre}${ch.toUpperCase()}`);
  return capped.replace(
    /(ohm's|v\/i\/r\/p|a\/c|part a|part b|Δpsi|psi\/min|psi\/hr|43\.13-1b|b1\.1|m3–m16|a[–-]z|\b(?:faa|ac|us|ui|mm|awg|dc|unf|unc|isa|iso|asme|pa|da|oat|amm|srm|tds|utc|id|psi|28v|115v)\b)/gi,
    (tok) => AVIATION_MIXED_TOKENS[tok.toLowerCase()] ?? tok.toUpperCase()
  );
}

function mkEl<K extends keyof HTMLElementTagNameMap>(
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

function mkBtn(cls: string, text: string, onClick?: () => void, id?: string): HTMLButtonElement {
  const b = mkEl("button", cls, text || undefined, id);
  b.type = "button";
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

export function setAtomicParenText(el: HTMLElement, text: string): void {
  if (!text.includes("(")) {
    el.textContent = text;
    return;
  }
  el.replaceChildren();
  for (const part of text.split(/(\([^()]+\))/g)) {
    if (!part) continue;
    if (part.startsWith("(") && part.endsWith(")")) {
      el.appendChild(mkEl("span", "u-nowrap", part));
    } else {
      el.appendChild(document.createTextNode(part));
    }
  }
}

export function copyTextWithToast(text: string, toastMsg = "COPIED"): void {
  const clean = text.trim();
  if (!clean || clean === "---") return;
  const failClip = (): void => showToast("CLIPBOARD UNAVAILABLE ON THIS DEVICE", "error");
  if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
    return failClip();
  }
  void navigator.clipboard.writeText(clean).then(() => showToast(toastMsg, "success"), failClip);
}

export interface ToolKeyValueReadout {
  readonly label: string;
  readonly value: string;
}

export type ToolFormulaMode = "collapsed" | "expanded" | "none";
export type ToolHeroState = "solved" | "idle" | "caution" | "warning";

export interface ToolShellOptions {
  readonly noticeBannerText?: string;
  readonly formulaMode?: ToolFormulaMode;
}

export interface CollapsibleDrawerHandle {
  readonly wrapEl: HTMLDivElement;
  readonly buttonEl: HTMLButtonElement;
  readonly bodyEl: HTMLDivElement;
  readonly isExpanded: () => boolean;
  readonly setExpanded: (expanded: boolean) => void;
}

export function createCollapsibleDrawer(
  title: string,
  initiallyExpanded = false,
  buttonId?: string
): CollapsibleDrawerHandle {
  let expanded = initiallyExpanded;
  const wrapEl = mkEl("div", "tool-drawer");
  const chev = mkEl("span");
  const buttonEl = mkBtn("tool-drawer-btn", "", () => {
    expanded = !expanded;
    sync();
  }, buttonId);
  buttonEl.append(mkEl("span", undefined, title), chev);
  const bodyEl = mkEl("div", "tool-drawer-body tabular-nums");

  const sync = (): void => {
    buttonEl.setAttribute("aria-expanded", String(expanded));
    bodyEl.classList.toggle("hidden", !expanded);
    setDisclosureChevron(chev, expanded);
  };
  sync();
  wrapEl.append(buttonEl, bodyEl);
  return {
    wrapEl,
    buttonEl,
    bodyEl,
    isExpanded: () => expanded,
    setExpanded: (next) => { expanded = next; sync(); }
  };
}

export interface FourPartToolShell {
  readonly rootEl: HTMLDivElement;
  readonly purposeEl: HTMLDivElement;
  readonly inputsEl: HTMLDivElement;
  readonly outputCardEl: HTMLDivElement;
  readonly outputLabelEl: HTMLDivElement;
  readonly outputPrimaryEl: HTMLDivElement;
  readonly outputSubgridEl: HTMLDivElement;
  readonly formulaBoxEl: HTMLDivElement;
  readonly formulaEqEl: HTMLDivElement;
  readonly formulaSubEl: HTMLDivElement;
  readonly formulaDrawer: CollapsibleDrawerHandle | null;
  readonly setOutput: (params: {
    readonly label: string;
    readonly primary: string;
    readonly state?: ToolHeroState;
    readonly warning?: boolean;
    readonly caution?: boolean;
    readonly copyText?: string;
    readonly secondary?: readonly ToolKeyValueReadout[];
  }) => void;
  readonly setFormula: (equation: string, substituted: string) => void;
}

export function createFourPartToolShell(
  bodyEl: HTMLElement,
  optionsOrPurpose?: ToolShellOptions | string,
  legacyNoticeBannerText?: string
): FourPartToolShell {
  const opts: ToolShellOptions =
    typeof optionsOrPurpose === "object" && optionsOrPurpose !== null
      ? optionsOrPurpose
      : {
          ...(legacyNoticeBannerText ? { noticeBannerText: legacyNoticeBannerText } : {}),
          formulaMode: "collapsed"
        };
  const formulaMode = opts.formulaMode ?? "collapsed";

  const rootEl = mkEl("div", "tool-modal-stack");
  const purposeEl = mkEl("div", "tool-notice-banner sentence-case hidden");
  rootEl.appendChild(purposeEl);

  if (opts.noticeBannerText) {
    const noticeEl = mkEl("div", "tool-notice-banner");
    setNonDanglingText(noticeEl, opts.noticeBannerText);
    rootEl.appendChild(noticeEl);
  }

  const inputsEl = mkEl("div", "tool-inputs-section");
  const outputCardEl = mkEl("div", "tool-output-card is-idle tabular-nums");
  const outputLabelEl = mkEl("div", "tool-output-label");
  const outputPrimaryEl = mkEl("div", "tool-output-primary tabular-nums");
  const outputSubgridEl = mkEl("div", "tool-output-subgrid hidden");

  let activeCopyValue = "";
  outputCardEl.addEventListener("click", () => {
    if (activeCopyValue) copyTextWithToast(activeCopyValue);
  });
  outputCardEl.append(outputLabelEl, outputPrimaryEl, outputSubgridEl);
  rootEl.append(inputsEl, outputCardEl);

  const formulaEqEl = mkEl("div", "tool-formula-eq");
  const formulaSubEl = mkEl("div", "tool-formula-sub tabular-nums");
  let formulaDrawer: CollapsibleDrawerHandle | null = null;
  let formulaBoxEl: HTMLDivElement;
  if (formulaMode === "none") {
    formulaBoxEl = mkEl("div");
  } else {
    formulaDrawer = createCollapsibleDrawer("FORMULA & MATH", formulaMode === "expanded");
    formulaDrawer.bodyEl.append(formulaEqEl, formulaSubEl);
    formulaBoxEl = formulaDrawer.bodyEl;
    rootEl.appendChild(formulaDrawer.wrapEl);
  }

  bodyEl.appendChild(rootEl);

  return {
    rootEl,
    purposeEl,
    inputsEl,
    outputCardEl,
    outputLabelEl,
    outputPrimaryEl,
    outputSubgridEl,
    formulaBoxEl,
    formulaEqEl,
    formulaSubEl,
    formulaDrawer,
    setOutput: ({ label, primary, state, warning = false, caution = false, copyText = "", secondary = [] }) => {
      const resolved: ToolHeroState =
        state ?? (warning ? "warning" : caution ? "caution" : primary === "---" ? "idle" : "solved");
      outputCardEl.classList.toggle("is-idle", resolved === "idle");
      outputCardEl.classList.toggle("is-caution", resolved === "caution");
      outputCardEl.classList.toggle("is-warning", resolved === "warning");
      activeCopyValue = resolved === "solved" ? copyText.trim() : "";
      outputCardEl.classList.toggle("is-copyable", Boolean(activeCopyValue));

      outputLabelEl.replaceChildren();
      if (resolved === "caution") outputLabelEl.appendChild(createStatusSilhouette("caution"));
      outputLabelEl.appendChild(mkEl("span", undefined, label));
      setAtomicParenText(outputPrimaryEl, primary);

      outputSubgridEl.replaceChildren();
      outputSubgridEl.classList.toggle("hidden", secondary.length === 0);
      for (const kv of secondary) {
        const cell = mkEl("div", "tool-output-kv");
        const vEl = mkEl("span", "tool-output-kv-v tabular-nums");
        setAtomicParenText(vEl, kv.value);
        cell.append(mkEl("span", "tool-output-kv-k", kv.label), vEl);
        outputSubgridEl.appendChild(cell);
      }
    },
    setFormula: (equation, substituted) => {
      formulaEqEl.textContent = equation;
      formulaSubEl.textContent = substituted;
      formulaSubEl.classList.toggle("hidden", !substituted);
    }
  };
}

export function createCautionBanner(text: string, id?: string): HTMLDivElement {
  const el = mkEl("div", "q19-amber-banner hidden", undefined, id);
  el.append(createStatusSilhouette("caution"), mkEl("span", undefined, text));
  return el;
}

export function createSegmentedPillBar<T extends string>(
  items: readonly { readonly value: T; readonly label: string; readonly id?: string }[],
  initialValue: T,
  onSelect: (next: T) => void
): { readonly rowEl: HTMLDivElement; readonly setActive: (val: T) => void } {
  const rowEl = mkEl("div", "q19-tabs-2");
  rowEl.dataset.singleRow = "true";
  const btns = new Map<T, HTMLButtonElement>();
  const setActive = (val: T): void => {
    for (const [k, b] of btns.entries()) {
      const on = k === val;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    }
  };
  for (const item of items) {
    const btn = mkBtn("q19-tab-btn", item.label, () => {
      setActive(item.value);
      onSelect(item.value);
    }, item.id);
    btns.set(item.value, btn);
    rowEl.appendChild(btn);
  }
  setActive(initialValue);
  return { rowEl, setActive };
}

export function createSectionHeadWithAction(
  labelText: string,
  htmlFor: string | undefined,
  actionLabel: string,
  actionId: string,
  onAction: () => void
): { readonly rowEl: HTMLDivElement; readonly labelEl: HTMLLabelElement; readonly actionBtn: HTMLButtonElement } {
  const rowEl = mkEl("div", "tool-head-row");
  rowEl.dataset.singleRow = "true";
  const labelEl = mkEl("label", undefined, labelText);
  if (htmlFor) labelEl.htmlFor = htmlFor;
  const actionBtn = mkBtn("btn-secondary btn-xs tool-min44", actionLabel, onAction, actionId);
  rowEl.append(labelEl, actionBtn);
  return { rowEl, labelEl, actionBtn };
}

export interface UnifiedPresetBarHandle<K extends ToolPresetKind> {
  readonly rootEl: HTMLDivElement;
  readonly refresh: () => void;
  readonly getActivePreset: () => ToolPresetsSnapshot[K][number] | undefined;
  readonly destroy: () => void;
}

export function createUnifiedPresetBar<K extends ToolPresetKind>(params: {
  readonly kind: K;
  readonly modalTitle: string;
  readonly isActive: (preset: ToolPresetsSnapshot[K][number]) => boolean;
  readonly onSelect: (preset: ToolPresetsSnapshot[K][number]) => void;
  readonly onDeleted?: (deletedId: string) => void;
  readonly onClear?: () => void;
  readonly clearBtnId?: string;
  readonly renderEditorFields: (
    hostEl: HTMLElement,
    existing?: ToolPresetsSnapshot[K][number]
  ) => () => Omit<ToolPresetsSnapshot[K][number], "id"> | { readonly error: string };
}): UnifiedPresetBarHandle<K> {
  const rootEl = mkEl("div", "tool-preset-bar");
  rootEl.dataset.presetKind = params.kind;

  const headRow = mkEl("div", "tool-head-row");
  headRow.dataset.singleRow = "true";
  const actions = mkEl("div", "tool-head-actions");
  const getList = (): readonly ToolPresetsSnapshot[K][number][] =>
    getToolPresetsSnapshot()[params.kind] as readonly ToolPresetsSnapshot[K][number][];
  const getActivePreset = (): ToolPresetsSnapshot[K][number] | undefined =>
    getList().find((p) => params.isActive(p));

  const editBtn = mkBtn("btn-secondary btn-xs tool-min44 hidden", "EDIT", () => {
    const active = getActivePreset();
    if (active) openEditor(active);
  });
  editBtn.dataset.presetAction = "edit";
  const saveBtn = mkBtn("btn-secondary btn-xs tool-min44", "+ SAVE", () => openEditor());
  saveBtn.dataset.presetAction = "save";
  actions.append(editBtn, saveBtn);
  if (params.onClear) {
    actions.appendChild(mkBtn("btn-secondary btn-xs tool-min44", "CLEAR", params.onClear, params.clearBtnId));
  }
  headRow.append(mkEl("label", undefined, "PRESETS"), actions);

  const chipsRow = mkEl("div", "tool-chip-row");
  rootEl.append(headRow, chipsRow);

  const openEditor = (existing?: ToolPresetsSnapshot[K][number]): void => {
    openCustomModal({
      id: `modal_preset_editor_${params.kind}`,
      title: existing ? `EDIT ${params.modalTitle}` : `SAVE ${params.modalTitle}`,
      size: "sm",
      closeOnBackdrop: false,
      render: (mBody, mHandle) => {
        const stack = mkEl("div", "tool-modal-stack");
        const readDraft = params.renderEditorFields(stack, existing);
        if (existing) {
          const delWrap = mkEl("div", "cc-dz");
          delWrap.appendChild(
            mkBtn("btn-secondary btn-full", "DELETE PRESET", () => {
              void deleteToolPresetWithUndo(params.kind, existing.id).then((res) => {
                mHandle.close();
                if (!res) return;
                params.onDeleted?.(existing.id);
                showGlobalUndoToast({
                  actionLabel: "REMOVING",
                  itemTitle: res.name,
                  durationMs: UNDO_TOAST_MS,
                  onCommit: () => {},
                  onUndo: async () => { await res.restore(); }
                });
              });
            }, "btn-tool-preset-delete")
          );
          stack.appendChild(delWrap);
        }
        const footer = mkEl("div", "modal-actions");
        footer.append(
          mkBtn("btn-secondary", "CANCEL", mHandle.close),
          mkBtn("btn-primary", "SAVE", () => {
            const draftOrErr = readDraft();
            if ("error" in draftOrErr && typeof draftOrErr.error === "string") {
              showToast(draftOrErr.error, "error");
              return;
            }
            void upsertToolPreset(
              params.kind,
              draftOrErr as Omit<ToolPresetsSnapshot[K][number], "id">,
              existing?.id
            ).then((saved) => {
              if (!saved.ok) return showToast(saved.error, "error");
              mHandle.close();
              params.onSelect(saved.preset);
              showToast("PRESET SAVED", "success");
            });
          }, "btn-tool-preset-save")
        );
        stack.appendChild(footer);
        mBody.appendChild(stack);
      }
    });
  };

  const refresh = (): void => {
    chipsRow.replaceChildren();
    const list = getList();
    let anyActive = false;
    if (!list.length) {
      chipsRow.appendChild(mkEl("div", "tool-preset-empty", "NO SAVED PRESETS — TAP + SAVE"));
    } else {
      for (const preset of list) {
        const active = params.isActive(preset);
        if (active) anyActive = true;
        const chip = mkBtn(active ? "tool-chip-btn active" : "tool-chip-btn", preset.name, () => params.onSelect(preset));
        chip.dataset.presetId = preset.id;
        chip.setAttribute("aria-pressed", String(active));
        chipsRow.appendChild(chip);
      }
    }
    editBtn.classList.toggle("hidden", !anyActive);
  };

  const unsub = onToolPresetsChange(refresh);
  refresh();
  void ensureToolPresetsLoaded().then(() => { if (rootEl.isConnected) refresh(); });
  return { rootEl, refresh, getActivePreset, destroy: unsub };
}

const STRICT_TOOL_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export function parseStrictToolDecimal(raw: string): number {
  const cleaned = normalizeSmartInputText(raw).trim();
  if (!cleaned || !STRICT_TOOL_DECIMAL_RE.test(cleaned)) return Number.NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : Number.NaN;
}

export function ensureLeadingZeroText(raw: string): string {
  return raw.trim().replace(/^([+-]?)\.(\d)/, "$10.$2").replace(/^-0(?:\.0+)?$/, "0");
}

export function createLabeledNumberField(params: {
  readonly id: string;
  readonly label: string;
  readonly initialValue: string;
  readonly placeholder?: string;
  readonly step?: string;
  readonly min?: string;
  readonly textInputMode?: boolean;
  readonly numericOnly?: boolean;
  readonly maxLength?: number;
}): {
  readonly wrapEl: HTMLDivElement;
  readonly labelEl: HTMLLabelElement;
  readonly inputEl: HTMLInputElement;
} {
  const wrapEl = mkEl("div", "field-group");
  const labelEl = mkEl("label", undefined, params.label);
  labelEl.htmlFor = params.id;

  const inputEl = mkEl("input", undefined, undefined, params.id);
  inputEl.type = "text";
  inputEl.inputMode = params.numericOnly ? "numeric" : params.textInputMode ? "text" : "decimal";
  inputEl.autocomplete = "off";
  inputEl.autocapitalize = "characters";
  inputEl.setAttribute("autocorrect", "off");
  inputEl.spellcheck = false;
  if (params.maxLength) inputEl.maxLength = params.maxLength;
  inputEl.value = params.initialValue;
  if (params.placeholder) inputEl.placeholder = params.placeholder;

  wrapEl.append(labelEl, inputEl);
  return { wrapEl, labelEl, inputEl };
}

export function createLabeledSelectField<T extends string>(params: {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly initialValue: T;
}): { readonly wrapEl: HTMLDivElement; readonly selectEl: HTMLSelectElement } {
  const wrapEl = mkEl("div", "field-group");
  const lbl = mkEl("label", undefined, params.label);
  lbl.htmlFor = params.id;
  const selectEl = mkEl("select", undefined, undefined, params.id);
  for (const opt of params.options) {
    const o = mkEl("option", undefined, opt.label);
    o.value = opt.value;
    selectEl.appendChild(o);
  }
  selectEl.value = params.initialValue;
  wrapEl.append(lbl, selectEl);
  return { wrapEl, selectEl };
}
