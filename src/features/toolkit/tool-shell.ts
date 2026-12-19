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
import { createDomBtn, createDomEl, setNonLoginAutofillOff } from "@shared/ui/dom";
import { createStatusSilhouette, setDisclosureChevron } from "@shared/ui/icons";
import { openCustomModal, showToast, type ModalHandle } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

const AVIATION_MIXED_TOKENS: Readonly<Record<string, string>> = {
  "ohm's": "Ohm's",
  "part a": "Part A",
  "part b": "Part B"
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

const SVG_NS = "http://www.w3.org/2000/svg";

export function mkEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  return createDomEl(tag, cls, text || undefined, id);
}

export function mkNd(cls: string, text: string, id?: string): HTMLDivElement {
  const d = mkEl("div", cls, undefined, id);
  setNonDanglingText(d, text);
  return d;
}

export function mkRow(cls: string, ...kids: Node[]): HTMLDivElement {
  const d = mkEl("div", cls);
  d.dataset.singleRow = "true";
  if (kids.length) d.append(...kids);
  return d;
}

export function pairEls(cls: string, ...kids: Node[]): HTMLDivElement {
  const d = mkEl("div", cls);
  d.append(...kids);
  return d;
}

export function mkBtn(
  cls: string,
  text: string,
  onClick?: () => void,
  id?: string,
  aria?: string
): HTMLButtonElement {
  return createDomBtn(cls, text || undefined, onClick, id, aria);
}

export function setBtnActive(btn: HTMLButtonElement | undefined, on: boolean): void {
  if (!btn) return;
  btn.classList.toggle("active", on);
  btn.setAttribute("aria-pressed", String(on));
}

export function setHidden(el: HTMLElement | undefined | null, hide: boolean): void {
  el?.classList.toggle("hidden", hide);
}

export function attachArchetypeCHeaderAction(
  handle: ModalHandle | undefined,
  actionEl: HTMLElement
): HTMLDivElement | null {
  const head = handle?.boxEl.querySelector<HTMLElement>(".modal-head");
  const closeX = head?.querySelector<HTMLElement>(".modal-close-x");
  if (!head || !closeX) return null;
  head.classList.add("modal-head-archetype-c");
  let slot = head.querySelector<HTMLDivElement>(":scope > .modal-head-util-slot");
  if (!slot) {
    slot = mkEl("div", "modal-head-util-slot");
    head.insertBefore(slot, closeX);
  }
  actionEl.classList.add("modal-head-util-btn");
  slot.appendChild(actionEl);
  return slot;
}

