import { sanitizeOptionalPackId } from "@shared/lib/format";

export const COMPANY_PACK_READ_ONLY_CODE = "COMPANY_PACK_READ_ONLY" as const;

/**
 * Canonical 8 `packId`-owned stores governed by `#16G` / `#16H` read-only lock,
 * `COMPANY PACK PREVIEW`, `downlock-backup.zip` round-trips, and `REMOVE MASTER PACK`.
 */
export const COMPANY_PACK_OWNED_STORES = [
  "docs_meta",
  "doc_folders",
  "task_templates",
  "loto_config",
  "phone_book_v1",
  "quick_links_v1",
  "company_fleet_roster_v1",
  "company_weather_alerts_v1"
] as const;

export type CompanyPackOwnedStoreId = (typeof COMPANY_PACK_OWNED_STORES)[number];

export class CompanyPackLockError extends Error {
  readonly code = COMPANY_PACK_READ_ONLY_CODE;

  constructor(message = "COMPANY PACK ITEM IS READ-ONLY") {
    super(message);
    this.name = "CompanyPackLockError";
  }
}

export interface CompanyPackOwnedLike {
  readonly packId?: unknown;
}

export function hasCompanyPackOwnership(
  record: CompanyPackOwnedLike | null | undefined
): boolean {
  return (
    typeof record?.packId === "string" &&
    Boolean(sanitizeOptionalPackId(record.packId))
  );
}

export function assertNotCompanyPackOwned(
  record: CompanyPackOwnedLike | null | undefined,
  noun = "ITEM"
): void {
  if (hasCompanyPackOwnership(record)) {
    throw new CompanyPackLockError(`COMPANY PACK ${noun} IS READ-ONLY`);
  }
}
