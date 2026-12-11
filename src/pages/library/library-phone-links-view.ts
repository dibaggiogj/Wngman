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
    const bar = document.createElement("div");
    bar.className = "lib-quick-cat-tabs";
    bar.id = activeMode === "phone" ? "lib-phone-cat-tabs" : "lib-links-cat-tabs";
    bar.setAttribute("role", "tablist");
    bar.setAttribute(
      "aria-label",
      activeMode === "phone" ? "PHONE CATEGORIES" : "LINK CATEGORIES"
    );

    for (const cat of tabs) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = cat === activeTab;
      btn.className = isSelected ? "lib-quick-cat-tab active" : "lib-quick-cat-tab";
      btn.dataset.category = cat;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      btn.textContent = cat;
      btn.addEventListener("click", () => {
        if (selectedCategory === cat) return;
        selectedCategory = cat;
        render();
      });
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
      while (mountedTopBar.nextSibling) {
        mountedTopBar.nextSibling.remove();
      }
    } else {
      options.hostEl.textContent = "";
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

      const switchToPersonalAfterAdd = (): void => {
        selectedCategory = PERSONAL_PHONE_LINK_CATEGORY;
        render();
      };

      const openAddModal = (): void => {
        if (isPhone) {
          openPhoneContactEditorModal(undefined, switchToPersonalAfterAdd);
        } else {
          openQuickLinkEditorModal(undefined, switchToPersonalAfterAdd);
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
      mountedTopBar = topBar;
      mountedTopBarMode = activeMode;
    }

    const stationIcao = getHomeStationIcao();
    const orderedCompanyCategories = getOrderedCompanyCategories();

    if (isPhone) {
      const derived = derivePhoneLinksCategoryView({
        entries: getPhoneContacts(),
        profileStationRaw: stationIcao,
        orderedCompanyCategories,
        requestedCategory: selectedCategory
      });
      selectedCategory = derived.activeCategory;

      if (derived.showCategoryTabs) {
        options.hostEl.appendChild(
          buildCategoryTabBar(derived.categoryTabs, derived.activeCategory)
        );
      }

      if (derived.activeEntries.length === 0) {
        const emptyBox = document.createElement("div");
        emptyBox.className = "empty-note lib-quick-empty";
        const line = document.createElement("div");
        line.className = "lib-quick-empty-line";
        setTwoDisplayHeading(
          line,
          derived.totalStoredCount > 0 && stationIcao
            ? `NO PHONE NUMBERS FOR ${stationIcao}`
            : "NO PHONE NUMBERS YET",
          "TAP + ADD TO SAVE ONE",
          " — "
        );
        emptyBox.appendChild(line);
        options.hostEl.appendChild(emptyBox);
        return;
      }

      const table = document.createElement("div");
      table.className = "lib-quick-table";
      table.id = "lib-phone-table";
      table.setAttribute("role", "list");
      for (const contact of derived.activeEntries) {
        table.appendChild(buildPhoneRow(contact));
      }
      options.hostEl.appendChild(table);
      return;
    }

    const derived = derivePhoneLinksCategoryView({
      entries: getQuickLinks(),
      profileStationRaw: stationIcao,
      orderedCompanyCategories,
      requestedCategory: selectedCategory
    });
    selectedCategory = derived.activeCategory;

    if (derived.showCategoryTabs) {
      options.hostEl.appendChild(
        buildCategoryTabBar(derived.categoryTabs, derived.activeCategory)
      );
    }

    if (derived.activeEntries.length === 0) {
      const emptyBox = document.createElement("div");
      emptyBox.className = "empty-note lib-quick-empty";
      const line = document.createElement("div");
      line.className = "lib-quick-empty-line";
      setTwoDisplayHeading(
        line,
        derived.totalStoredCount > 0 && stationIcao
          ? `NO LINKS FOR ${stationIcao}`
          : "NO LINKS YET",
        "TAP + ADD TO SAVE ONE",
        " — "
      );
      emptyBox.appendChild(line);
      options.hostEl.appendChild(emptyBox);
      return;
    }

    const table = document.createElement("div");
    table.className = "lib-quick-table";
    table.id = "lib-links-list";
    table.setAttribute("role", "list");
    for (const link of derived.activeEntries) {
      table.appendChild(buildQuickLinkRow(link));
    }
    options.hostEl.appendChild(table);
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
