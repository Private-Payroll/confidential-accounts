// A company's claims on a send in progress, so the same send is never made twice at once.
import { z } from 'zod';

import type { CompanyScope, CompanyWrite } from '../company-store.js';

const taken = z.array(z.object({ position: z.coerce.number() }));

/**
 * Takes the claim `key`, unless another holds it and it has not lapsed.
 * @returns the position it was taken at, which releases it; null when it is held.
 */
export const takeClaim = async (s: CompanyWrite, key: string, lapsesAfterMs: number): Promise<number | null> => {
  const [row] = taken.parse(
    await s.sql`
    INSERT INTO company_claims (company, key, position) VALUES (${s.company}, ${key}, ${s.position})
    ON CONFLICT (company, key) DO UPDATE SET claimed_at = now(), position = EXCLUDED.position
    WHERE company_claims.claimed_at <= now() - make_interval(secs => ${lapsesAfterMs / 1000}::double precision)
    RETURNING position`
  );
  return row?.position ?? null;
};

/** Whether `key` is claimed now by a claim that has not lapsed. */
export const claimHeld = async (s: CompanyScope, key: string, lapsesAfterMs: number): Promise<boolean> =>
  (
    await s.sql`
    SELECT 1 FROM company_claims WHERE company = ${s.company} AND key = ${key}
    AND claimed_at > now() - make_interval(secs => ${lapsesAfterMs / 1000}::double precision)`
  ).length === 1;

/**
 * Counts the claim taken at `position` as taken now, so it lapses its bound after this moment.
 * @returns false when it lapsed and another request took it since.
 */
export const renewClaim = async (s: CompanyWrite, key: string, position: number): Promise<boolean> =>
  (
    await s.sql`
    UPDATE company_claims SET claimed_at = now()
    WHERE company = ${s.company} AND key = ${key} AND position = ${position} RETURNING 1`
  ).length === 1;

/** Releases the claim taken at `position`; one taken again since it lapsed stays its new holder's. */
export const releaseClaim = async (s: CompanyWrite, key: string, position: number): Promise<void> => {
  await s.sql`DELETE FROM company_claims WHERE company = ${s.company} AND key = ${key} AND position = ${position}`;
};
