import {
  ensurePhoneBookLoaded,
  ensureQuickLinksLoaded,
  getPhoneContacts,
  getQuickLinks,
  normalizeAndValidateQuickLinkUrl,
  onPhoneLinksChange,
  type PhoneContactRecord,
  type QuickLinkRecord
} from "@entities/docs/phone-links";
import {
  copyTextWithFallbackModal,
  openPhoneContactActionsSheet,
  openPhoneContactEditorModal,
  openQuickLinkActionsSheet,
  openQuickLinkEditorModal
} from "@pages/library/library-phone-links-modals";
import { onAppEvent } from "@shared/lib/events";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { registerDismissibleOverlay, showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export type LibraryQuickSubView = "phone" | "links";

export interface LibraryPhoneLinksController {
  readonly open: (mode: LibraryQuickSubView) => void;
  readonly close: () => void;
  readonly isOpen: () => boolean;
}

function buildPhoneRow(contact: PhoneContactRecord): HTMLElement {
  const row = document.createElement("div");
  row.className = "lib-quick-row lib-phone-row";
  row.setAttribute("role", "listitem");
  row.dataset.contactId = contact.id;

  const main = document.createElement("div");
  main.className = "lib-phone-main";

  const nameSpan = document.createElement("span");
  nameSpan.className = "lib-phone-name";
  nameSpan.textContent = contact.name;

  const numBtn = document.createElement("button");
  numBtn.type = "button";
  numBtn.className = "lib-phone-num-btn slashed-nums";
  numBtn.setAttribute("aria-label", `COPY NUMBER ${contact.number}`);
  const numDigits = document.createElement("span");
  numDigits.className = "lib-phone-num-digits slashed-nums";
  numDigits.textContent = contact.number;
  numBtn.appendChild(numDigits);
  numBtn.addEventListener("click", () => {
    void copyTextWithFallbackModal({
      text: contact.number,
      toastText: "NUMBER COPIED",
      fallbackTitle: "COPY PHONE NUMBER",
      isNumeric: true
    });
  });

  main.append(nameSpan, numBtn);

  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "btn-secondary btn-icon-sq lib-quick-more-btn";
  setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${contact.name}`);
  moreBtn.addEventListener("click", () => {
    openPhoneContactActionsSheet(contact);
  });

  row.append(main, moreBtn);
  return row;
}

function buildQuickLinkRow(link: QuickLinkRecord): HTMLElement {
  const row = document.createElement("div");
  row.className = "lib-quick-row lib-link-row";
  row.setAttribute("role", "listitem");
  row.dataset.linkId = link.id;

  const mainBtn = document.createElement("button");
  mainBtn.type = "button";
  mainBtn.className = "lib-link-row-btn";
  mainBtn.setAttribute("aria-label", `OPEN LINK ${link.title}`);

  const titleSpan = document.createElement("span");
  titleSpan.className = "lib-link-title";
  titleSpan.textContent = link.title;
  mainBtn.appendChild(titleSpan);

  // Synchronous click handler: 0 await before window.open so iOS/iPadOS pop-up blocker never trips
  mainBtn.addEventListener("click", () => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      showToast("CONNECT TO INTERNET TO OPEN EXTERNAL LINK", "info", 4_000);
      return;
    }
    const checked = normalizeAndValidateQuickLinkUrl(link.url);
    if (!checked.ok) {
      showToast(checked.error, "error");
      return;
    }
    window.open(checked.url, "_blank", "noopener,noreferrer");
  });

  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "btn-secondary btn-icon-sq lib-quick-more-btn";
  setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${link.title}`);
  moreBtn.addEventListener("click", () => {
    openQuickLinkActionsSheet(link);
  });

  row.append(mainBtn, moreBtn);
  return row;
}

