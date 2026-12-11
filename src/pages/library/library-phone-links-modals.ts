import {
  buildSafeTelHref,
  deletePhoneContact,
  deleteQuickLink,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  savePhoneContact,
  saveQuickLink,
  type PhoneContactRecord,
  type QuickLinkRecord
} from "@entities/docs/phone-links";
import {
  openConfirmModal,
  openCustomModal,
  showToast,
  type ModalHandle
} from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function makeBtn(id: string, className: string, label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = id;
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

function makeFieldGroup<T extends HTMLElement>(labelText: string, controlId: string, control: T): HTMLDivElement {
  const wrap = document.createElement("div");
  wrap.className = "field-group";
  const lbl = document.createElement("label");
  lbl.htmlFor = controlId;
  lbl.textContent = labelText;
  wrap.append(lbl, control);
  return wrap;
}

function createProseDescriptionTextarea(id: string, initialValue: string, placeholder: string): HTMLTextAreaElement {
  const ta = document.createElement("textarea");
  ta.id = id;
  ta.className = "lib-prose-textarea";
  ta.maxLength = MAX_QUICK_ITEM_DESC_LEN;
  ta.placeholder = placeholder;
  ta.spellcheck = true;
  ta.autocapitalize = "sentences";
  ta.setAttribute("autocorrect", "on");
  ta.value = initialValue;
  return ta;
}

export async function copyTextWithFallbackModal(options: {
  readonly text: string;
  readonly toastText: string;
  readonly fallbackTitle: string;
  readonly isNumeric?: boolean;
}): Promise<void> {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
      await navigator.clipboard.writeText(options.text);
      showToast(options.toastText, "success", 2_500);
      return;
    }
  } catch {
    // Fall through to read-only copy modal when clipboard permission is blocked
  }

  openCustomModal({
    id: "modal_lib_copy_fallback",
    title: options.fallbackTitle,
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.readOnly = true;
      inp.id = "inp-lib-copy-fallback";
      inp.className = options.isNumeric
        ? "lib-copy-fallback-input slashed-nums"
        : "lib-copy-fallback-input";
      inp.value = options.text;
      inp.addEventListener("focus", () => inp.select());
      inp.addEventListener("click", () => inp.select());

      const hint = document.createElement("div");
      hint.className = "muted";
      hint.style.cssText = "font-size:0.75rem;font-weight:800;text-align:center";
      setNonDanglingText(hint, "SELECT & COPY TEXT ABOVE");

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      actions.appendChild(
        makeBtn("btn-lib-copy-fallback-close", "btn-secondary btn-full", "CLOSE", handle.close)
      );

      bodyEl.append(inp, hint, actions);
      queueMicrotask(() => {
        inp.focus();
        inp.select();
      });
    }
  });
}

function bindClass2BDirtyGuard(
  handle: ModalHandle,
  isDirty: () => boolean
): {
  readonly closeNow: () => void;
  readonly requestExplicitClose: () => void;
  readonly teardownKeyListener: () => void;
} {
  let allowClose = false;
  let discardPromptOpen = false;

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" && handle.overlayEl.isConnected && !discardPromptOpen) {
      ev.preventDefault();
      ev.stopPropagation();
      requestExplicitClose();
    }
  };
  const teardownKeyListener = (): void => {
    window.removeEventListener("keydown", onKeyDown, true);
  };
  const closeNow = (): void => {
    allowClose = true;
    teardownKeyListener();
    handle.close();
  };
  const requestExplicitClose = (): void => {
    if (allowClose || !isDirty()) {
      closeNow();
      return;
    }
    if (discardPromptOpen) return;
    discardPromptOpen = true;
    void openConfirmModal({
      title: "DISCARD UNSAVED CHANGES",
      message: "DISCARD UNSAVED CHANGES?",
      cancelLabel: "KEEP EDITING",
      confirmLabel: "DISCARD",
      tone: "danger",
      closeOnBackdrop: false
    }).then((discard) => {
      discardPromptOpen = false;
      if (discard) closeNow();
    });
  };

  handle.boxEl.querySelector(".modal-close-x")?.addEventListener(
    "click",
    (ev) => {
      ev.stopImmediatePropagation();
      requestExplicitClose();
    },
    true
  );
  handle.overlayEl.addEventListener("click", (ev: MouseEvent) => {
    if (ev.target === handle.overlayEl && !isDirty()) closeNow();
  });
  window.addEventListener("keydown", onKeyDown, true);
  return { closeNow, requestExplicitClose, teardownKeyListener };
}

