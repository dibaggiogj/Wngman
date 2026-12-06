import { beforeEach, describe, expect, it } from "vitest";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import {
  createSortModeToggleButton,
  formatSortToggleLabel,
  groupActiveFleetsByManufacturer,
  renderMultiFleetManufacturerSelector,
  toggleLibrarySortMode,
  type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

describe("Q7.4 Active-MY FLEETS Manufacturer Grouping & Single Amber Sort Toggle", () => {
  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
  });

  it("groups active MY FLEETS by OEM A-Z in canonical model order and surfaces extra imported fleets safely", () => {
    const grouped = groupActiveFleetsByManufacturer(
      ["737-MAX 8", "737-700", "737-CLASSIC"],
      ["A321", "E175"]
    );

    expect(grouped.map((g) => [g.id, g.label, g.fleets])).toEqual([
      ["AIRBUS", "AIRBUS", ["A321"]],
      ["BOEING", "BOEING", ["737-CLASSIC", "737-700", "737-MAX 8"]],
      ["EMBRAER", "EMBRAER", ["E175"]]
    ]);

    // Unknown custom imported fleet string falls back safely under OTHER COMMERCIAL (never hidden)
    const withUnknown = groupActiveFleetsByManufacturer(["737-800"], ["CUSTOM-JET"]);
    expect(withUnknown.map((g) => [g.id, g.fleets])).toEqual([
      ["BOEING", ["737-800"]],
      ["OTHER_COMMERCIAL", ["CUSTOM-JET"]]
    ]);
  });

  it("renders collapsible manufacturer accordions and clears ALL FLEETS when a specific fleet chip is tapped", async () => {
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "DAL",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800", "737-MAX 8"]
      }
    });

    const host = document.createElement("div");
    let isAll = true;
    const selected = new Set<string>();
    const expanded = new Set<string>(["BOEING"]);

    const rerender = (): void => {
      renderMultiFleetManufacturerSelector({
        container: host,
        allLabel: "ALL FLEETS",
        isAllSelected: isAll,
        selectedFleets: selected,
        expandedOems: expanded,
        extraFleets: ["CRJ-900"],
        onSetAllSelected: (nextAll) => {
          isAll = nextAll;
          rerender();
        },
        onRefresh: rerender
      });
    };
    rerender();

    // Both BOEING (from MY FLEETS) and CRJ / BOMBARDIER REGIONAL (from extraFleets guardrail) appear
    const accHeaders = Array.from(host.querySelectorAll(".oem-acc-head")).map((b) =>
      b.textContent?.trim()
    );
    expect(accHeaders.some((t) => t?.startsWith("BOEING"))).toBe(true);
    expect(accHeaders.some((t) => t?.startsWith("CRJ / BOMBARDIER REGIONAL"))).toBe(true);

    // Tapping 737-800 while ALL FLEETS is active automatically clears ALL FLEETS and selects 737-800
    const b738Btn = Array.from(host.querySelectorAll(".fleet-toggle-chip")).find(
      (b) => b.textContent === "737-800"
    ) as HTMLButtonElement;
    b738Btn.click();
    expect(isAll).toBe(false);
    expect(Array.from(selected)).toEqual(["737-800"]);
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
});