export function bindPointerDrag(
  el: HTMLElement,
  canDrag: () => boolean,
  onStart: (ev: PointerEvent) => void,
  onMove: (ev: PointerEvent) => void
): { readonly end: () => void; readonly dispose: () => void } {
  let pid: number | null = null;
  const end = (matchPid?: number): void => {
    if (pid === null || (matchPid !== undefined && matchPid !== pid)) return;
    const old = pid;
    pid = null;
    try {
      el.releasePointerCapture(old);
    } catch {
      /* ignore */
    }
  };
  el.addEventListener("contextmenu", (ev) => {
    if (canDrag()) ev.preventDefault();
  });
  el.addEventListener("pointerdown", (ev) => {
    if (!canDrag() || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    pid = ev.pointerId;
    try {
      el.setPointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
    onStart(ev);
  });
  el.addEventListener("pointermove", (ev) => {
    if (canDrag() && ev.pointerId === pid) onMove(ev);
  });
  el.addEventListener("pointerup", (ev) => end(ev.pointerId));
  el.addEventListener("pointercancel", (ev) => end(ev.pointerId));
  el.addEventListener("lostpointercapture", () => end());
  const onBlur = (): void => end();
  window.addEventListener("blur", onBlur);
  return {
    end,
    dispose: () => {
      end();
      window.removeEventListener("blur", onBlur);
    }
  };
}

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string>>,
  text?: string
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

export function svgLine(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  stroke: string,
  w: string,
  dash?: string
): SVGLineElement {
  return svgEl("line", {
    x1: x1.toFixed(1),
    y1: y1.toFixed(1),
    x2: x2.toFixed(1),
    y2: y2.toFixed(1),
    stroke,
    "stroke-width": w,
    ...(dash ? { "stroke-dasharray": dash } : {})
  });
}

export function setAtomicParenText(el: HTMLElement, text: string): void {
  if (!text.includes("(")) {
    el.textContent = text;
    return;
  }
  el.replaceChildren();
  for (const part of text.split(/(\([^()]+\))/g)) {
    if (!part) continue;
    el.appendChild(
      part.startsWith("(") && part.endsWith(")")
        ? mkEl("span", "u-nowrap", part)
        : document.createTextNode(part)
    );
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
  const buttonEl = mkBtn(
    "tool-drawer-btn",
    "",
    () => {
      expanded = !expanded;
      sync();
    },
    buttonId
  );
  buttonEl.append(mkEl("span", undefined, title), chev);
  const bodyEl = mkEl("div", "tool-drawer-body tabular-nums");

  const sync = (): void => {
    buttonEl.setAttribute("aria-expanded", String(expanded));
    setHidden(bodyEl, !expanded);
    setDisclosureChevron(chev, expanded);
  };
  sync();
  wrapEl.append(buttonEl, bodyEl);
  return {
    wrapEl,
    buttonEl,
    bodyEl,
    isExpanded: () => expanded,
    setExpanded: (next) => {
      expanded = next;
      sync();
    }
  };
}

export interface FourPartToolShell {
  readonly rootEl: HTMLDivElement;
  readonly purposeEl: HTMLDivElement;
  readonly topTabsSlotEl: HTMLDivElement;
  readonly presetSlotEl: HTMLDivElement;
  readonly inputsEl: HTMLDivElement;
  readonly resultsColEl: HTMLDivElement;
  readonly diagramsSlotEl: HTMLDivElement;
  readonly formulaBoxEl: HTMLDivElement;
  readonly formulaDrawer: CollapsibleDrawerHandle | null;
  readonly setOutput: (params: {
    readonly label: string;
    readonly primary: string;
    readonly state?: ToolHeroState;
    readonly copyText?: string;
    readonly secondary?: readonly ToolKeyValueReadout[];
  }) => void;
  readonly setFormula: (equation: string, substituted: string) => void;
}

export function createFourPartToolShell(
  bodyEl: HTMLElement,
  opts: ToolShellOptions = {}
): FourPartToolShell {
  const formulaMode = opts.formulaMode ?? "collapsed";

  const rootEl = mkEl("div", "tool-modal-stack is-two-col");
  const purposeEl = mkEl("div", "hidden");
  const topTabsSlotEl = mkEl("div", "tool-slot-top");
  const presetSlotEl = mkEl("div", "tool-slot-top");
  rootEl.append(purposeEl, topTabsSlotEl);

  if (opts.noticeBannerText) {
    rootEl.appendChild(mkNd("tool-notice-banner tool-slot-full", opts.noticeBannerText));
  }
  rootEl.appendChild(presetSlotEl);

  const inputsEl = mkEl("div", "tool-inputs-section");
  const resultsColEl = mkEl("div", "tool-results-col");
  const outputCardEl = mkEl("div", "tool-output-card is-idle tabular-nums");
  const outputLabelEl = mkEl("div", "tool-output-label");
  const outputPrimaryEl = mkEl("div", "tool-output-primary tabular-nums");
  const outputSubgridEl = mkEl("div", "tool-output-subgrid hidden");
  const diagramsSlotEl = mkEl("div", "tool-diagrams-slot");

  let activeCopyValue = "";
  outputCardEl.addEventListener("click", () => {
    if (activeCopyValue) copyTextWithToast(activeCopyValue);
  });
  outputCardEl.append(outputLabelEl, outputPrimaryEl, outputSubgridEl);
  resultsColEl.append(outputCardEl, diagramsSlotEl);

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
    resultsColEl.appendChild(formulaDrawer.wrapEl);
  }

  rootEl.append(inputsEl, resultsColEl);
  bodyEl.appendChild(rootEl);

  return {
    rootEl,
    purposeEl,
    topTabsSlotEl,
    presetSlotEl,
    inputsEl,
    resultsColEl,
    diagramsSlotEl,
    formulaBoxEl,
    formulaDrawer,
    setOutput: ({ label, primary, state, copyText = "", secondary = [] }) => {
      const resolved: ToolHeroState = state ?? (primary === "---" ? "idle" : "solved");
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
      setHidden(outputSubgridEl, secondary.length === 0);
      for (const kv of secondary) {
        const vEl = mkEl("span", "tool-output-kv-v tabular-nums");
        setAtomicParenText(vEl, kv.value);
        outputSubgridEl.appendChild(
          pairEls("tool-output-kv", mkEl("span", "tool-output-kv-k", kv.label), vEl)
        );
      }
    },
    setFormula: (equation, substituted) => {
      formulaEqEl.textContent = equation;
      formulaSubEl.textContent = substituted;
      setHidden(formulaSubEl, !substituted);
    }
  };
}

export function createCautionBanner(text: string, id?: string): HTMLDivElement {
  const el = mkEl("div", "q19-amber-banner hidden", undefined, id);
  el.append(createStatusSilhouette("caution"), mkEl("span", undefined, text));
  return el;
}

function mkToggleGroup<T extends string>(
  rowCls: string,
  btnCls: string,
  items: readonly { readonly value: T; readonly label: string; readonly id?: string }[],
  initialValue: T,
  onSelect: (next: T) => void
): { readonly rowEl: HTMLDivElement; readonly setActive: (val: T) => void } {
  const rowEl = mkRow(rowCls);
  const btns = new Map<T, HTMLButtonElement>();
  const setActive = (val: T): void => {
    for (const [k, b] of btns.entries()) setBtnActive(b, k === val);
  };
  for (const item of items) {
    const btn = mkBtn(
      btnCls,
      item.label,
      () => {
        setActive(item.value);
        onSelect(item.value);
      },
      item.id
    );
    btns.set(item.value, btn);
    rowEl.appendChild(btn);
  }
  setActive(initialValue);
  return { rowEl, setActive };
}

export function createSegmentedPillBar<T extends string>(
  items: readonly { readonly value: T; readonly label: string; readonly id?: string }[],
  initialValue: T,
  onSelect: (next: T) => void
): { readonly rowEl: HTMLDivElement; readonly setActive: (val: T) => void } {
  return mkToggleGroup("q19-tabs-2", "q19-tab-btn", items, initialValue, onSelect);
}

export function createBorderedPillToggle<T extends string>(
  items: readonly { readonly value: T; readonly label: string; readonly id?: string }[],
  initialValue: T,
  onSelect: (next: T) => void
): { readonly rowEl: HTMLDivElement; readonly setActive: (val: T) => void } {
  return mkToggleGroup("cc-seg-2", "tool-chip-btn", items, initialValue, onSelect);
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
  readonly headerHandle?: ModalHandle;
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
    const clearBtn = mkBtn(
      "btn-secondary btn-xs tool-min44",
      "CLEAR",
      params.onClear,
      params.clearBtnId
    );
    if (!attachArchetypeCHeaderAction(params.headerHandle, clearBtn)) {
      actions.appendChild(clearBtn);
    }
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
            mkBtn(
              "btn-secondary btn-full",
              "DELETE PRESET",
              () => {
                void deleteToolPresetWithUndo(params.kind, existing.id).then((res) => {
                  mHandle.close();
                  if (!res) return;
                  params.onDeleted?.(existing.id);
                  showGlobalUndoToast({
                    actionLabel: "REMOVING",
                    itemTitle: res.name,
                    durationMs: UNDO_TOAST_MS,
                    onCommit: () => {},
                    onUndo: async () => {
                      await res.restore();
                    }
                  });
                });
              },
              "btn-tool-preset-delete"
            )
          );
          stack.appendChild(delWrap);
        }
        const footer = mkEl("div", "modal-actions");
        footer.append(
          mkBtn("btn-secondary", "CANCEL", mHandle.close),
          mkBtn(
            "btn-primary",
            "SAVE",
            () => {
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
            },
            "btn-tool-preset-save"
          )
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
        const chip = mkBtn("tool-chip-btn", preset.name, () => params.onSelect(preset));
        chip.dataset.presetId = preset.id;
        setBtnActive(chip, active);
        chipsRow.appendChild(chip);
      }
    }
    setHidden(editBtn, !anyActive);
  };

  const unsub = onToolPresetsChange(refresh);
  refresh();
  void ensureToolPresetsLoaded().then(() => {
    if (rootEl.isConnected) refresh();
  });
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
  return raw
    .trim()
    .replace(/^([+-]?)\.(\d)/, "$10.$2")
    .replace(/^-0(?:\.0+)?$/, "0");
}

