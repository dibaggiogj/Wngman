import {
  ensurePhoneBookLoaded,
  ensurePhoneLinksPackMetaLoaded,
  ensureQuickLinksLoaded,
  getOrderedCompanyCategories,
  getPhoneContacts,
  getQuickLinks,
  isPersonalPhoneOrLinkEntry,
  matchesMechanicProfileStation,
  normalizeAndValidateQuickLinkUrl,
  onPhoneLinksChange,
  PERSONAL_PHONE_LINK_CATEGORY,
  resolvePhoneOrLinkEntryCategory,
  sanitizeOptionalEntryCategory,
  type PhoneContactRecord,
  type QuickLinkRecord
} from "@entities/docs/phone-links";
import { getHomeStationIcao } from "@entities/profile/store";
import { makeLibBtn, makeLibEl } from "@pages/library/doc-editor-modal";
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

export interface DerivedPhoneLinksCategoryView<T> {
  readonly visibleEntries: readonly T[];
  readonly showCategoryTabs: boolean;
  readonly categoryTabs: readonly string[];
  readonly activeCategory: string | null;
  readonly activeEntries: readonly T[];
  readonly totalStoredCount: number;
}

export function derivePhoneLinksCategoryView<
  T extends {
    readonly category?: string;
    readonly stations?: readonly string[];
    readonly packId?: string;
  }
>(params: {
  readonly entries: readonly T[];
  readonly profileStationRaw: string;
  readonly orderedCompanyCategories: readonly string[];
  readonly requestedCategory?: string | null;
}): DerivedPhoneLinksCategoryView<T> {
  const visibleEntries = params.entries.filter((e) =>
    matchesMechanicProfileStation(e, params.profileStationRaw)
  );
  const companyBuckets = new Map<string, T[]>();
  const personalEntries: T[] = [];
  for (const e of visibleEntries) {
    if (isPersonalPhoneOrLinkEntry(e)) personalEntries.push(e);
    else {
      const cat = resolvePhoneOrLinkEntryCategory(e);
      const bucket = companyBuckets.get(cat);
      if (bucket) bucket.push(e);
      else companyBuckets.set(cat, [e]);
    }
  }
  if (companyBuckets.size === 0) {
    return {
      visibleEntries,
      showCategoryTabs: false,
      categoryTabs: [],
      activeCategory: null,
      activeEntries: personalEntries,
      totalStoredCount: params.entries.length
    };
  }
  const orderedTabs: string[] = [];
  const added = new Set<string>();
  for (const rawCat of params.orderedCompanyCategories) {
    const cat = sanitizeOptionalEntryCategory(rawCat);
    if (cat && cat !== PERSONAL_PHONE_LINK_CATEGORY && !added.has(cat) && companyBuckets.has(cat)) {
      added.add(cat);
      orderedTabs.push(cat);
    }
  }
  for (const cat of Array.from(companyBuckets.keys()).filter((c) => !added.has(c)).sort()) {
    added.add(cat);
    orderedTabs.push(cat);
  }
  if (personalEntries.length > 0) orderedTabs.push(PERSONAL_PHONE_LINK_CATEGORY);
  const req =
    params.requestedCategory === PERSONAL_PHONE_LINK_CATEGORY
      ? PERSONAL_PHONE_LINK_CATEGORY
      : sanitizeOptionalEntryCategory(params.requestedCategory);
  const activeCategory = req && orderedTabs.includes(req) ? req : (orderedTabs[0] ?? null);
  const activeEntries =
    activeCategory === PERSONAL_PHONE_LINK_CATEGORY
      ? personalEntries
      : activeCategory
        ? (companyBuckets.get(activeCategory) ?? [])
        : [];
  return {
    visibleEntries,
    showCategoryTabs: true,
    categoryTabs: orderedTabs,
    activeCategory,
    activeEntries,
    totalStoredCount: params.entries.length
  };
}

