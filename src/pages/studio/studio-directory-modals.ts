import {
  buildSafeTelHref,
  formatPhoneDisplay,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  normalizeAndValidateQuickLinkUrl,
  PERSONAL_PHONE_LINK_CATEGORY,
  sanitizeProseDescription,
  sanitizeUpperTitleField
} from "@entities/docs/phone-links-validators";
import {
  normalizeCompanyCategoryName,
  normalizePackStationsList
} from "@features/backup-io/pack-schemas";
import type {
  ValidatedPackLinkEntry,
  ValidatedPackPhoneEntry
} from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { buildStudioLabeledField } from "@pages/studio/studio-tabs-view";
import { makeId } from "@shared/lib/format";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { createStatusSilhouette } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

export function openStudioDirectoryEntryModal(params: {
  readonly pack: StudioWorkspacePack;
  readonly kind: "phone" | "link";
  readonly existing?: ValidatedPackPhoneEntry | ValidatedPackLinkEntry;
}): void {
  const { pack, kind, existing } = params;
  const isPhone = kind === "phone";
  const initialPrimary = existing
    ? isPhone
      ? (existing as ValidatedPackPhoneEntry).name
      : (existing as ValidatedPackLinkEntry).title
    : "";
  const initialSecondary = existing
    ? isPhone
      ? (existing as ValidatedPackPhoneEntry).number
      : (existing as ValidatedPackLinkEntry).url
    : "";
  const initialDesc = existing?.description ?? "";
  const initialCategory =
    existing?.category && pack.categories.includes(existing.category)
      ? existing.category
      : (pack.categories[0] ?? "STATION");

  const initStations = existing?.stations ?? ["ALL"];
  let isAllStations = initStations.includes("ALL") || initStations.length === 0;
  const selectedStations = new Set<string>(
    isAllStations ? [] : initStations.filter((s) => s !== "ALL")
  );

  openCustomModal({
    id: isPhone ? "modal_studio_phone_editor" : "modal_studio_link_editor",
    title: existing
      ? isPhone
        ? "EDIT PHONE CONTACT"
        : "EDIT HTTPS LINK"
      : isPhone
        ? "ADD PHONE CONTACT"
        : "ADD HTTPS LINK",
    size: "md",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const primaryId = isPhone
        ? "inp-studio-phone-name"
        : "inp-studio-link-title";
      const primaryIn = document.createElement("input");
      primaryIn.type = "text";
      primaryIn.id = primaryId;
      primaryIn.maxLength = isPhone ? MAX_PHONE_NAME_LEN : MAX_LINK_TITLE_LEN;
      primaryIn.placeholder = isPhone
        ? "LINE MAINTENANCE CONTROL"
        : "REGULATORY PORTAL";
      primaryIn.value = initialPrimary;

      const secondaryId = isPhone
        ? "inp-studio-phone-number"
        : "inp-studio-link-url";
      const secondaryIn = document.createElement("input");
      secondaryIn.type = isPhone ? "tel" : "url";
      secondaryIn.inputMode = isPhone ? "tel" : "url";
      secondaryIn.id = secondaryId;
      secondaryIn.maxLength = isPhone ? MAX_PHONE_NUMBER_LEN : MAX_LINK_URL_LEN;
      if (!isPhone) {
        secondaryIn.className = "sentence-case";
        secondaryIn.autocapitalize = "none";
        secondaryIn.spellcheck = false;
      }
      secondaryIn.placeholder = isPhone
        ? "(800) 555-0199"
        : "https://drs.faa.gov";
      secondaryIn.value = initialSecondary;

      const liveErr = document.createElement("div");
      liveErr.id = "studio-entry-live-error";
      liveErr.className = "studio-inline-error-flag hidden";

      if (!isPhone) {
        secondaryIn.addEventListener("input", () => {
          const val = secondaryIn.value.trim();
          if (!val) {
            liveErr.classList.add("hidden");
            return;
          }
          const checked = normalizeAndValidateQuickLinkUrl(val);
          liveErr.textContent = "";
          liveErr.classList.toggle("hidden", checked.ok);
          if (!checked.ok) {
            liveErr.append(
              createStatusSilhouette("warning"),
              document.createTextNode(checked.error)
            );
          }
        });
      }

      const catSel = document.createElement("select");
      catSel.id = "sel-studio-entry-category";
      for (const cat of pack.categories) {
        const opt = document.createElement("option");
        opt.value = cat;
        opt.textContent = cat;
        catSel.appendChild(opt);
      }
      catSel.value = initialCategory;

      const knownStations = Array.from(
        new Set<string>([
          ...pack.stations,
          ...Array.from(selectedStations)
        ])
      ).sort();

      const stationWrap = document.createElement("div");
      stationWrap.className = "studio-chip-row";
      const renderStationChips = (): void => {
        stationWrap.textContent = "";
        const allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.id = "btn-studio-entry-station-all";
        allBtn.className = isAllStations
          ? "studio-choice-chip active"
          : "studio-choice-chip";
        allBtn.textContent = "ALL STATIONS";
        allBtn.addEventListener("click", () => {
          isAllStations = true;
          selectedStations.clear();
          renderStationChips();
        });
        stationWrap.appendChild(allBtn);

        for (const icao of knownStations) {
          const active = !isAllStations && selectedStations.has(icao);
          const chip = document.createElement("button");
          chip.type = "button";
          chip.dataset.stationChip = icao;
          chip.className = active
            ? "studio-choice-chip active"
            : "studio-choice-chip";
          chip.textContent = icao;
          chip.addEventListener("click", () => {
            if (isAllStations) {
              isAllStations = false;
              selectedStations.clear();
              selectedStations.add(icao);
            } else if (selectedStations.has(icao)) {
              selectedStations.delete(icao);
              if (selectedStations.size === 0) isAllStations = true;
            } else {
              selectedStations.add(icao);
            }
            renderStationChips();
          });
          stationWrap.appendChild(chip);
        }
      };
      renderStationChips();

      const descIn = document.createElement("textarea");
      descIn.id = "inp-studio-entry-desc";
      descIn.rows = 2;
      descIn.maxLength = MAX_QUICK_ITEM_DESC_LEN;
      descIn.className = "sentence-case";
      descIn.placeholder = "OPTIONAL CONTEXT OR HOURS";
      descIn.value = initialDesc;

      const computeSig = (): string =>
        JSON.stringify([
          primaryIn.value.trim().toUpperCase(),
          secondaryIn.value.trim(),
          catSel.value,
          isAllStations ? ["ALL"] : Array.from(selectedStations).sort(),
          descIn.value.trim()
        ]);
      const baseSig = computeSig();
      const guard = attachClass2BDirtyGuard(
        handle,
        () => computeSig() !== baseSig
      );

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "btn-studio-entry-save";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = isPhone ? "SAVE CONTACT" : "SAVE LINK";
      saveBtn.addEventListener("click", () => {
        const stations = isAllStations
          ? ["ALL"]
          : normalizePackStationsList(Array.from(selectedStations));
        const category =
          normalizeCompanyCategoryName(catSel.value) ||
          (pack.categories[0] ?? "STATION");
        const description = sanitizeProseDescription(descIn.value);

        if (isPhone) {
          const name = sanitizeUpperTitleField(primaryIn.value, MAX_PHONE_NAME_LEN);
          const formatted = formatPhoneDisplay(secondaryIn.value);
          if (!name) {
            showToast("ENTER A CONTACT NAME", "error", TOAST_NOTICE_MS);
            return;
          }
          if (!formatted || !buildSafeTelHref(formatted)) {
            showToast("ENTER A VALID PHONE NUMBER", "error", TOAST_NOTICE_MS);
            return;
          }
          const rec: ValidatedPackPhoneEntry = {
            packItemId: existing?.packItemId ?? makeId("phn").slice(0, 96),
            name,
            number: formatted,
            category,
            stations,
            description
          };
          pack.phoneBook = existing
            ? pack.phoneBook.map((p) =>
                p.packItemId === existing.packItemId ? rec : p
              )
            : [...pack.phoneBook, rec];
          guard.closeCleanly();
          commitStudioPackMutation();
          showToast("PHONE CONTACT SAVED", "success");
          return;
        }

        const title = sanitizeUpperTitleField(primaryIn.value, MAX_LINK_TITLE_LEN);
        if (!title) {
          showToast("ENTER A LINK TITLE", "error", TOAST_NOTICE_MS);
          return;
        }
        const checked = normalizeAndValidateQuickLinkUrl(secondaryIn.value);
        if (!checked.ok) {
          liveErr.textContent = "";
          liveErr.classList.remove("hidden");
          liveErr.append(
            createStatusSilhouette("warning"),
            document.createTextNode(checked.error)
          );
          showToast(checked.error, "error", TOAST_NOTICE_MS);
          return;
        }
        const rec: ValidatedPackLinkEntry = {
          packItemId: existing?.packItemId ?? makeId("lnk").slice(0, 96),
          title,
          url: checked.url,
          category,
          stations,
          description
        };
        pack.links = existing
          ? pack.links.map((l) =>
              l.packItemId === existing.packItemId ? rec : l
            )
          : [...pack.links, rec];
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast("HTTPS LINK SAVED", "success");
      });

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-studio-entry-cancel";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);
      actions.append(cancelBtn, saveBtn);

      bodyEl.append(
        buildStudioLabeledField(
          isPhone ? "CONTACT NAME" : "LINK TITLE",
          primaryId,
          primaryIn
        ),
        buildStudioLabeledField(
          isPhone ? "PHONE NUMBER" : "HTTPS URL",
          secondaryId,
          secondaryIn
        ),
        liveErr,
        buildStudioLabeledField(
          "COMPANY CATEGORY",
          "sel-studio-entry-category",
          catSel
        ),
        buildStudioLabeledField(
          "STATION SCOPING",
          "btn-studio-entry-station-all",
          stationWrap
        ),
        buildStudioLabeledField(
          "DESCRIPTION (OPTIONAL)",
          "inp-studio-entry-desc",
          descIn
        ),
        actions
      );
    }
  });
}

