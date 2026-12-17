import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import type {
  PackChangelogReleaseEntry,
  StudioComparablePackSnapshot
} from "@pages/studio/studio-changelog";
import {
  DEFAULT_STUDIO_CATEGORIES,
  type PackWeatherAlertEntry,
  type ValidatedFleetRosterEntry,
  type ValidatedPackCompanyProfile,
  type ValidatedPackEtopsConfig,
  type ValidatedPackLinkEntry,
  type ValidatedPackLotoConfig,
  type ValidatedPackPhoneEntry,
  type ValidatedPackTaskEntry
} from "@pages/studio/studio-schemas";
import type { EtopsScopeValue } from "@shared/lib/etops-rules";

export type StudioThemeMode = "dark" | "light" | "stealth";
export type StudioRoleId = "create" | "audit" | "publish";
export type StudioPipelineStage = "editing" | "compiled" | "approved";
export type StudioSourceMode = "folder_rw" | "folder_ro" | "zip_memory";
export type StudioTabId =
  | "company_profile"
  | "fleet"
  | "documents"
  | "tasks"
  | "loto"
  | "phone_links"
  | "weather_alerts"
  | "package";
export type StudioDirectorySubTab = "phone" | "links" | "config";
export type StudioFleetSubTab = "roster" | "etops";

export interface FileSystemWritableLike {
  write(data: Uint8Array | string | Blob): Promise<void>;
  close(): Promise<void>;
}

export interface FileSystemFileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
  createWritable?(): Promise<FileSystemWritableLike>;
}

export interface FileSystemDirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  entries(): AsyncIterableIterator<
    [string, FileSystemFileHandleLike | FileSystemDirectoryHandleLike]
  >;
  getDirectoryHandle(
    name: string,
    options?: { readonly create?: boolean }
  ): Promise<FileSystemDirectoryHandleLike>;
  getFileHandle(
    name: string,
    options?: { readonly create?: boolean }
  ): Promise<FileSystemFileHandleLike>;
  removeEntry?(
    name: string,
    options?: { readonly recursive?: boolean }
  ): Promise<void>;
}

export interface StudioFolderItem {
  readonly id: string;
  readonly packItemId: string;
  readonly name: string;
  readonly parentId: string | null;
}

export interface StudioDocumentItem {
  readonly packItemId: string;
  readonly kind: "pdf" | "image" | "card";
  readonly title: string;
  readonly ata: string;
  readonly fleets: readonly string[];
  readonly allFleets: boolean;
  readonly etopsScope?: EtopsScopeValue;
  readonly folderId: string | null;
  readonly pinned: boolean;
  readonly notes: string;
  readonly cardBody: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly binaryBytes: Uint8Array | null;
}

export interface StudioWorkspacePack {
  sourceMode: StudioSourceMode;
  dirHandle: FileSystemDirectoryHandleLike | null;
  readDirHandle?: FileSystemDirectoryHandleLike | null;
  archiveFileBlob?: Blob | File | null;
  knownArchiveCount?: number;
  packId: string;
  packName: string;
  version: string;
  categories: string[];
  stations: string[];
  packDownloadUrl?: string;
  companyProfile: ValidatedPackCompanyProfile;
  etopsConfig: ValidatedPackEtopsConfig;
  fleetRoster: ValidatedFleetRosterEntry[];
  folders: StudioFolderItem[];
  documents: StudioDocumentItem[];
  tasks: ValidatedPackTaskEntry[];
  lotoConfig: ValidatedPackLotoConfig;
  phoneBook: ValidatedPackPhoneEntry[];
  links: ValidatedPackLinkEntry[];
  weatherAlerts: PackWeatherAlertEntry[];
  changelogEntries?: PackChangelogReleaseEntry[];
  autoBaseline?: StudioComparablePackSnapshot | null;
  folderSessionBaseline?: StudioComparablePackSnapshot | null;
  previousBaseline?: StudioComparablePackSnapshot | null;
}

export interface StudioAuditZipSlot {
  readonly fileName: string;
  readonly snapshot: StudioComparablePackSnapshot;
  readonly archiveBytes?: Uint8Array | null;
  readonly isCompiledCandidate?: boolean;
}