function openQuickEntryEditorModal(
  kind: "phone" | "link",
  existing?: PhoneContactRecord | QuickLinkRecord,
  onSaved?: (record: PhoneContactRecord | QuickLinkRecord) => void
): void {
  const isPhone = kind === "phone";
  const primaryId = isPhone ? "inp-phone-name" : "inp-link-title";
  const secondaryId = isPhone ? "inp-phone-number" : "inp-link-url";
  const descId = isPhone ? "inp-phone-desc" : "inp-link-desc";
  const primaryInit = existing
    ? isPhone
      ? (existing as PhoneContactRecord).name
      : (existing as QuickLinkRecord).title
    : "";
  const secondaryInit = existing
    ? isPhone
      ? (existing as PhoneContactRecord).number
      : (existing as QuickLinkRecord).url
    : "";
  const descInit = existing?.description ?? "";
  let teardownKeys: (() => void) | null = null;

  openCustomModal({
    id: isPhone ? "modal_lib_phone_editor" : "modal_lib_link_editor",
    title: existing
      ? isPhone
        ? "EDIT CONTACT"
        : "EDIT LINK"
      : isPhone
        ? "ADD CONTACT"
        : "ADD LINK",
    size: "sm",
    closeOnBackdrop: false,
    closeOnEscape: false,
    onClose: () => {
      teardownKeys?.();
      teardownKeys = null;
    },
    render: (bodyEl, handle) => {
      const primaryInput = document.createElement("input");
      primaryInput.type = "text";
      primaryInput.id = primaryId;
      primaryInput.maxLength = isPhone ? MAX_PHONE_NAME_LEN : MAX_LINK_TITLE_LEN;
      primaryInput.autocomplete = "off";
      primaryInput.placeholder = isPhone ? "DAL MCC DESK" : "FAA DRS PORTAL";
      primaryInput.value = primaryInit;

      const secondaryInput = document.createElement("input");
      secondaryInput.type = isPhone ? "tel" : "url";
      secondaryInput.inputMode = isPhone ? "tel" : "url";
      secondaryInput.id = secondaryId;
      secondaryInput.className = isPhone ? "slashed-nums" : "lib-url-input";
      secondaryInput.maxLength = isPhone ? MAX_PHONE_NUMBER_LEN : MAX_LINK_URL_LEN;
      secondaryInput.autocomplete = "off";
      if (!isPhone) {
        secondaryInput.autocapitalize = "none";
        secondaryInput.spellcheck = false;
        secondaryInput.setAttribute("autocorrect", "off");
      }
      secondaryInput.placeholder = isPhone ? "(214) 555-0199" : "https://drs.faa.gov";
      secondaryInput.value = secondaryInit;

      const descInput = createProseDescriptionTextarea(
        descId,
        descInit,
        isPhone
          ? "24/7 maintenance control & parts desk"
          : "ADs, MMEL & regulatory guidance lookup"
      );

      const errEl = document.createElement("div");
      errEl.id = isPhone ? "phone-editor-err" : "link-editor-err";
      errEl.className = "lib-form-err hidden";
      const clearErr = (): void => {
        errEl.classList.add("hidden");
        errEl.textContent = "";
      };
      for (const el of [primaryInput, secondaryInput, descInput]) {
        el.addEventListener("input", clearErr);
      }

      const baseSig = JSON.stringify([primaryInit.trim().toUpperCase(), secondaryInit.trim(), descInit.trim()]);
      const isDirty = (): boolean =>
        JSON.stringify([primaryInput.value.trim().toUpperCase(), secondaryInput.value.trim(), descInput.value.trim()]) !== baseSig;

      const guard = bindClass2BDirtyGuard(handle, isDirty);
      teardownKeys = guard.teardownKeyListener;

      const saveBtn = makeBtn(
        isPhone ? "btn-phone-editor-save" : "btn-link-editor-save",
        "btn-primary",
        isPhone ? "SAVE CONTACT" : "SAVE LINK",
        () => {
          void (async () => {
            saveBtn.disabled = true;
            try {
              const res = isPhone
                ? await savePhoneContact(
                    { name: primaryInput.value, number: secondaryInput.value, description: descInput.value },
                    existing?.id
                  )
                : await saveQuickLink(
                    { title: primaryInput.value, url: secondaryInput.value, description: descInput.value },
                    existing?.id
                  );
              if (!res.ok) {
                setNonDanglingText(errEl, res.error);
                errEl.classList.remove("hidden");
                showToast(res.error, "error");
                return;
              }
              guard.closeNow();
              onSaved?.(res.record);
              showToast(isPhone ? "CONTACT SAVED" : "LINK SAVED", "success");
            } finally {
              saveBtn.disabled = false;
            }
          })();
        }
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions lib-blind-reach-actions";
      actions.append(
        makeBtn(
          isPhone ? "btn-phone-editor-cancel" : "btn-link-editor-cancel",
          "btn-secondary",
          "CANCEL",
          guard.requestExplicitClose
        ),
        saveBtn
      );

      bodyEl.append(
        makeFieldGroup(isPhone ? "NAME" : "TITLE", primaryId, primaryInput),
        makeFieldGroup(isPhone ? "NUMBER" : "URL", secondaryId, secondaryInput),
        makeFieldGroup("DESCRIPTION (OPTIONAL)", descId, descInput),
        errEl,
        actions
      );
    }
  });
}

export function openPhoneContactEditorModal(
  existing?: PhoneContactRecord,
  onSaved?: (record: PhoneContactRecord) => void
): void {
  openQuickEntryEditorModal("phone", existing, onSaved as
    | ((record: PhoneContactRecord | QuickLinkRecord) => void)
    | undefined);
}

export function openQuickLinkEditorModal(
  existing?: QuickLinkRecord,
  onSaved?: (record: QuickLinkRecord) => void
): void {
  openQuickEntryEditorModal("link", existing, onSaved as
    | ((record: PhoneContactRecord | QuickLinkRecord) => void)
    | undefined);
}

export function openPhoneContactActionsSheet(contact: PhoneContactRecord): void {
  const telHref = buildSafeTelHref(contact.number);

  openCustomModal({
    id: "modal_lib_phone_actions",
    title: "CONTACT ACTIONS",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const head = document.createElement("div");
      head.className = "lib-sheet-contact-head";
      const nameEl = document.createElement("div");
      nameEl.className = "lib-sheet-contact-name";
      nameEl.textContent = contact.name;
      const numEl = document.createElement("div");
      numEl.className = "lib-sheet-contact-num slashed-nums";
      numEl.textContent = contact.number;
      head.append(nameEl, numEl);
      bodyEl.appendChild(head);

      if (contact.description.trim().length > 0) {
        const descBox = document.createElement("div");
        descBox.id = "phone-sheet-description";
        descBox.className = "lib-sheet-desc";
        descBox.textContent = contact.description;
        bodyEl.appendChild(descBox);
      }

      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";
      list.appendChild(
        makeBtn("btn-phone-sheet-copy", "btn-secondary btn-full", "COPY NUMBER", () => {
          handle.close();
          void copyTextWithFallbackModal({
            text: contact.number,
            toastText: "NUMBER COPIED",
            fallbackTitle: "COPY PHONE NUMBER",
            isNumeric: true
          });
        })
      );

      if (telHref.startsWith("tel:")) {
        const callLink = document.createElement("a");
        callLink.id = "btn-phone-sheet-call";
        callLink.className = "btn-primary btn-full lib-sheet-call-link";
        callLink.href = telHref;
        callLink.textContent = "CALL";
        callLink.addEventListener("click", handle.close);
        list.appendChild(callLink);
      }

      list.append(
        makeBtn("btn-phone-sheet-edit", "btn-secondary btn-full", "EDIT", () => {
          handle.close();
          openPhoneContactEditorModal(contact);
        }),
        makeBtn("btn-phone-sheet-delete", "btn-danger btn-full", "DELETE", () => {
          handle.close();
          void openConfirmModal({
            title: "DELETE CONTACT",
            message: `DELETE "${contact.name}"?`,
            cancelLabel: "CANCEL",
            confirmLabel: "DELETE CONTACT",
            tone: "danger",
            closeOnBackdrop: false
          }).then(async (ok) => {
            if (!ok) return;
            await deletePhoneContact(contact.id);
            showToast("CONTACT DELETED", "info");
          });
        }),
        makeBtn("btn-phone-sheet-cancel", "btn-secondary btn-full", "CANCEL", handle.close)
      );
      bodyEl.appendChild(list);
    }
  });
}