export function openRenameStudioCategoryModal(
  pack: StudioWorkspacePack,
  oldCat: string
): void {
  openCustomModal({
    id: "modal_studio_rename_category",
    title: "RENAME CATEGORY",
    size: "sm",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.id = "inp-studio-rename-category";
      inp.maxLength = 32;
      inp.placeholder = "COMPANY CATEGORY NAME";
      inp.value = oldCat;

      const guard = attachClass2BDirtyGuard(
        handle,
        () => inp.value.trim().toUpperCase() !== oldCat
      );

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "btn-studio-save-category";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE CATEGORY";
      saveBtn.addEventListener("click", () => {
        const rawUpper = inp.value.trim().toUpperCase();
        if (rawUpper === PERSONAL_PHONE_LINK_CATEGORY || rawUpper === "ALL") {
          showToast(
            `"${rawUpper}" IS RESERVED FOR MECHANIC DEVICES`,
            "error",
            TOAST_NOTICE_MS
          );
          return;
        }
        const nextCat = normalizeCompanyCategoryName(inp.value);
        if (!nextCat) {
          showToast("ENTER A VALID CATEGORY NAME", "error", TOAST_NOTICE_MS);
          return;
        }
        if (nextCat !== oldCat && pack.categories.includes(nextCat)) {
          showToast("CATEGORY ALREADY EXISTS", "error", TOAST_NOTICE_MS);
          return;
        }
        pack.categories = pack.categories.map((c) =>
          c === oldCat ? nextCat : c
        );
        pack.phoneBook = pack.phoneBook.map((p) =>
          p.category === oldCat ? { ...p, category: nextCat } : p
        );
        pack.links = pack.links.map((l) =>
          l.category === oldCat ? { ...l, category: nextCat } : l
        );
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast("CATEGORY RENAMED", "success");
      });

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);
      actions.append(cancelBtn, saveBtn);

      bodyEl.append(
        buildStudioLabeledField(
          "CATEGORY NAME",
          "inp-studio-rename-category",
          inp
        ),
        actions
      );
    }
  });
}

