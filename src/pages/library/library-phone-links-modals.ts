import {
  buildSafeTelHref,
  deletePhoneContact,
  deleteQuickLink,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  normalizeAndValidateQuickLinkUrl,
  savePhoneContact,
  saveQuickLink,
  type PhoneContactRecord,
  type QuickLinkRecord
} from "@entities/docs/phone-links";
import { makeLibBtn, makeLibEl, makeLibFieldGroup } from "@pages/library/doc-editor-modal";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { setNonLoginAutofillOff } from "@shared/ui/dom";
import { openConfirmModal, openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const makeBtn = (id: string, cls: string, label: string, onClick: () => void) =>
  makeLibBtn(cls, label, onClick, id);
const makeFieldGroup = <T extends HTMLElement>(lbl: string, id: string, ctrl: T) =>
  makeLibFieldGroup(lbl, ctrl, id);

function createProseDescriptionTextarea(
  id: string,
  initialValue: string,
  placeholder: string
): HTMLTextAreaElement {
  const ta = makeLibEl("textarea", "lib-prose-textarea", undefined, id);
  ta.maxLength = MAX_QUICK_ITEM_DESC_LEN;
  ta.placeholder = placeholder;
  ta.spellcheck = true;
  ta.autocapitalize = "sentences";
  ta.setAttribute("autocorrect", "on");
  ta.value = initialValue;
  return ta;
}

export function openValidatedQuickLinkUrl(rawUrl: string): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    showToast("CONNECT TO INTERNET TO OPEN EXTERNAL LINK", "info", 4_000);
    return;
  }
  const checked = normalizeAndValidateQuickLinkUrl(rawUrl);
  if (!checked.ok) {
    showToast(checked.error, "error");
    return;
  }
  window.open(checked.url, "_blank", "noopener,noreferrer");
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
      const inp = makeLibEl(
        "input",
        options.isNumeric ? "lib-copy-fallback-input slashed-nums" : "lib-copy-fallback-input",
        undefined,
        "inp-lib-copy-fallback"
      );
      inp.type = "text";
      inp.readOnly = true;
      setNonLoginAutofillOff(inp);
      inp.value = options.text;
      const sel = (): void => inp.select();
      inp.addEventListener("focus", sel);
      inp.addEventListener("click", sel);

      const hint = makeLibEl("div", "muted");
      hint.style.cssText = "font-size:0.75rem;font-weight:800;text-align:center";
      setNonDanglingText(hint, "SELECT & COPY TEXT ABOVE");

      const actions = makeLibEl("div", "modal-actions");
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
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const primaryInput = makeLibEl("input", undefined, undefined, primaryId);
      primaryInput.type = "text";
      primaryInput.maxLength = isPhone ? MAX_PHONE_NAME_LEN : MAX_LINK_TITLE_LEN;
      primaryInput.autocomplete = "off";
      primaryInput.placeholder = isPhone ? "E.G., DAL MCC DESK" : "E.G., FAA DRS PORTAL";
      primaryInput.value = primaryInit;

      const secondaryInput = makeLibEl(
        "input",
        isPhone ? "slashed-nums" : "lib-url-input",
        undefined,
        secondaryId
      );
      secondaryInput.type = isPhone ? "tel" : "url";
      secondaryInput.inputMode = isPhone ? "tel" : "url";
      secondaryInput.maxLength = isPhone ? MAX_PHONE_NUMBER_LEN : MAX_LINK_URL_LEN;
      secondaryInput.autocomplete = "off";
      if (!isPhone) {
        secondaryInput.autocapitalize = "none";
        secondaryInput.spellcheck = false;
        secondaryInput.setAttribute("autocorrect", "off");
      }
      secondaryInput.placeholder = isPhone ? "E.G., (214) 555-0199" : "E.G., https://drs.faa.gov";
      secondaryInput.value = secondaryInit;

      const descInput = createProseDescriptionTextarea(
        descId,
        descInit,
        isPhone ? "E.G., 24/7 MX CONTROL & PARTS DESK" : "E.G., ADS, MMEL & REGULATORY LOOKUP"
      );

      const errEl = makeLibEl(
        "div",
        "lib-form-err hidden",
        undefined,
        isPhone ? "phone-editor-err" : "link-editor-err"
      );
      const clearErr = (): void => {
        errEl.classList.add("hidden");
        errEl.textContent = "";
      };
      for (const el of [primaryInput, secondaryInput, descInput])
        el.addEventListener("input", clearErr);

      const sigOf = (a: string, b: string, c: string) =>
        JSON.stringify([a.trim().toUpperCase(), b.trim(), c.trim()]);
      const baseSig = sigOf(primaryInit, secondaryInit, descInit);
      const guard = attachClass2BDirtyGuard(
        handle,
        () => sigOf(primaryInput.value, secondaryInput.value, descInput.value) !== baseSig
      );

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
                    {
                      name: primaryInput.value,
                      number: secondaryInput.value,
                      description: descInput.value
                    },
                    existing?.id
                  )
                : await saveQuickLink(
                    {
                      title: primaryInput.value,
                      url: secondaryInput.value,
                      description: descInput.value
                    },
                    existing?.id
                  );
              if (!res.ok) {
                setNonDanglingText(errEl, res.error);
                errEl.classList.remove("hidden");
                showToast(res.error, "error");
                return;
              }
              guard.closeCleanly();
              onSaved?.(res.record);
              showToast(isPhone ? "CONTACT SAVED" : "LINK SAVED", "success");
            } finally {
              saveBtn.disabled = false;
            }
          })();
        }
      );

      const actions = makeLibEl("div", "modal-actions lib-blind-reach-actions");
      actions.append(
        makeBtn(
          isPhone ? "btn-phone-editor-cancel" : "btn-link-editor-cancel",
          "btn-secondary",
          "CANCEL",
          guard.requestClose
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
  openQuickEntryEditorModal(
    "phone",
    existing,
    onSaved as ((record: PhoneContactRecord | QuickLinkRecord) => void) | undefined
  );
}

export function openQuickLinkEditorModal(
  existing?: QuickLinkRecord,
  onSaved?: (record: QuickLinkRecord) => void
): void {
  openQuickEntryEditorModal(
    "link",
    existing,
    onSaved as ((record: PhoneContactRecord | QuickLinkRecord) => void) | undefined
  );
}

function openQuickItemActionsSheet(
  kind: "phone" | "link",
  item: PhoneContactRecord | QuickLinkRecord
): void {
  const isCompany = hasCompanyPackOwnership(item);
  const isPhone = kind === "phone";
  const prefix = isPhone ? "phone" : "link";
  const primary = isPhone ? (item as PhoneContactRecord).name : (item as QuickLinkRecord).title;
  const secondary = isPhone ? (item as PhoneContactRecord).number : (item as QuickLinkRecord).url;
  const noun = isPhone ? "CONTACT" : "LINK";

  openCustomModal({
    id: `modal_lib_${prefix}_actions`,
    title: `${noun} ACTIONS`,
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const head = makeLibEl("div", isPhone ? "lib-sheet-contact-head" : "lib-sheet-item-head");
      if (isCompany) {
        head.appendChild(makeLibEl("span", "toolbox-placement-tag company-pack-tag", "COMPANY"));
      }
      head.append(
        makeLibEl("div", isPhone ? "lib-sheet-contact-name" : undefined, primary),
        makeLibEl(
          "div",
          isPhone ? "lib-sheet-contact-num slashed-nums" : "lib-sheet-link-url",
          secondary,
          isPhone ? undefined : "link-sheet-url"
        )
      );
      bodyEl.appendChild(head);

      if (item.description.trim().length > 0) {
        bodyEl.appendChild(
          makeLibEl("div", "lib-sheet-desc", item.description, `${prefix}-sheet-description`)
        );
      }

      const list = makeLibEl("div", "lib-action-sheet-list");
      if (isPhone) {
        const telHref = buildSafeTelHref(secondary);
        if (telHref.startsWith("tel:")) {
          const callLink = makeLibEl(
            "a",
            "btn-primary btn-full lib-sheet-call-link",
            "CALL",
            "btn-phone-sheet-call"
          );
          callLink.href = telHref;
          callLink.addEventListener("click", handle.close);
          list.appendChild(callLink);
        }
      } else {
        list.appendChild(
          makeBtn("btn-link-sheet-open", "btn-primary btn-full", "OPEN LINK", () => {
            handle.close();
            openValidatedQuickLinkUrl(secondary);
          })
        );
      }

      list.appendChild(
        makeBtn(
          `btn-${prefix}-sheet-copy`,
          "btn-secondary btn-full",
          isPhone ? "COPY NUMBER" : "COPY URL",
          () => {
            handle.close();
            void copyTextWithFallbackModal({
              text: secondary,
              toastText: isPhone ? "NUMBER COPIED" : "URL COPIED",
              fallbackTitle: isPhone ? "COPY PHONE NUMBER" : "COPY LINK URL",
              isNumeric: isPhone
            });
          }
        )
      );

      if (!isCompany) {
        list.append(
          makeBtn(`btn-${prefix}-sheet-edit`, "btn-secondary btn-full", "EDIT", () => {
            handle.close();
            if (isPhone) openPhoneContactEditorModal(item as PhoneContactRecord);
            else openQuickLinkEditorModal(item as QuickLinkRecord);
          }),
          makeBtn(`btn-${prefix}-sheet-delete`, "btn-danger btn-full", "DELETE", () => {
            handle.close();
            void openConfirmModal({
              title: `DELETE ${noun}`,
              message: `DELETE "${primary}"?`,
              cancelLabel: "CANCEL",
              confirmLabel: `DELETE ${noun}`,
              tone: "danger",
              closeOnBackdrop: false
            }).then(async (ok) => {
              if (!ok) return;
              if (isPhone) await deletePhoneContact(item.id);
              else await deleteQuickLink(item.id);
              showToast(`${noun} DELETED`, "info");
            });
          })
        );
      }
      list.appendChild(
        makeBtn(`btn-${prefix}-sheet-cancel`, "btn-secondary btn-full", "CANCEL", handle.close)
      );
      bodyEl.appendChild(list);
    }
  });
}

export function openPhoneContactActionsSheet(contact: PhoneContactRecord): void {
  openQuickItemActionsSheet("phone", contact);
}

export function openQuickLinkActionsSheet(link: QuickLinkRecord): void {
  openQuickItemActionsSheet("link", link);
}
