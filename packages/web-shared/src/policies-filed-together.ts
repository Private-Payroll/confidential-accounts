/** A seat's versions of the company's records signed and filed as one checked batch: the wallet's, never the page's. */
import type { Hex } from 'vaults-core/core/crypto.js';

import { HttpCompanyRecordStore } from './http-company-record-store.js';
import { type FreshJudge, readsJoinedIn } from './sealed-store-reach.js';
import type { SpendingPoliciesHere } from './spending-policy-read-here.js';
import { filedTogether } from './vault-records-filed-together.js';

/**
 * Versions of the company's records signed with `signWith` and filed as one checked batch through a step's view, each
 * with its entry; `stops` says why this seat files nothing more. One refused, or of unknown outcome, stops the batch: each after it is told as not sent.
 */
export const filedTogetherThrough =
  (
    accountId: string,
    step: Parameters<typeof readsJoinedIn>[0],
    signWith: Hex,
    judge: FreshJudge,
    stops?: () => Promise<string | null>
  ): NonNullable<SpendingPoliciesHere['fileEach']> =>
  async (recs) => {
    if (recs.length === 0) return [];
    const store = new HttpCompanyRecordStore(accountId, readsJoinedIn(step, stops), signWith, judge);
    const filings = await Promise.all(recs.map((rec) => store.filingOf(rec)));
    return filedTogether((writes) => step.current().write(writes), filings);
  };
