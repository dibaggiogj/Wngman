import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildSafeTelHref,
  deletePhoneContact,
  deleteQuickLink,
  ensurePhoneBookLoaded,
  ensureQuickLinksLoaded,
  formatPhoneDisplay,
  getPhoneContacts,
  getQuickLinks,
  initPhoneBookStore,
  initQuickLinksStore,
  normalizeAndValidateQuickLinkUrl,
  savePhoneContact,
  saveQuickLink
} from "@entities/docs/phone-links";
import {
  getStorageHealthRecord,
  initStorageHealthStore
} from "@entities/profile/storage-health";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import {
  applyInspectedBackup,
  buildLibraryZipBytes,
  buildUnifiedFullBackupZipBytes,
  buildWorkspaceBackupPayload,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";

describe("Build Queue #17B (Q17B.1) — Dedicated LIBRARY PHONE & LINKS Stores, InfoSec Validators & Backup Round-Trip", () => {
  beforeEach(async () => {
    document.body.innerHTML = "";
    await deleteLocalPrefix("downlock");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await updateProfile({
      lastName: "JONES",
      firstInitial: "M",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    await Promise.all([
      initStorageHealthStore(),
      initPhoneBookStore(),
      initQuickLinksStore()
    ]);
  });

  it("formats 10/11/7-digit, extension, short shop extension, and +international phone numbers with strict RFC 3966 tel: URIs", () => {
    expect(formatPhoneDisplay("2145550199")).toBe("(214) 555-0199");
    expect(buildSafeTelHref("2145550199")).toBe("tel:+12145550199");

    expect(formatPhoneDisplay("1-800-555-0199")).toBe("1 (800) 555-0199");
    expect(buildSafeTelHref("1-800-555-0199")).toBe("tel:+18005550199");

    expect(formatPhoneDisplay("555.1234")).toBe("555-1234");
    expect(buildSafeTelHref("555.1234")).toBe("tel:5551234");

    expect(formatPhoneDisplay("214-555-0199 ext. 204")).toBe("(214) 555-0199 EXT 204");
    expect(buildSafeTelHref("214-555-0199 ext. 204")).toBe("tel:+12145550199;ext=204");

    expect(formatPhoneDisplay("4412")).toBe("4412");
    expect(buildSafeTelHref("4412")).toBe("tel:4412");

    expect(formatPhoneDisplay("ext 4412")).toBe("EXT 4412");
    expect(buildSafeTelHref("ext 4412")).toBe("tel:4412");

    expect(formatPhoneDisplay("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(buildSafeTelHref("+44 20 7946 0958")).toBe("tel:+442079460958");

    expect(formatPhoneDisplay("+12145550199")).toBe("+1 (214) 555-0199");
    expect(buildSafeTelHref("+12145550199")).toBe("tel:+12145550199");

    expect(formatPhoneDisplay("   ---   ")).toBe("");
    expect(buildSafeTelHref("no-digits")).toBe("");
  });

  it("enforces strict https:// port 443 validation, normalizes bare host/path only when schemeless, preserves path/query casing, and blocks all unsafe vectors", () => {
    // 1. Bare host/path normalizes to https:// while preserving exact path/query/hash casing
    const bare = normalizeAndValidateQuickLinkUrl(
      "  \u202EDRS.FAA.GOV/browse/excelExternalWindow?docId=AbC9#Sec2\u200B  "
    );
    expect(bare).toEqual({
      ok: true,
      url: "https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9#Sec2",
      host: "drs.faa.gov"
    });

    // 2. Explicit https:// and explicit :443 pass and normalize cleanly
    const explicitPort443 = normalizeAndValidateQuickLinkUrl(
      "HTTPS://MyBoeingFleet.com:443/Portal/Manuals?Rev=12A"
    );
    expect(explicitPort443).toEqual({
      ok: true,
      url: "https://myboeingfleet.com/Portal/Manuals?Rev=12A",
      host: "myboeingfleet.com"
    });

    const barePort443 = normalizeAndValidateQuickLinkUrl("drs.faa.gov:443/Search?Q=737NG");
    expect(barePort443).toEqual({
      ok: true,
      url: "https://drs.faa.gov/Search?Q=737NG",
      host: "drs.faa.gov"
    });

    // 3. Comprehensive negative InfoSec vectors
    const jsScheme = `${"java"}${"script:"}alert(1)`;
    const jsSlashes = `${"java"}${"script://"}drs.faa.gov/%0aalert(1)`;
    const blockedCandidates = [
      "",
      "   ",
      "http://drs.faa.gov/browse",
      "HTTP://BOEING.COM",
      "http:drs.faa.gov",
      jsScheme,
      jsSlashes,
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "vbscript:msgbox(1)",
      "mailto:mech@example.com",
      "ftp://files.example.com/manual.pdf",
      "blob:https://drs.faa.gov/123",
      "about:blank",
      "//drs.faa.gov/protocol-relative",
      "https://user:pass@drs.faa.gov/",
      "https://admin@drs.faa.gov/",
      "user:pass@drs.faa.gov/path",
      "https://drs.faa.gov:8443/portal",
      "drs.faa.gov:8080/portal",
      "https://intranet/manuals",
      "intranet/manuals",
      "https://localhost/api",
      "localhost/api",
      "https://hangar.local/printer",
      "https://mx.internal/portal",
      "https://portal.corp/docs",
      "https://127.0.0.1/admin",
      "127.0.0.1/admin",
      "https://0x7f000001/hex-loopback",
      "https://10.12.0.5/private",
      "https://172.16.0.1/private",
      "https://172.31.255.254/private",
      "https://192.168.1.1/router",
      "https://169.254.169.254/latest/meta-data",
      "https://100.64.0.1/cgnat",
      "https://100.127.255.254/cgnat",
      "https://0.0.0.0/",
      "https://224.0.0.1/multicast",
      "https://[::1]/ipv6-loopback",
      "[::1]/ipv6-loopback",
      "https://[fe80::1]/ipv6-linklocal",
      "https://[fd00::1]/ipv6-ula",
      "https://[2001:4860:4860::8888]/ipv6-public-literal",
      "https://drs.faa.gov/has spaces"
    ];

    for (const candidate of blockedCandidates) {
      const res = normalizeAndValidateQuickLinkUrl(candidate);
      expect(res.ok, `Expected URL candidate to be blocked: ${candidate}`).toBe(false);
    }
  });

  it("sorts PHONE and LINKS A-Z, preserves prose casing on DESCRIPTION while uppercasing NAME/TITLE, bumps durable unsavedChanges, and wipes RAM + IDB on CLEAR LOCAL STORAGE", async () => {
    const startUnsaved = getStorageHealthRecord().unsavedChanges;

    const c1 = await savePhoneContact({
      name: "  zulu avionics shop ",
      number: "2145550144",
      description: "Night lead: Ask for Mike on Ch. 3"
    });
    const c2 = await savePhoneContact({
      name: "alpha tool crib",
      number: "1-800-555-0100"
    });
    const c3 = await savePhoneContact({
      name: "mcc dispatch",
      number: "214-555-0199 ext 12",
      description: "24/7 AOG & MEL desk"
    });
    expect(c1.ok && c2.ok && c3.ok).toBe(true);
    expect(getPhoneContacts().map((c) => c.name)).toEqual([
      "ALPHA TOOL CRIB",
      "MCC DISPATCH",
      "ZULU AVIONICS SHOP"
    ]);
    expect(getPhoneContacts()[2]?.description).toBe("Night lead: Ask for Mike on Ch. 3");

    const l1 = await saveQuickLink({
      title: "  swamp weather & notams ",
      url: "aviationweather.gov/data/metar/?id=KDAL",
      description: "Check SIGMETs before pushback"
    });
    const l2 = await saveQuickLink({
      title: "airbus world",
      url: "https://w3.airbus.com/AirbusWorld?tab=TechData"
    });
    expect(l1.ok && l2.ok).toBe(true);
    expect(getQuickLinks().map((l) => `${l.title}|${l.url}`)).toEqual([
      "AIRBUS WORLD|https://w3.airbus.com/AirbusWorld?tab=TechData",
      "SWAMP WEATHER & NOTAMS|https://aviationweather.gov/data/metar/?id=KDAL"
    ]);
    expect(getQuickLinks()[1]?.description).toBe("Check SIGMETs before pushback");

    // 5 saves -> +5 durable unsavedChanges
    expect(getStorageHealthRecord().unsavedChanges).toBe(startUnsaved + 5);

    // Edit & delete bump durable unsavedChanges and re-sort A-Z
    if (c1.ok) {
      const edited = await savePhoneContact(
        {
          name: "01 emergency fire desk",
          number: "2145550911",
          description: "Airport ARFF direct line"
        },
        c1.record.id
      );
      expect(edited.ok).toBe(true);
      expect(getPhoneContacts()[0]?.name).toBe("01 EMERGENCY FIRE DESK");
    }
    if (l2.ok) {
      expect(await deleteQuickLink(l2.record.id)).toBe(true);
      expect(getQuickLinks()).toHaveLength(1);
    }
    expect(getStorageHealthRecord().unsavedChanges).toBe(startUnsaved + 7);

    // Survives cold IndexedDB re-hydration
    await Promise.all([initPhoneBookStore(), initQuickLinksStore()]);
    expect(getPhoneContacts()).toHaveLength(3);
    expect(getQuickLinks()).toHaveLength(1);

    // CLEAR LOCAL STORAGE wipes both in-memory RAM caches and IndexedDB
    await purgeAllLocalDeviceStorage();
    expect(getPhoneContacts()).toEqual([]);
    expect(getQuickLinks()).toEqual([]);
    await Promise.all([ensurePhoneBookLoaded(), ensureQuickLinksLoaded()]);
    expect(getPhoneContacts()).toEqual([]);
    expect(getQuickLinks()).toEqual([]);
  });

  it("round-trips phoneBook & quickLinks in Workspace .json and downlock-backup.zip, strips unsafe URLs on import, excludes them from coworker EXPORT LIBRARY .zip, and preserves local entries on legacy backups", async () => {
    const ph = await savePhoneContact({
      name: "dal fuel farm",
      number: "2145550177",
      description: "Call 20 min prior to defuel"
    });
    const ln = await saveQuickLink({
      title: "faa drs",
      url: "drs.faa.gov/browse?docId=AbC9",
      description: "Official AD & MMEL lookup"
    });
    expect(ph.ok && ln.ok).toBe(true);

    // Coworker EXPORT LIBRARY .zip remains strictly scoped to folders/documents/tasks/lotoConfig
    const libZipBytes = await buildLibraryZipBytes();
    const libManifestStr = strFromU8(unzipSync(libZipBytes)["manifest.json"]!);
    expect(libManifestStr).not.toContain("DAL FUEL FARM");
    expect(libManifestStr).not.toContain("phoneBook");
    expect(libManifestStr).not.toContain("quickLinks");

    // 1. Workspace .json round-trip + unsafe URL stripping during restore
    const craftedPayload = buildWorkspaceBackupPayload({
      quickLinks: [
        ...getQuickLinks(),
        {
          id: "lnk_evil_http",
          title: "INSECURE HTTP",
          url: "http://evil.example.com/login",
          description: "",
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: "lnk_evil_ip",
          title: "PRIVATE ROUTER",
          url: "https://192.168.1.1/admin",
          description: "",
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: "lnk_evil_js",
          title: "XSS",
          url: `${"java"}${"script:"}alert(1)`,
          description: "",
          createdAt: 1,
          updatedAt: 1
        }
      ]
    });

    if (ph.ok) await deletePhoneContact(ph.record.id);
    if (ln.ok) await deleteQuickLink(ln.record.id);
    expect(getPhoneContacts()).toHaveLength(0);
    expect(getQuickLinks()).toHaveLength(0);

    const jsonFile = new File([JSON.stringify(craftedPayload)], "workspace.json", {
      type: "application/json"
    });
    await applyInspectedBackup(await inspectBackupFile(jsonFile));

    expect(getPhoneContacts()).toHaveLength(1);
    expect(getPhoneContacts()[0]?.name).toBe("DAL FUEL FARM");
    expect(getPhoneContacts()[0]?.number).toBe("(214) 555-0177");
    expect(getPhoneContacts()[0]?.description).toBe("Call 20 min prior to defuel");

    // Only the safe https:// link survived; all 3 unsafe URLs were stripped!
    expect(getQuickLinks()).toHaveLength(1);
    expect(getQuickLinks()[0]?.title).toBe("FAA DRS");
    expect(getQuickLinks()[0]?.url).toBe("https://drs.faa.gov/browse?docId=AbC9");
    expect(getQuickLinks()[0]?.description).toBe("Official AD & MMEL lookup");

    // 2. Unified downlock-backup.zip round-trip across full wipe
    const fullZipBytes = await buildUnifiedFullBackupZipBytes();
    await purgeAllLocalDeviceStorage();
    expect(getPhoneContacts()).toHaveLength(0);
    expect(getQuickLinks()).toHaveLength(0);

    const zipFile = new File([fullZipBytes as BlobPart], "downlock-backup.zip", {
      type: "application/zip"
    });
    await applyInspectedBackup(await inspectBackupFile(zipFile));
    expect(getPhoneContacts()).toHaveLength(1);
    expect(getQuickLinks()).toHaveLength(1);

    // 3. Legacy backup omitting phoneBook & quickLinks preserves existing local entries
    const legacyPayload = { ...buildWorkspaceBackupPayload() };
    delete (legacyPayload as { phoneBook?: unknown }).phoneBook;
    delete (legacyPayload as { quickLinks?: unknown }).quickLinks;
    const legacyFile = new File([JSON.stringify(legacyPayload)], "legacy-ws.json", {
      type: "application/json"
    });
    await applyInspectedBackup(await inspectBackupFile(legacyFile));
    expect(getPhoneContacts()).toHaveLength(1);
    expect(getQuickLinks()).toHaveLength(1);
  });
});
