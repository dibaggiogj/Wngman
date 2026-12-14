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
  sanitizeCertificationExpDate,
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
    await deleteLocalPrefix("downlock");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
  });

  it("stores and deletes built-in RUN / TAXI wallet photos under downlock/wallet/run-taxi/* and blocks deleting the built-in card", async () => {
    await writeLocalBinary(
      getWalletCardOpfsPath(BUILT_IN_RUN_TAXI_CARD_ID, "front"),
      new Uint8Array([41, 42, 43])
    );
    await writeLocalBinary(
      getWalletCardOpfsPath(BUILT_IN_RUN_TAXI_CARD_ID, "back"),
      new Uint8Array([51, 52, 53])
    );

    await idbPut(IDB_STORES.PROFILE_PREFS, {
      key: "singleton",
      deviceId: "dev_clean_v1",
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
    expect(
      await readLocalBinary(getWalletCardOpfsPath(BUILT_IN_RUN_TAXI_CARD_ID, "front"))
    ).toBeNull();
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

    // Full downlock/ OPFS prefix wipe + IDB clear (mirroring CLEAR LOCAL STORAGE) purges downlock/wallet/*
    const remainingCustom = getCertificationCards()[1]!;
    await writeLocalBinary(
      getWalletCardOpfsPath(remainingCustom.id, "front"),
      new Uint8Array([77, 88])
    );
    await deleteLocalPrefix("downlock");
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await initProfileStore();
    expect(
      await readLocalBinary(getWalletCardOpfsPath(remainingCustom.id, "front"))
    ).toBeNull();
    expect(getCertificationCards()).toHaveLength(1);

    await importCertificationsFromBackup(portable);
    expect(getCertificationCards()).toHaveLength(7);
  });

  it("Q20.3: compares whole local calendar days (day-before, EXPIRES TODAY, immediate 00:00 EXPIRED) and rejects rollover dates like 2026-02-31", () => {
    expect(sanitizeCertificationExpDate("2026-02-31")).toBe("");
    expect(sanitizeCertificationExpDate("2026-02-29")).toBe("");
    expect(sanitizeCertificationExpDate("2026-04-31")).toBe("");
    expect(sanitizeCertificationExpDate("2028-02-29")).toBe("2028-02-29");
    expect(computeCertificationStatus("2026-02-31").state).toBe("none");

    const expDate = "2026-12-10";
    // Day before (local 23:45 on Dec 9) -> 1 day remaining
    const dayBeforeLate = new Date(2026, 11, 9, 23, 45, 0, 0).getTime();
    expect(computeCertificationStatus(expDate, dayBeforeLate)).toEqual({
      state: "expiring",
      daysRemaining: 1,
      label: "EXPIRES IN 1D (2026-12-10)"
    });

    // Day OF expiry (both 00:05 and 23:55 local on Dec 10) -> EXPIRES TODAY (0D)
    const dayOfEarly = new Date(2026, 11, 10, 0, 5, 0, 0).getTime();
    const dayOfLate = new Date(2026, 11, 10, 23, 55, 0, 0).getTime();
    expect(computeCertificationStatus(expDate, dayOfEarly)).toEqual({
      state: "expiring",
      daysRemaining: 0,
      label: "EXPIRES TODAY (2026-12-10)"
    });
    expect(computeCertificationStatus(expDate, dayOfLate)).toEqual({
      state: "expiring",
      daysRemaining: 0,
      label: "EXPIRES TODAY (2026-12-10)"
    });

    // Day AFTER expiry immediately at 00:00:01 local on Dec 11 -> flips immediately to EXPIRED (never lingers as "EXPIRES IN 0D")
    const dayAfterMidnight = new Date(2026, 11, 11, 0, 0, 1, 0).getTime();
    expect(computeCertificationStatus(expDate, dayAfterMidnight)).toEqual({
      state: "expired",
      daysRemaining: -1,
      label: "EXPIRED (2026-12-10)"
    });
  });
});