export interface LibraryPhoneLinksController {
  readonly open: (mode: LibraryQuickSubView) => void;
  readonly close: () => void;
  readonly isOpen: () => boolean;
}

function buildPhoneRow(contact: PhoneContactRecord): HTMLElement {
  const row = makeLibEl("div", "lib-quick-row lib-phone-row");
  row.setAttribute("role", "listitem");
  row.dataset.contactId = contact.id;

  const main = makeLibEl("div", "lib-phone-main");
  const numBtn = makeLibBtn("lib-phone-num-btn slashed-nums", "", () => {
    void copyTextWithFallbackModal({
      text: contact.number,
      toastText: "NUMBER COPIED",
      fallbackTitle: "COPY PHONE NUMBER",
      isNumeric: true
    });
  });
  numBtn.setAttribute("aria-label", `COPY NUMBER ${contact.number}`);
  numBtn.appendChild(makeLibEl("span", "lib-phone-num-digits slashed-nums", contact.number));
  main.append(makeLibEl("span", "lib-phone-name", contact.name), numBtn);

  const moreBtn = makeLibBtn("btn-secondary btn-icon-sq lib-quick-more-btn", "", () =>
    openPhoneContactActionsSheet(contact)
  );
  setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${contact.name}`);
  row.append(main, moreBtn);
  return row;
}

function buildQuickLinkRow(link: QuickLinkRecord): HTMLElement {
  const row = makeLibEl("div", "lib-quick-row lib-link-row");
  row.setAttribute("role", "listitem");
  row.dataset.linkId = link.id;

  const mainBtn = makeLibBtn("lib-link-row-btn", "", () => {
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
  mainBtn.setAttribute("aria-label", `OPEN LINK ${link.title}`);
  mainBtn.appendChild(makeLibEl("span", "lib-link-title", link.title));

  const moreBtn = makeLibBtn("btn-secondary btn-icon-sq lib-quick-more-btn", "", () =>
    openQuickLinkActionsSheet(link)
  );
  setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${link.title}`);
  row.append(mainBtn, moreBtn);
  return row;
}

