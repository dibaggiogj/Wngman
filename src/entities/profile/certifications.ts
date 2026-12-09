import { LIMITS } from "@shared/config/constants";
import { makeId } from "@shared/lib/format";
import {
  deleteLocalBinary,
  deleteLocalPrefix,
  readLocalBlob,
  writeLocalBinary
} from "@shared/storage/opfs";

export type WalletCardSide = "front" | "back";

export interface RunTaxiStatus {
  readonly state: "none" | "valid" | "expiring" | "expired";
  readonly daysRemaining: number;
  readonly label: string;
}

export interface CertificationCardRecord {
  readonly id: string;
  readonly label: string;
  readonly expDate: string;
  readonly isBuiltIn: boolean;
  readonly hasFront: boolean;
  readonly hasBack: boolean;
}

export interface CertificationCardPortable {
  readonly id: string;
  readonly label: string;
  readonly expDate: string;
  readonly isBuiltIn: boolean;
}

export interface CertificationStoreHost {
  readonly getCards: () => readonly CertificationCardRecord[];
  readonly saveCards: (cards: readonly CertificationCardRecord[]) => Promise<void>;
}

export const BUILT_IN_RUN_TAXI_CARD_ID = "run-taxi";
export const BUILT_IN_RUN_TAXI_LABEL = "RUN / TAXI";
export const MAX_CERTIFICATION_CARDS = 8;

export const CERTIFICATION_PRESETS = [
  "A&P LICENSE",
  "SIDA BADGE",
  "ETOPS",
  "RII",
  "BORESCOPE",
  "ENGINE RUN"
] as const;

const LEGACY_RUN_TAXI_PATHS: Readonly<Record<WalletCardSide, string>> = {
  front: "wngman/run-taxi/front.webp",
  back: "wngman/run-taxi/back.webp"
};

let storeHost: CertificationStoreHost = {
  getCards: () => createDefaultCertificationCards(),
  saveCards: async () => {}
};

export function bindCertificationStoreHost(host: CertificationStoreHost): void {
  storeHost = host;
}

export function sanitizeCertificationCardId(rawId: unknown): string {
  return typeof rawId === "string"
    ? rawId.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40)
    : "";
}

export function sanitizeCertificationLabel(rawLabel: unknown): string {
  return typeof rawLabel === "string"
    ? rawLabel.trim().toUpperCase().replace(/\s+/g, " ").slice(0, 32)
    : "";
}

