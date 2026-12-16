import { sanitizeOptionalPackId } from "@shared/lib/format";

export const COMPANY_PACK_READ_ONLY_CODE = "COMPANY_PACK_READ_ONLY" as const;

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
