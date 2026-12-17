import { beforeEach, describe, expect, it } from "vitest";
import {
  initAircraftStore,
  openOrFocusAircraftTab,
  setAircraftFleet
} from "@entities/aircraft/store";
import { initDocsStore, saveTextCardDocument } from "@entities/docs/store";
import {
  addCustomDoorDefinition,
  getLotoConfig,
  initLotoConfigStore
} from "@entities/loto-config/store";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import { openLotoConfigModal } from "@pages/aircraft/loto-config-modal";
import {
  createDocViewModeToggleButton,
  createSortModeToggleButton,
  cycleLibraryDocViewMode,
  formatDocViewToggleLabel,
  formatSortToggleLabel,
  getLibraryFilterableFleets,
  groupActiveFleetsByManufacturer,
  renderLibraryDocFleetFilterTabs,
  renderLibraryFleetFilterTabs,
  renderMultiFleetManufacturerSelector,
  toggleLibrarySortMode,
  type LibraryDocViewMode,
  type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

describe("Q9.6 Strict MY FLEETS Manufacturer Tab Scoping & Single Amber Sort Toggle", () => {
  beforeEach(async () => {
    closeAllModals();
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await Promise.all([
      initProfileStore(),
      initLotoConfigStore(),
      initDocsStore(),
      initTasksStore(),
      initAircraftStore()
    ]);
  });

  it("groups strictly MY FLEETS by OEM A-Z in canonical model order", () => {
    const grouped = groupActiveFleetsByManufacturer([
      "737-MAX 8",
      "A321",
      "737-700",
      "737-CLASSIC",
      "E175"
    ]);

    expect(grouped.map((g) => [g.id, g.label, g.fleets])).toEqual([
      ["AIRBUS", "AIRBUS", ["A321"]],
      ["BOEING", "BOEING", ["737-CLASSIC", "737-700", "737-MAX 8"]],
      ["EMBRAER", "EMBRAER", ["E175"]]
    ]);

    const withOther = groupActiveFleetsByManufacturer([
      "737-800",
      "OTHER COMMERCIAL"
    ]);
    expect(withOther.map((g) => [g.id, g.fleets])).toEqual([
      ["BOEING", ["737-800"]],
      ["OTHER_COMMERCIAL", ["OTHER COMMERCIAL"]]
    ]);
  });

  it("Q9.6: never leaks an unselected active aircraft fleet (CRJ-200) or imported doc fleet into MY FLEETS tabs when MY FLEETS has only CRJ-700", async () => {
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "DAL",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["CRJ-700"]
      }
    });

    // Preserve existing saved CRJ-200 door definition and CRJ-200 doc without leaking CRJ-200 into MY FLEETS tabs
    await addCustomDoorDefinition({
      label: "AVIONICS BAY",
      allFleets: false,
      fleets: ["CRJ-200"]
    });
    await saveTextCardDocument({
      title: "CRJ-200 HYD CARD",
      ataChapter: "29 HYD",
      isGeneral: false,
      effectivity: ["CRJ-200"],
      notes: "",
      cardBody: "3000 PSI"
    });

    // Open an active aircraft tab manually set to CRJ-200 (not in MY FLEETS)
    const opened = await openOrFocusAircraftTab("N200RJ");
    expect(opened.ok).toBe(true);
    await setAircraftFleet(opened.aircraft!.id, "CRJ-200");

    // 1. Open LOTO CONFIG -> COWLS / DOORS
    openLotoConfigModal("doors");
    const modal = document.querySelector(".modal-box") as HTMLElement;
    expect(modal).not.toBeNull();

    // Existing saved CRJ-200 custom door remains preserved in the configured door list
    expect(getLotoConfig().doorDefinitions.map((d) => [d.label, d.fleets])).toEqual([
      ["AVIONICS BAY", ["CRJ-200"]]
    ]);

    // Manufacturer accordion shows ONLY CRJ-700 (zero CRJ-200 chip, zero false (1)/(2) active count)
    const accHead = modal.querySelector(".oem-acc-head span")?.textContent?.trim();
    expect(accHead).toBe("CRJ / BOMBARDIER REGIONAL");
    const doorChips = Array.from(modal.querySelectorAll(".fleet-toggle-chip")).map(
      (el) => el.textContent?.trim()
    );
    expect(doorChips).toEqual(["ALL FLEETS", "CRJ-700"]);
    expect(doorChips).not.toContain("CRJ-200");
    closeAllModals();

    // 2. LIBRARY -> DOCUMENTS fleet filter tabs also strictly show MY FLEETS (CRJ-700 only)
    const libFilterHost = document.createElement("div");
    const expanded = new Set<string>(["CRJ"]);
    renderLibraryDocFleetFilterTabs({
      container: libFilterHost,
      activePill: "ALL",
      expandedOems: expanded,
      onSelectPill: () => {},
      onRefresh: () => {}
    });
    const filterChips = Array.from(
      libFilterHost.querySelectorAll(".fleet-toggle-chip")
    ).map((el) => el.textContent?.trim());
    expect(filterChips).toEqual(["CRJ-700"]);

    // 3. Tapping CRJ-700 while ALL FLEETS is active clears ALL FLEETS and selects CRJ-700
    const selectorHost = document.createElement("div");
    let isAll = true;
    const selected = new Set<string>(["CRJ-200"]);
    const rerender = (): void => {
      renderMultiFleetManufacturerSelector({
        container: selectorHost,
        allLabel: "ALL FLEETS",
        isAllSelected: isAll,
        selectedFleets: selected,
        expandedOems: expanded,
        onSetAllSelected: (nextAll) => {
          isAll = nextAll;
          rerender();
        },
        onRefresh: rerender
      });
    };
    rerender();

    const selectorChips = Array.from(
      selectorHost.querySelectorAll(".fleet-toggle-chip")
    ).map((b) => b.textContent?.trim());
    expect(selectorChips).toEqual(["ALL FLEETS", "CRJ-700"]);

    const crj700Btn = Array.from(
      selectorHost.querySelectorAll(".fleet-toggle-chip")
    ).find((b) => b.textContent === "CRJ-700") as HTMLButtonElement;
    crj700Btn.click();
    expect(isAll).toBe(false);
    expect(Array.from(selected)).toEqual(["CRJ-700"]);

    // 4. Shared renderLibraryFleetFilterTabs supports TASKS (ALL-only top pill)
    const taskFilterHost = document.createElement("div");
    renderLibraryFleetFilterTabs({
      container: taskFilterHost,
      activePill: "GENERAL",
      expandedOems: expanded,
      topPills: ["ALL"],
      onSelectPill: () => {},
      onRefresh: () => {}
    });
    expect(
      Array.from(taskFilterHost.querySelectorAll(".doc-filter-pill")).map((b) =>
        b.textContent?.trim()
      )
    ).toEqual(["ALL"]);
    expect(getLibraryFilterableFleets()).toEqual(["CRJ-700"]);
  });

  it("toggles single amber sort button between SORT: ATA and SORT: A-Z", () => {
    let mode: LibrarySortMode = "ata";
    expect(formatSortToggleLabel(mode)).toBe("SORT: ATA");
    expect(toggleLibrarySortMode(mode)).toBe("az");

    const ctrl = createSortModeToggleButton(
      () => mode,
      (next) => {
        mode = next;
        ctrl.syncLabel();
      }
    );
    expect(ctrl.buttonEl.textContent).toBe("SORT: ATA");
    ctrl.buttonEl.click();
    expect(mode).toBe("az");
    expect(ctrl.buttonEl.textContent).toBe("SORT: A-Z");
    ctrl.buttonEl.click();
    expect(mode).toBe("ata");
    expect(ctrl.buttonEl.textContent).toBe("SORT: ATA");
  });

  it("cycles DOCUMENTS amber view toggle cleanly through VIEW: FOLDERS -> VIEW: ATA -> VIEW: A–Z", () => {
    let viewMode: LibraryDocViewMode = "folders";
    expect(formatDocViewToggleLabel(viewMode)).toBe("VIEW: FOLDERS");
    expect(cycleLibraryDocViewMode("folders")).toBe("ata");
    expect(cycleLibraryDocViewMode("ata")).toBe("az");
    expect(cycleLibraryDocViewMode("az")).toBe("folders");

    const ctrl = createDocViewModeToggleButton(
      () => viewMode,
      (next) => {
        viewMode = next;
        ctrl.syncLabel();
      }
    );
    expect(ctrl.buttonEl.textContent).toBe("VIEW: FOLDERS");
    ctrl.buttonEl.click();
    expect(viewMode).toBe("ata");
    expect(ctrl.buttonEl.textContent).toBe("VIEW: ATA");
    ctrl.buttonEl.click();
    expect(viewMode).toBe("az");
    expect(ctrl.buttonEl.textContent).toBe("VIEW: A–Z");
    ctrl.buttonEl.click();
    expect(viewMode).toBe("folders");
    expect(ctrl.buttonEl.textContent).toBe("VIEW: FOLDERS");
  });
});