interface ParsedIsoLocalDateParts {
  readonly clean: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function parseValidIsoLocalDateParts(
  rawDate: unknown
): ParsedIsoLocalDateParts | null {
  if (typeof rawDate !== "string") return null;
  const clean = rawDate.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const probe = new Date(year, month - 1, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day
  ) {
    return null;
  }
  return { clean, year, month, day };
}

export function sanitizeCertificationExpDate(rawDate: unknown): string {
  return parseValidIsoLocalDateParts(rawDate)?.clean ?? "";
}

export function getWalletCardOpfsPath(
  cardId: string,
  side: WalletCardSide
): string {
  const cleanId = sanitizeCertificationCardId(cardId) || BUILT_IN_RUN_TAXI_CARD_ID;
  return `wngman/wallet/${cleanId}/${side}.webp`;
}

export function computeCertificationStatus(
  expDateIso: string,
  nowMs = Date.now()
): RunTaxiStatus {
  const parts = parseValidIsoLocalDateParts(expDateIso);
  if (!parts) return { state: "none", daysRemaining: 0, label: "" };

  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const nowLocal = new Date(safeNowMs);
  const todayDayUtc = Date.UTC(
    nowLocal.getFullYear(),
    nowLocal.getMonth(),
    nowLocal.getDate()
  );
  const expDayUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
  const days = Math.round((expDayUtc - todayDayUtc) / 86_400_000);

  if (days < 0) {
    return {
      state: "expired",
      daysRemaining: days,
      label: `EXPIRED (${parts.clean})`
    };
  }
  if (days === 0) {
    return {
      state: "expiring",
      daysRemaining: 0,
      label: `EXPIRES TODAY (${parts.clean})`
    };
  }
  if (days <= LIMITS.RUN_TAXI_EXPIRING_DAYS) {
    return {
      state: "expiring",
      daysRemaining: days,
      label: `EXPIRES IN ${days}D (${parts.clean})`
    };
  }
  return {
    state: "valid",
    daysRemaining: days,
    label: `CURRENT • EXP ${parts.clean}`
  };
}

export const computeRunTaxiStatus = computeCertificationStatus;

export function createDefaultCertificationCards(): CertificationCardRecord[] {
  return [
    {
      id: BUILT_IN_RUN_TAXI_CARD_ID,
      label: BUILT_IN_RUN_TAXI_LABEL,
      expDate: "",
      isBuiltIn: true,
      hasFront: false,
      hasBack: false
    }
  ];
}

export function normalizeCertificationCards(
  rawCards: unknown,
  legacyFallback: {
    readonly runTaxiExp?: unknown;
    readonly hasRunTaxiFront?: unknown;
    readonly hasRunTaxiBack?: unknown;
  } = {}
): CertificationCardRecord[] {
  const legacyExp = sanitizeCertificationExpDate(legacyFallback.runTaxiExp);
  const legacyFront = Boolean(legacyFallback.hasRunTaxiFront);
  const legacyBack = Boolean(legacyFallback.hasRunTaxiBack);

  let builtInCard: CertificationCardRecord | null = null;
  const customCards: CertificationCardRecord[] = [];
  const seenIds = new Set<string>([BUILT_IN_RUN_TAXI_CARD_ID]);

  if (Array.isArray(rawCards)) {
    for (const entry of rawCards) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Partial<CertificationCardRecord>;
      const id = sanitizeCertificationCardId(rec.id);
      if (id === BUILT_IN_RUN_TAXI_CARD_ID || rec.isBuiltIn === true) {
        if (!builtInCard) {
          builtInCard = {
            id: BUILT_IN_RUN_TAXI_CARD_ID,
            label: BUILT_IN_RUN_TAXI_LABEL,
            expDate: sanitizeCertificationExpDate(rec.expDate) || legacyExp,
            isBuiltIn: true,
            hasFront: Boolean(rec.hasFront) || legacyFront,
            hasBack: Boolean(rec.hasBack) || legacyBack
          };
        }
        continue;
      }

      const label = sanitizeCertificationLabel(rec.label);
      if (!id || !label || seenIds.has(id)) continue;
      if (customCards.length >= MAX_CERTIFICATION_CARDS - 1) continue;

      seenIds.add(id);
      customCards.push({
        id,
        label,
        expDate: sanitizeCertificationExpDate(rec.expDate),
        isBuiltIn: false,
        hasFront: Boolean(rec.hasFront),
        hasBack: Boolean(rec.hasBack)
      });
    }
  }

  const resolvedBuiltIn: CertificationCardRecord = builtInCard ?? {
    id: BUILT_IN_RUN_TAXI_CARD_ID,
    label: BUILT_IN_RUN_TAXI_LABEL,
    expDate: legacyExp,
    isBuiltIn: true,
    hasFront: legacyFront,
    hasBack: legacyBack
  };

  return [resolvedBuiltIn, ...customCards];
}

export function toPortableCertificationCards(
  cards: readonly CertificationCardRecord[]
): CertificationCardPortable[] {
  return cards.map((card) => ({
    id: card.id,
    label: card.isBuiltIn ? BUILT_IN_RUN_TAXI_LABEL : card.label,
    expDate: sanitizeCertificationExpDate(card.expDate),
    isBuiltIn: card.isBuiltIn
  }));
}