export function createLibraryPhoneLinksController(options: {
  readonly hostEl: HTMLElement;
  readonly onExitToMainLibrary: () => void;
}): LibraryPhoneLinksController {
  let activeMode: LibraryQuickSubView | null = null;
  let selectedCategory: string | null = null;
  let unregisterBackOverlay: (() => void) | null = null;
  let mountedTopBar: HTMLElement | null = null;
  let mountedTopBarMode: LibraryQuickSubView | null = null;

  const close = (): void => {
    if (unregisterBackOverlay) {
      const unsub = unregisterBackOverlay;
      unregisterBackOverlay = null;
      unsub();
    }
    if (activeMode === null) return;
    activeMode = null;
    selectedCategory = null;
    mountedTopBar = null;
    mountedTopBarMode = null;
    options.hostEl.textContent = "";
    options.hostEl.classList.add("hidden");
    options.onExitToMainLibrary();
  };

  const buildCategoryTabBar = (
    tabs: readonly string[],
    activeTab: string | null
  ): HTMLElement => {
    const bar = makeLibEl(
      "div",
      "lib-quick-cat-tabs",
      undefined,
      activeMode === "phone" ? "lib-phone-cat-tabs" : "lib-links-cat-tabs"
    );
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", activeMode === "phone" ? "PHONE CATEGORIES" : "LINK CATEGORIES");

    for (const cat of tabs) {
      const isSelected = cat === activeTab;
      const btn = makeLibBtn(
        isSelected ? "lib-quick-cat-tab active" : "lib-quick-cat-tab",
        cat,
        () => {
          if (selectedCategory === cat) return;
          selectedCategory = cat;
          render();
        }
      );
      btn.dataset.category = cat;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      bar.appendChild(btn);
    }
    return bar;
  };

  const render = (): void => {
    if (!activeMode) return;
    const isPhone = activeMode === "phone";
    options.hostEl.classList.remove("hidden");

    if (
      mountedTopBar &&
      mountedTopBarMode === activeMode &&
      mountedTopBar.parentElement === options.hostEl
    ) {
      while (mountedTopBar.nextSibling) mountedTopBar.nextSibling.remove();
    } else {
      options.hostEl.textContent = "";
      const topBar = makeLibEl("div", "lib-subview-bar");
      topBar.dataset.singleRow = "true";

      const backBtn = makeLibBtn("btn-secondary lib-subview-back-btn", "", close, "btn-lib-subview-back");
      backBtn.setAttribute("aria-label", "BACK TO LIBRARY");
      backBtn.append(createUiIcon("arrowLeft"), makeLibEl("span", undefined, "LIBRARY"));

      const switchToPersonalAfterAdd = (): void => {
        selectedCategory = PERSONAL_PHONE_LINK_CATEGORY;
        render();
      };
      const addBtn = makeLibBtn(
        "btn-primary lib-subview-add-btn",
        "+ ADD",
        () => {
          if (isPhone) openPhoneContactEditorModal(undefined, switchToPersonalAfterAdd);
          else openQuickLinkEditorModal(undefined, switchToPersonalAfterAdd);
        },
        "btn-lib-subview-add"
      );

      topBar.append(backBtn, makeLibEl("h2", "lib-subview-title", isPhone ? "PHONE" : "LINKS"), addBtn);
      options.hostEl.appendChild(topBar);
      mountedTopBar = topBar;
      mountedTopBarMode = activeMode;
    }

    const stationIcao = getHomeStationIcao();
    const orderedCompanyCategories = getOrderedCompanyCategories();
    const renderDirectoryList = <
      T extends PhoneContactRecord | QuickLinkRecord
    >(
      entries: readonly T[],
      nounPlural: string,
      tableId: string,
      buildRowFn: (item: T) => HTMLElement
    ): void => {
      const derived = derivePhoneLinksCategoryView({
        entries,
        profileStationRaw: stationIcao,
        orderedCompanyCategories,
        requestedCategory: selectedCategory
      });
      selectedCategory = derived.activeCategory;
      if (derived.showCategoryTabs) {
        options.hostEl.appendChild(buildCategoryTabBar(derived.categoryTabs, derived.activeCategory));
      }
      if (derived.activeEntries.length === 0) {
        const emptyBox = makeLibEl("div", "empty-note lib-quick-empty");
        const line = makeLibEl("div", "lib-quick-empty-line");
        setTwoDisplayHeading(
          line,
          derived.totalStoredCount > 0 && stationIcao
            ? `NO ${nounPlural} FOR ${stationIcao}`
            : `NO ${nounPlural} YET`,
          "TAP + ADD TO SAVE ONE",
          " — "
        );
        emptyBox.appendChild(line);
        options.hostEl.appendChild(emptyBox);
        return;
      }
      const table = makeLibEl("div", "lib-quick-table", undefined, tableId);
      table.setAttribute("role", "list");
      for (const item of derived.activeEntries) table.appendChild(buildRowFn(item));
      options.hostEl.appendChild(table);
    };

    if (isPhone) {
      renderDirectoryList(getPhoneContacts(), "PHONE NUMBERS", "lib-phone-table", buildPhoneRow);
    } else {
      renderDirectoryList(getQuickLinks(), "LINKS", "lib-links-list", buildQuickLinkRow);
    }
  };

  onPhoneLinksChange(() => {
    if (activeMode) {
      render();
    }
  });

  onAppEvent("profile_changed", () => {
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
    selectedCategory = null;
    if (wasClosed && typeof window !== "undefined" && window.history?.pushState) {
      window.history.pushState(
        { downlockPage: "library", libSubView: mode },
        "",
        window.location.pathname
      );
    }
    unregisterBackOverlay = registerDismissibleOverlay("lib_quick_subview", () => {
      unregisterBackOverlay = null;
      close();
    });
    render();
    void ensurePhoneLinksPackMetaLoaded();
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