export function createLibraryPhoneLinksController(options: {
  readonly hostEl: HTMLElement;
  readonly onExitToMainLibrary: () => void;
}): LibraryPhoneLinksController {
  let activeMode: LibraryQuickSubView | null = null;
  let unregisterBackOverlay: (() => void) | null = null;

  const close = (): void => {
    if (unregisterBackOverlay) {
      const unsub = unregisterBackOverlay;
      unregisterBackOverlay = null;
      unsub();
    }
    if (activeMode === null) return;
    activeMode = null;
    options.hostEl.textContent = "";
    options.hostEl.classList.add("hidden");
    options.onExitToMainLibrary();
  };

  const render = (): void => {
    if (!activeMode) return;
    const isPhone = activeMode === "phone";
    options.hostEl.textContent = "";
    options.hostEl.classList.remove("hidden");

    const topBar = document.createElement("div");
    topBar.className = "lib-subview-bar";
    topBar.dataset.singleRow = "true";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.id = "btn-lib-subview-back";
    backBtn.className = "btn-secondary lib-subview-back-btn";
    backBtn.setAttribute("aria-label", "BACK TO LIBRARY");
    backBtn.append(
      createUiIcon("arrowLeft"),
      Object.assign(document.createElement("span"), { textContent: "LIBRARY" })
    );
    backBtn.addEventListener("click", close);

    const heading = document.createElement("h2");
    heading.className = "lib-subview-title";
    heading.textContent = isPhone ? "PHONE" : "LINKS";

    const openAddModal = (): void => {
      if (isPhone) {
        openPhoneContactEditorModal();
      } else {
        openQuickLinkEditorModal();
      }
    };

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.id = "btn-lib-subview-add";
    addBtn.className = "btn-primary lib-subview-add-btn";
    addBtn.textContent = "+ ADD";
    addBtn.addEventListener("click", openAddModal);

    topBar.append(backBtn, heading, addBtn);
    options.hostEl.appendChild(topBar);

    if (isPhone) {
      const contacts = getPhoneContacts();
      if (contacts.length === 0) {
        const emptyBox = document.createElement("div");
        emptyBox.className = "empty-note lib-quick-empty";
        const line = document.createElement("div");
        line.className = "lib-quick-empty-line";
        setTwoDisplayHeading(
          line,
          "NO PHONE NUMBERS YET",
          "TAP + ADD TO SAVE ONE",
          " — "
        );
        const ctaBtn = document.createElement("button");
        ctaBtn.type = "button";
        ctaBtn.id = "btn-phone-empty-add";
        ctaBtn.className = "btn-primary";
        ctaBtn.textContent = "+ ADD";
        ctaBtn.addEventListener("click", openAddModal);
        emptyBox.append(line, ctaBtn);
        options.hostEl.appendChild(emptyBox);
        return;
      }

      const table = document.createElement("div");
      table.className = "lib-quick-table";
      table.id = "lib-phone-table";
      table.setAttribute("role", "list");
      for (const contact of contacts) {
        table.appendChild(buildPhoneRow(contact));
      }
      options.hostEl.appendChild(table);
      return;
    }

    const links = getQuickLinks();
    if (links.length === 0) {
      const emptyBox = document.createElement("div");
      emptyBox.className = "empty-note lib-quick-empty";
      const line = document.createElement("div");
      line.className = "lib-quick-empty-line";
      setTwoDisplayHeading(
        line,
        "NO LINKS YET",
        "TAP + ADD TO SAVE ONE",
        " — "
      );
      const ctaBtn = document.createElement("button");
      ctaBtn.type = "button";
      ctaBtn.id = "btn-links-empty-add";
      ctaBtn.className = "btn-primary";
      ctaBtn.textContent = "+ ADD";
      ctaBtn.addEventListener("click", openAddModal);
      emptyBox.append(line, ctaBtn);
      options.hostEl.appendChild(emptyBox);
      return;
    }

    const table = document.createElement("div");
    table.className = "lib-quick-table";
    table.id = "lib-links-list";
    table.setAttribute("role", "list");
    for (const link of links) {
      table.appendChild(buildQuickLinkRow(link));
    }
    options.hostEl.appendChild(table);
  };

  onPhoneLinksChange(() => {
    if (activeMode) {
      render();
    }
  });

  onAppEvent("storage_reset_pre_teardown", () => {
    if (activeMode) {
      close();
    }
  });

  const open = (mode: LibraryQuickSubView): void => {
    const wasClosed = activeMode === null;
    if (unregisterBackOverlay) {
      const unsub = unregisterBackOverlay;
      unregisterBackOverlay = null;
      unsub();
    }
    activeMode = mode;
    if (wasClosed && typeof window !== "undefined" && window.history?.pushState) {
      window.history.pushState(
        { wngmanPage: "library", libSubView: mode },
        "",
        window.location.pathname
      );
    }
    unregisterBackOverlay = registerDismissibleOverlay("lib_quick_subview", () => {
      unregisterBackOverlay = null;
      close();
    });
    render();
    if (mode === "phone") {
      void ensurePhoneBookLoaded();
    } else {
      void ensureQuickLinksLoaded();
    }
  };

  return {
    open,
    close,
    isOpen: () => activeMode !== null
  };
}