export function mergeImportedCertificationCards(
  existingLocal: readonly CertificationCardRecord[],
  importedCards: unknown,
  importedLegacyRunTaxiExp?: unknown
): CertificationCardRecord[] {
  const localById = new Map<string, CertificationCardRecord>();
  for (const c of existingLocal) localById.set(c.id, c);

  const localRunTaxi = localById.get(BUILT_IN_RUN_TAXI_CARD_ID);
  const legacyExp =
    importedLegacyRunTaxiExp !== undefined
      ? sanitizeCertificationExpDate(importedLegacyRunTaxiExp)
      : localRunTaxi?.expDate ?? "";

  if (!Array.isArray(importedCards)) {
    const nextBuiltIn: CertificationCardRecord = {
      id: BUILT_IN_RUN_TAXI_CARD_ID,
      label: BUILT_IN_RUN_TAXI_LABEL,
      expDate: legacyExp,
      isBuiltIn: true,
      hasFront: Boolean(localRunTaxi?.hasFront),
      hasBack: Boolean(localRunTaxi?.hasBack)
    };
    const rest = existingLocal.filter((c) => c.id !== BUILT_IN_RUN_TAXI_CARD_ID);
    return [nextBuiltIn, ...rest].slice(0, MAX_CERTIFICATION_CARDS);
  }

  return normalizeCertificationCards(importedCards, { runTaxiExp: legacyExp }).map(
    (inc) => {
      const existing = localById.get(inc.id);
      return {
        id: inc.id,
        label: inc.isBuiltIn ? BUILT_IN_RUN_TAXI_LABEL : inc.label,
        expDate: inc.expDate,
        isBuiltIn: inc.isBuiltIn,
        hasFront: Boolean(existing?.hasFront),
        hasBack: Boolean(existing?.hasBack)
      };
    }
  );
}

export async function addCustomCertificationCard(input: {
  readonly label: string;
  readonly expDate?: string;
}): Promise<{
  readonly ok: boolean;
  readonly card?: CertificationCardRecord;
  readonly error?: string;
}> {
  const current = storeHost.getCards();
  if (current.length >= MAX_CERTIFICATION_CARDS) {
    return {
      ok: false,
      error: `MAXIMUM ${MAX_CERTIFICATION_CARDS} CERTIFICATION CARDS REACHED`
    };
  }
  const label = sanitizeCertificationLabel(input.label);
  if (!label) return { ok: false, error: "ENTER A CERTIFICATION CARD LABEL" };
  const created: CertificationCardRecord = {
    id: makeId("cert"),
    label,
    expDate: sanitizeCertificationExpDate(input.expDate ?? ""),
    isBuiltIn: false,
    hasFront: false,
    hasBack: false
  };
  await storeHost.saveCards([...current, created]);
  return { ok: true, card: created };
}

export async function updateCertificationCardMeta(
  cardId: string,
  patch: { readonly label?: string; readonly expDate?: string }
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const current = storeHost.getCards();
  const cleanId = sanitizeCertificationCardId(cardId);
  const existing = current.find((c) => c.id === cleanId);
  if (!existing) return { ok: false, error: "CERTIFICATION CARD NOT FOUND" };
  const nextLabel = existing.isBuiltIn
    ? BUILT_IN_RUN_TAXI_LABEL
    : patch.label !== undefined
      ? sanitizeCertificationLabel(patch.label)
      : existing.label;
  if (!nextLabel) return { ok: false, error: "ENTER A CERTIFICATION CARD LABEL" };
  const nextExp =
    patch.expDate !== undefined
      ? sanitizeCertificationExpDate(patch.expDate)
      : existing.expDate;
  await storeHost.saveCards(
    current.map((c) =>
      c.id === cleanId ? { ...c, label: nextLabel, expDate: nextExp } : c
    )
  );
  return { ok: true };
}

export async function deleteCustomCertificationCard(
  cardId: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const current = storeHost.getCards();
  const cleanId = sanitizeCertificationCardId(cardId);
  const existing = current.find((c) => c.id === cleanId);
  if (!existing) return { ok: false, error: "CERTIFICATION CARD NOT FOUND" };
  if (existing.isBuiltIn || cleanId === BUILT_IN_RUN_TAXI_CARD_ID) {
    return { ok: false, error: "BUILT-IN RUN / TAXI CARD CANNOT BE DELETED" };
  }
  await deleteLocalPrefix(`wngman/wallet/${cleanId}`);
  await storeHost.saveCards(current.filter((c) => c.id !== cleanId));
  return { ok: true };
}