export function requestDeleteStudioCategory(
  pack: StudioWorkspacePack,
  cat: string
): void {
  if (pack.categories.length <= 1) {
    showToast(
      "AT LEAST ONE COMPANY CATEGORY IS REQUIRED",
      "error",
      TOAST_NOTICE_MS
    );
    return;
  }
  const remaining = pack.categories.filter((c) => c !== cat);
  const affectedCount =
    pack.phoneBook.filter((p) => p.category === cat).length +
    pack.links.filter((l) => l.category === cat).length;

  if (affectedCount === 0) {
    void openConfirmModal({
      title: "DELETE CATEGORY",
      message: `DELETE EMPTY CATEGORY "${cat}"?`,
      cancelLabel: "CANCEL",
      confirmLabel: "DELETE CATEGORY",
      tone: "danger",
      closeOnBackdrop: false
    }).then((ok) => {
      if (!ok) return;
      pack.categories = remaining;
      commitStudioPackMutation();
      showToast("CATEGORY DELETED", "info");
    });
    return;
  }

  openCustomModal({
    id: "modal_studio_delete_category_reassign",
    title: "DELETE CATEGORY",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const msg = document.createElement("div");
      msg.className = "studio-prose-sub";
      msg.textContent = `Category "${cat}" is assigned to ${affectedCount} entry(ies). Select a category to reassign them before deleting.`;

      const sel = document.createElement("select");
      sel.id = "sel-studio-reassign-category";
      for (const r of remaining) {
        const opt = document.createElement("option");
        opt.value = r;
        opt.textContent = r;
        sel.appendChild(opt);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.id = "btn-studio-confirm-delete-category";
      delBtn.className = "btn-danger";
      delBtn.textContent = "DELETE CATEGORY";
      delBtn.addEventListener("click", () => {
        const targetCat = sel.value || remaining[0]!;
        pack.categories = remaining;
        pack.phoneBook = pack.phoneBook.map((p) =>
          p.category === cat ? { ...p, category: targetCat } : p
        );
        pack.links = pack.links.map((l) =>
          l.category === cat ? { ...l, category: targetCat } : l
        );
        handle.close();
        commitStudioPackMutation();
        showToast(
          `DELETED "${cat}" — REASSIGNED TO ${targetCat}`,
          "info"
        );
      });

      actions.append(cancelBtn, delBtn);
      bodyEl.append(
        msg,
        buildStudioLabeledField(
          "REASSIGN ENTRIES TO",
          "sel-studio-reassign-category",
          sel
        ),
        actions
      );
    }
  });
}
