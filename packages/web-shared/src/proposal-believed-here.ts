/** Whether this device believes a proposal the service served: the one check every reader of a proposal makes. */

import { proposalFilingRefusal } from '../../../src/core/proposal-filing.js';
import { proposalEntry } from '../../../src/midnight/record-manifest.js';
import { companyRecordKey } from '../../../src/midnight/seat-directory.js';
import { isProposalFiling } from '../../../src/server/filings-checked.js';
import type { FilingJudge } from './http-sealed-pool-store.js';

/**
 * Why this device does not believe `rec` is a proposal of `accountId`, or null: its signed filing covers it for this
 * company, and `judge` holds it as the newest version, filed by a seat the directory it read believes.
 */
export const proposalRefusalHere = (judge: FilingJudge, accountId: string, rec: unknown): string | null =>
  isProposalFiling(accountId, rec)
    ? judge(
        rec.filedBy.publicKey,
        'proposal',
        companyRecordKey('proposal', rec.id),
        proposalEntry(accountId, rec),
        true,
        rec.keyEpoch
      )
    : proposalFilingRefusal(accountId, rec);