export function openQuickLinkActionsSheet(link: QuickLinkRecord): void {
  openCustomModal({
    id: "modal_lib_link_actions",
    title: "LINK ACTIONS",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const head = document.createElement("div");
      head.className = "lib-sheet-item-head";
      const titleSpan = document.createElement("div");
      titleSpan.textContent = link.title;
      const urlSpan = document.createElement("div");
      urlSpan.id = "link-sheet-url";
      urlSpan.className = "lib-sheet-link-url";
      urlSpan.textContent = link.url;
      head.append(titleSpan, urlSpan);
      bodyEl.appendChild(head);

      if (link.description.trim().length > 0) {
        const descBox = document.createElement("div");
        descBox.id = "link-sheet-description";
        descBox.className = "lib-sheet-desc";
        descBox.textContent = link.description;
        bodyEl.appendChild(descBox);
      }

      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";
      list.append(
        makeBtn("btn-link-sheet-copy", "btn-secondary btn-full", "COPY URL", () => {
          handle.close();
          void copyTextWithFallbackModal({
            text: link.url,
            toastText: "URL COPIED",
            fallbackTitle: "COPY LINK URL"
          });
        }),
        makeBtn("btn-link-sheet-edit", "btn-secondary btn-full", "EDIT", () => {
          handle.close();
          openQuickLinkEditorModal(link);
        }),
        makeBtn("btn-link-sheet-delete", "btn-danger btn-full", "DELETE", () => {
          handle.close();
          void openConfirmModal({
            title: "DELETE LINK",
            message: `DELETE "${link.title}"?`,
            cancelLabel: "CANCEL",
            confirmLabel: "DELETE LINK",
            tone: "danger",
            closeOnBackdrop: false
          }).then(async (ok) => {
            if (!ok) return;
            await deleteQuickLink(link.id);
            showToast("LINK DELETED", "info");
          });
        }),
        makeBtn("btn-link-sheet-cancel", "btn-secondary btn-full", "CANCEL", handle.close)
      );
      bodyEl.appendChild(list);
    }
  });
}
