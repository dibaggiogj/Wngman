export function createDomEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (id) el.id = id;
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function createDomBtn(
  className: string,
  label?: string,
  onClick?: (ev: MouseEvent) => void,
  id?: string,
  ariaLabel?: string
): HTMLButtonElement {
  const btn = createDomEl(
    "button",
    className,
    label ? label : undefined,
    id
  );
  btn.type = "button";
  if (ariaLabel) btn.setAttribute("aria-label", ariaLabel);
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

export function createDomFieldGroup<T extends HTMLElement>(
  labelText: string,
  ctrl: T,
  ctrlId?: string,
  groupClassName = "field-group"
): HTMLDivElement {
  const grp = createDomEl("div", groupClassName);
  const lbl = createDomEl("label", undefined, labelText);
  if (ctrlId) {
    lbl.htmlFor = ctrlId;
    ctrl.id = ctrlId;
  }
  grp.append(lbl, ctrl);
  return grp;
}
