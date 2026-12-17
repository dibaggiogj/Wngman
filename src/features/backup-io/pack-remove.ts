import {
  LOCAL_DOC_PREFS_IDB_KEY,
  type StoredLocalDocPrefsRecord
} from "@entities/docs/local-doc-prefs";
import {
  ensurePhoneBookLoaded,
  ensurePhoneLinksPackMetaLoaded,
  ensureQuickLinksLoaded,
  getPhoneContacts,
  getQuickLinks,
  sortPhoneContactsAz,
  sortQuickLinksAz
} from "@entities/docs/phone-links";
import {
  getAllDocFolders,
  getAllDocuments,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  getLotoConfig,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import {
  COMPANY_FLEET_ROSTER_IDB_KEY,
  createDefaultCompanyEtopsPrefs,
  getCompanyFleetRoster,
  type StoredCompanyFleetRosterRecord
} from "@entities/profile/company-pack-prefs";
import {
  markDurableUnsavedChange,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import { getAllTaskTemplates } from "@entities/tasks/store";
import {
  ensureCompanyWeatherAlertsLoaded,
  getCompanyWeatherAlerts
} from "@entities/weather-alerts/store";
import {
  commitCompanyPackStoresTx,
  reloadCompanyPackStoresAndBroadcast
} from "@features/backup-io/pack-company-restore";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { deleteLocalBinary } from "@shared/storage/opfs";

export interface InstalledCompanyPackCounts {
  readonly docs: number;
  readonly folders: number;
  readonly tasks: number;
  readonly lotoItems: number;
  readonly contactsAndLinks: number;
  readonly tails: number;
  readonly weatherAlerts: number;
}

export async function getInstalledCompanyPackCounts(): Promise<InstalledCompanyPackCounts> {
  await Promise.all([
    ensurePhoneBookLoaded(),
    ensureQuickLinksLoaded(),
    ensurePhoneLinksPackMetaLoaded(),
    ensureCompanyWeatherAlertsLoaded()
  ]);
  const loto = getLotoConfig();
  const lotoItems =
    loto.lotoTypes.filter((t) => !t.isBuiltIn && hasCompanyPackOwnership(t))
      .length +
    loto.customFields.filter(hasCompanyPackOwnership).length +
    loto.doorDefinitions.filter(
      (d) => !d.isBuiltIn && hasCompanyPackOwnership(d)
    ).length;

  return {
    docs: getAllDocuments().filter(hasCompanyPackOwnership).length,
    folders: getAllDocFolders().filter(hasCompanyPackOwnership).length,
    tasks: getAllTaskTemplates().filter(hasCompanyPackOwnership).length,
    lotoItems,
    contactsAndLinks:
      getPhoneContacts().filter(hasCompanyPackOwnership).length +
      getQuickLinks().filter(hasCompanyPackOwnership).length,
    tails: getCompanyFleetRoster().length,
    weatherAlerts: getCompanyWeatherAlerts().filter(hasCompanyPackOwnership).length
  };
}

/**
 * Atomically strips strictly `packId`-owned records across DOCUMENTS (plus
 * company folders & linked OPFS binaries), TASKS, LOTO CONFIG, PHONE & LINKS,
 * TAIL ROSTER, pack release notes, and active pack metadata while leaving all
 * personal items, PROFILE preferences, CERTIFICATIONS, LOCAL WORK HISTORY,
 * TOOL BOX presets, CREW ACCESS, and open LEFT RAIL aircraft 100% untouched.
 */
export async function removeInstalledMasterPack(): Promise<InstalledCompanyPackCounts> {
  const counts = await getInstalledCompanyPackCounts();
  const nowMs = Date.now();

  const allFolders = getAllDocFolders();
  const removedFolderIds = new Set(
    allFolders.filter(hasCompanyPackOwnership).map((f) => f.id)
  );
  const keptFolders = allFolders.filter((f) => !hasCompanyPackOwnership(f));

  const allDocs = getAllDocuments();
  const removedDocs = allDocs.filter(hasCompanyPackOwnership);
  const keptDocs: LocalDocumentMeta[] = allDocs
    .filter((d) => !hasCompanyPackOwnership(d))
    .map((d) =>
      d.folderId && removedFolderIds.has(d.folderId)
        ? { ...d, folderId: null, updatedAt: nowMs }
        : d
    );

  const prunedLocalDocPrefs: StoredLocalDocPrefsRecord = {
    key: LOCAL_DOC_PREFS_IDB_KEY,
    pinnedByKey: {},
    lastPageByKey: {},
    updatedAt: nowMs
  };

  const keptTasks = getAllTaskTemplates().filter(
    (t) => !hasCompanyPackOwnership(t)
  );

  const curLoto = getLotoConfig();
  const keptLoto: LotoConfigRecord = {
    ...curLoto,
    id: "singleton",
    lotoTypes: curLoto.lotoTypes.filter(
      (t) => t.isBuiltIn || !hasCompanyPackOwnership(t)
    ),
    customFields: curLoto.customFields.filter(
      (f) => !hasCompanyPackOwnership(f)
    ),
    doorDefinitions: curLoto.doorDefinitions.filter(
      (d) => d.isBuiltIn || !hasCompanyPackOwnership(d)
    ),
    updatedAt: nowMs
  };

  const keptPhones = sortPhoneContactsAz(
    getPhoneContacts().filter((p) => !hasCompanyPackOwnership(p))
  );
  const keptLinks = sortQuickLinksAz(
    getQuickLinks().filter((l) => !hasCompanyPackOwnership(l))
  );
  const rosterRecord: StoredCompanyFleetRosterRecord = {
    key: COMPANY_FLEET_ROSTER_IDB_KEY,
    entries: [],
    updatedAt: nowMs
  };
  const prefsRecord = createDefaultCompanyEtopsPrefs(nowMs);
  const keptWeatherAlerts = getCompanyWeatherAlerts().filter(
    (w) => !hasCompanyPackOwnership(w)
  );

  await runWithUnsavedTrackingSuspended(async () => {
    await commitCompanyPackStoresTx({
      phones: keptPhones,
      links: keptLinks,
      packs: [],
      localDocPrefs: prunedLocalDocPrefs,
      rosterRecord,
      prefsRecord,
      lotoConfig: keptLoto,
      tasks: keptTasks,
      folders: keptFolders,
      docs: keptDocs,
      weatherAlerts: keptWeatherAlerts,
      nowMs
    });

    const survivingOpfsPaths = new Set(keptDocs.map((d) => d.opfsPath).filter(Boolean));
    for (const removed of removedDocs) {
      if (removed.opfsPath && !survivingOpfsPaths.has(removed.opfsPath)) {
        await deleteLocalBinary(removed.opfsPath).catch(() => {});
      }
    }

    await reloadCompanyPackStoresAndBroadcast();
  });

  await markDurableUnsavedChange(1);
  return counts;
}
