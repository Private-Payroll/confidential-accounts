/**
 * A claim kept in the company's rows on one piece of work, so that two requests never do it at once, even on different
 * copies of this service.
 */
import { A_CLAIM_LAPSES_AFTER_MS } from 'vaults-core/core/claim-time.js';

import type { CompanyWritesAt } from '../db/company-at.js';

/** A claim held, released by its holder. */
export interface Claim {
  /** Releases the claim once, however often it is asked. */
  readonly release: () => Promise<void>;
}

/** Where a claim taken is released: one company's rows, by the claim's key and the position it was taken at. */
export interface ClaimPlace {
  releaseClaim(key: string, position: number): Promise<void>;
}

/** The claim taken at `position`, as `Claim` holds it. */
const claimAt = (place: ClaimPlace, key: string, position: number): Claim => {
  let released: Promise<void> | undefined;
  return {
    release: () => (released ??= place.releaseClaim(key, position))
  };
};

/**
 * Claims `key` in `company` until it is released, or until it lapses (`A_CLAIM_LAPSES_AFTER_MS`).
 * @returns the claim, or null when another request holds it.
 */
export const claimed = async (
  company: Pick<CompanyWritesAt, 'write'> & ClaimPlace,
  key: string,
  lapsesAfterMs: number = A_CLAIM_LAPSES_AFTER_MS
): Promise<Claim | null> => {
  const at = await company.write((ops) => ops.takeClaim(key, lapsesAfterMs));
  return at === null ? null : claimAt(company, key, at);
};