export function numFld(
  id: string,
  label: string,
  placeholder: string,
  initialValue = "",
  textInputMode = false,
  maxLength?: number,
  numericOnly = false
): {
  readonly wrapEl: HTMLDivElement;
  readonly labelEl: HTMLLabelElement;
  readonly inputEl: HTMLInputElement;
} {
  const wrapEl = mkEl("div", "field-group");
  const labelEl = mkEl("label", undefined, label || undefined);
  if (label) {
    labelEl.htmlFor = id;
    wrapEl.appendChild(labelEl);
  }
  const inputEl = mkEl("input", undefined, undefined, id);
  inputEl.type = "text";
  inputEl.inputMode = numericOnly ? "numeric" : textInputMode ? "text" : "decimal";
  setNonLoginAutofillOff(inputEl);
  inputEl.autocapitalize = "characters";
  inputEl.setAttribute("autocorrect", "off");
  inputEl.spellcheck = false;
  if (maxLength) inputEl.maxLength = maxLength;
  inputEl.value = initialValue;
  if (placeholder) inputEl.placeholder = placeholder;
  wrapEl.appendChild(inputEl);
  return { wrapEl, labelEl, inputEl };
}

export function createClearableInputField(params: {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly clearId: string;
  readonly onClear: () => void;
  readonly textInputMode?: boolean;
  readonly headerHandle?: ModalHandle;
}): {
  readonly wrapEl: HTMLDivElement;
  readonly labelEl: HTMLLabelElement;
  readonly inputEl: HTMLInputElement;
} {
  const { wrapEl, labelEl, inputEl } = numFld(
    params.id,
    params.label,
    params.placeholder,
    "",
    Boolean(params.textInputMode)
  );
  const clearBtn = mkBtn(
    "btn-secondary btn-xs tool-min44",
    "CLEAR",
    () => {
      inputEl.value = "";
      params.onClear();
      inputEl.focus();
    },
    params.clearId
  );
  if (!attachArchetypeCHeaderAction(params.headerHandle, clearBtn)) wrapEl.prepend(clearBtn);
  return { wrapEl, labelEl, inputEl };
}

export function selFld<T extends string>(
  id: string,
  label: string,
  options: readonly { readonly value: T; readonly label: string }[],
  initialValue: T
): { readonly wrapEl: HTMLDivElement; readonly selectEl: HTMLSelectElement } {
  const wrapEl = mkEl("div", "field-group");
  const lbl = mkEl("label", undefined, label);
  lbl.htmlFor = id;
  const selectEl = mkEl("select", undefined, undefined, id);
  for (const opt of options) {
    const o = mkEl("option", undefined, opt.label);
    o.value = opt.value;
    selectEl.appendChild(o);
  }
  selectEl.value = initialValue;
  wrapEl.append(lbl, selectEl);
  return { wrapEl, selectEl };
}