export async function saveCertificationWalletImage(
  cardId: string,
  side: WalletCardSide,
  blob: Blob
): Promise<void> {
  const cleanId = sanitizeCertificationCardId(cardId) || BUILT_IN_RUN_TAXI_CARD_ID;
  await writeLocalBinary(getWalletCardOpfsPath(cleanId, side), blob);
  await storeHost.saveCards(
    storeHost.getCards().map((c) =>
      c.id !== cleanId
        ? c
        : side === "front"
          ? { ...c, hasFront: true }
          : { ...c, hasBack: true }
    )
  );
}

export async function readCertificationWalletImage(
  cardId: string,
  side: WalletCardSide
): Promise<Blob | null> {
  const cleanId = sanitizeCertificationCardId(cardId) || BUILT_IN_RUN_TAXI_CARD_ID;
  const primary = await readLocalBlob(
    getWalletCardOpfsPath(cleanId, side),
    "image/webp"
  );
  if (primary) return primary;
  return cleanId === BUILT_IN_RUN_TAXI_CARD_ID
    ? readLocalBlob(LEGACY_RUN_TAXI_PATHS[side], "image/webp")
    : null;
}

export async function deleteCertificationWalletImage(
  cardId: string,
  side: WalletCardSide
): Promise<void> {
  const cleanId = sanitizeCertificationCardId(cardId) || BUILT_IN_RUN_TAXI_CARD_ID;
  await deleteLocalBinary(getWalletCardOpfsPath(cleanId, side));
  if (cleanId === BUILT_IN_RUN_TAXI_CARD_ID) {
    await deleteLocalBinary(LEGACY_RUN_TAXI_PATHS[side]);
  }
  await storeHost.saveCards(
    storeHost.getCards().map((c) =>
      c.id !== cleanId
        ? c
        : side === "front"
          ? { ...c, hasFront: false }
          : { ...c, hasBack: false }
    )
  );
}

export function collectDroppedCustomCertCardIds(
  previousCards: readonly CertificationCardRecord[],
  nextCards: readonly CertificationCardRecord[]
): string[] {
  const surviving = new Set(nextCards.map((c) => c.id));
  return previousCards
    .filter(
      (c) =>
        !c.isBuiltIn &&
        c.id !== BUILT_IN_RUN_TAXI_CARD_ID &&
        !surviving.has(c.id)
    )
    .map((c) => c.id);
}

export async function purgeDroppedCustomCertWalletFolders(
  droppedIds: readonly string[]
): Promise<void> {
  for (const rawId of droppedIds) {
    const cleanId = sanitizeCertificationCardId(rawId);
    if (!cleanId || cleanId === BUILT_IN_RUN_TAXI_CARD_ID) continue;
    await deleteLocalPrefix(`wngman/wallet/${cleanId}`);
  }
}

export async function importCertificationsFromBackup(
  importedCards: unknown,
  importedLegacyRunTaxiExp?: unknown
): Promise<void> {
  const prev = storeHost.getCards();
  const next = mergeImportedCertificationCards(
    prev,
    importedCards,
    importedLegacyRunTaxiExp
  );
  const dropped = collectDroppedCustomCertCardIds(prev, next);
  await storeHost.saveCards(next);
  if (dropped.length > 0) {
    await purgeDroppedCustomCertWalletFolders(dropped);
  }
}

export async function saveRunTaxiWalletImage(
  side: WalletCardSide,
  blob: Blob
): Promise<void> {
  await saveCertificationWalletImage(BUILT_IN_RUN_TAXI_CARD_ID, side, blob);
}

export async function readRunTaxiWalletImage(
  side: WalletCardSide
): Promise<Blob | null> {
  return readCertificationWalletImage(BUILT_IN_RUN_TAXI_CARD_ID, side);
}

export async function deleteRunTaxiWalletImage(
  side: WalletCardSide
): Promise<void> {
  await deleteCertificationWalletImage(BUILT_IN_RUN_TAXI_CARD_ID, side);
}
