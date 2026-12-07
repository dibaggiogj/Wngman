import { beforeEach, describe, expect, it } from "vitest";
import {
  addCustomCertificationCard,
  BUILT_IN_RUN_TAXI_CARD_ID,
  computeCertificationStatus,
  deleteCertificationWalletImage,
  deleteCustomCertificationCard,
  getCertificationCards,
  getProfile,
  getWalletCardOpfsPath,
  importCertificationsFromBackup,
  initProfileStore,
  MAX_CERTIFICATION_CARDS,
  readCertificationWalletImage,
  readRunTaxiWalletImage,
  toPortableCertificationCards,
  updateCertificationCardMeta
} from "@entities/profile/store";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear, idbPut } from "@shared/storage/idb";
import {
  deleteLocalPrefix,
  readLocalBinary,
  resetOpfsClientForTests,
  writeLocalBinary
} from "@shared/storage/opfs";

describe("Q13.3 — Expandable CERTIFICATIONS Wallet & OPFS Lifecycle", () => {
  beforeEach(async () => {
    resetOpfsClientForTests();
    await deleteLocalPrefix("wngman");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
  });

  it("migrates legacy RUN / TAXI expiration date and legacy wngman/run-taxi/* OPFS badge photos without data loss", async () => {
    await writeLocalBinary(
      "wngman/run-taxi/front.webp",
      new Uint8Array([41, 42, 43])
    );
    await writeLocalBinary(
      "wngman/run-taxi/back.webp",
      new Uint8Array([51, 52, 53])
    );

    await idbPut(IDB_STORES.PROFILE_PREFS, {
      key: "singleton",
      deviceId: "dev_legacy_q13",
      lastName: "SMITH",
      firstInitial: "J",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] },
      carrierFilter: [],
      runTaxiExp: "2027-08-15",
      hasRunTaxiFront: true,
      hasRunTaxiBack: true,
      theme: "dark",
      railIconsOnly: false,
      uiScale: 100,
      tempUnit: "F",
      windUnit: "MPH",
      lockedCards: [],
      lastSeenWhatsNew: "",
      crewToken: "",
      crewGroupId: "",
      crewSharePayload: "",
      crewGraceExpiresAt: null,
      lastDeviceCheckinAt: 0,
      updatedAt: 1_700_000_000_000
    });

    await initProfileStore();
    const cards = getCertificationCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toEqual({
      id: BUILT_IN_RUN_TAXI_CARD_ID,
      label: "RUN / TAXI",
      expDate: "2027-08-15",
      isBuiltIn: true,
      hasFront: true,
      hasBack: true
    });

    expect(await readRunTaxiWalletImage("front")).not.toBeNull();
    expect(
      await readCertificationWalletImage(BUILT_IN_RUN_TAXI_CARD_ID, "back")
    ).not.toBeNull();

    await deleteCertificationWalletImage(BUILT_IN_RUN_TAXI_CARD_ID, "front");
    expect(await readLocalBinary("wngman/run-taxi/front.webp")).toBeNull();
    expect(getProfile().hasRunTaxiFront).toBe(false);

    const delBuiltIn = await deleteCustomCertificationCard(BUILT_IN_RUN_TAXI_CARD_ID);
    expect(delBuiltIn.ok).toBe(false);
    expect(getCertificationCards()).toHaveLength(1);
  });

  it("supports up to 8 total cards, omits expiry status when expDate is blank, and purges OPFS wallet photos on delete & full prefix wipe", async () => {
    const apRes = await addCustomCertificationCard({
      label: "a&p license",
      expDate: ""
    });
    expect(apRes.ok).toBe(true);
    expect(apRes.card?.label).toBe("A&P LICENSE");
    expect(apRes.card?.expDate).toBe("");
    expect(computeCertificationStatus(apRes.card!.expDate)).toEqual({
      state: "none",
      daysRemaining: 0,
      label: ""
    });

    const apId = apRes.card!.id;
    await writeLocalBinary(
      getWalletCardOpfsPath(apId, "front"),
      new Uint8Array([10, 20])
    );
    await writeLocalBinary(
      getWalletCardOpfsPath(apId, "back"),
      new Uint8Array([30, 40])
    );

    await updateCertificationCardMeta(apId, {
      label: "SIDA BADGE",
      expDate: "2027-04-01"
    });
    expect(
      getCertificationCards().find((c) => c.id === apId)?.label
    ).toBe("SIDA BADGE");

    for (let i = 3; i <= MAX_CERTIFICATION_CARDS; i++) {
      const r = await addCustomCertificationCard({
        label: `CERT ${i}`,
        expDate: ""
      });
      expect(r.ok).toBe(true);
    }
    expect(getCertificationCards()).toHaveLength(MAX_CERTIFICATION_CARDS);

    const ninth = await addCustomCertificationCard({ label: "OVER CAP" });
    expect(ninth.ok).toBe(false);
    expect(ninth.error).toContain("8");

    const delRes = await deleteCustomCertificationCard(apId);
    expect(delRes.ok).toBe(true);
    expect(await readLocalBinary(getWalletCardOpfsPath(apId, "front"))).toBeNull();
    expect(await readLocalBinary(getWalletCardOpfsPath(apId, "back"))).toBeNull();
    expect(getCertificationCards()).toHaveLength(7);

    // Portable projection strips device-local photo flags
    const portable = toPortableCertificationCards(getCertificationCards());
    expect(JSON.stringify(portable)).not.toContain("hasFront");
    expect(JSON.stringify(portable)).not.toContain("hasBack");

    // Full wngman OPFS prefix wipe + IDB clear (mirroring CLEAR LOCAL STORAGE) purges wngman/wallet/*
    const remainingCustom = getCertificationCards()[1]!;
    await writeLocalBinary(
      getWalletCardOpfsPath(remainingCustom.id, "front"),
      new Uint8Array([77, 88])
    );
    await deleteLocalPrefix("wngman");
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await initProfileStore();
    expect(
      await readLocalBinary(getWalletCardOpfsPath(remainingCustom.id, "front"))
    ).toBeNull();
    expect(getCertificationCards()).toHaveLength(1);

    await importCertificationsFromBackup(portable);
    expect(getCertificationCards()).toHaveLength(7);
  });
});