export interface StudioAuditApprovalSummary {
  readonly status: "passed";
  readonly contentHash: string;
  readonly auditedBy: string;
  readonly auditedAt: string;
  readonly findings?: string;
  readonly signature?: string;
  readonly keyId?: string;
  readonly orgId?: string;
}

export interface StudioAuditRejectionRecord {
  readonly status: "failed";
  readonly auditedBy: string;
  readonly auditedAt: string;
  readonly findings: string;
  readonly packName: string;
  readonly packId: string;
  readonly proposedVersion: string;
  readonly baselineLabel: string;
}

export interface StudioPublishLoadedRecord {
  readonly fileName: string;
  readonly zipBytes: Uint8Array | null;
  readonly gateStatus: "approved" | "unsigned_draft" | "tampered";
  readonly gateDetail: string;
  readonly packName: string;
  readonly packId: string;
  readonly version: string;
  readonly releaseNotes: string;
  readonly packDownloadUrl: string;
  readonly auditApproval: StudioAuditApprovalSummary | null;
}

export interface StudioStandaloneAuditState {
  readonly active: boolean;
  readonly baseSlot: StudioAuditZipSlot | null;
  readonly proposedSlot: StudioAuditZipSlot | null;
  readonly rejection: StudioAuditRejectionRecord | null;
  readonly approvedFileName: string | null;
}

export interface StudioSelectionSnapshot {
  readonly selectedFolderId: string | null;
  readonly selectedDocId: string | null;
  readonly selectedTaskId: string | null;
  readonly directorySubTab: StudioDirectorySubTab;
  readonly directoryStationFilter: string;
  readonly directoryCategoryFilter: string;
  readonly fleetSubTab: StudioFleetSubTab;
  readonly fleetRosterSearch: string;
  readonly fleetRosterFleetFilter: string;
  readonly fleetRosterEtopsOnly: boolean;
}

export interface StudioVolatileFlyerState {
  readonly packUrlDraft: string;
  readonly crewQrPayload: string;
  readonly stationHeader: string;
}

export interface StudioVolatileStateSnapshot {
  readonly theme: StudioThemeMode;
  readonly activeRole: StudioRoleId;
  readonly pipelineStage: StudioPipelineStage;
  readonly compiledCandidateFileName: string | null;
  readonly activeTab: StudioTabId;
  readonly isDirty: boolean;
  readonly isSyncingDisk: boolean;
  readonly compactNoticeDismissed: boolean;
  readonly pack: StudioWorkspacePack | null;
  readonly selection: StudioSelectionSnapshot;
  readonly audit: StudioStandaloneAuditState;
  readonly publishRecord: StudioPublishLoadedRecord | null;
}

export function formatTodayStudioVersion(now = new Date()): string {
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  return `${yyyy}.${mm}.${dd}`;
}

export function slugifyStudioPackId(rawName: string): string {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "company-pack";
}

export function formatStudioSourceModeLabel(mode: StudioSourceMode): string {
  if (mode === "folder_rw") return "FOLDER: READ-WRITE";
  if (mode === "folder_ro") return "FOLDER: READ-ONLY";
  return "ZIP IN MEMORY";
}

export function createBlankStudioPack(packNameRaw = "COMPANY MASTER PACK"): StudioWorkspacePack {
  const packName =
    packNameRaw === "" ? "" : sanitizeUpperTitleField(packNameRaw, 80) || "COMPANY MASTER PACK";
  return {
    sourceMode: "zip_memory",
    dirHandle: null,
    packId: slugifyStudioPackId(packName || "company-pack"),
    packName,
    version: formatTodayStudioVersion(),
    categories: [...DEFAULT_STUDIO_CATEGORIES],
    stations: [],
    companyProfile: { companyFleets: [], carrierFilter: null },
    etopsConfig: { mode: "none", etopsAtaChapters: [] },
    fleetRoster: [],
    folders: [],
    documents: [],
    tasks: [],
    lotoConfig: { cbFormatMode: "oem", customTypes: [], customFields: [], customDoors: [] },
    phoneBook: [],
    links: [],
    weatherAlerts: [],
    changelogEntries: [],
    autoBaseline: null
  };
}
