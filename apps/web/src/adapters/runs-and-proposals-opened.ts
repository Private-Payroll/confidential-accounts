import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { Proposal, SealedProposal } from 'vaults-core/core/types.js';
import { type HeldForReading, keysByPurpose } from 'vaults-web-shared/keys-by-purpose.js';

import { SERVICE } from './company-rows.js';

/**
 * A proposal as this device reads it, with the key of the epoch it was sealed at: what it is and says comes from the seal alone,
 * and of what is served beside it only the fields named here. What it pays stays sealed.
 * @throws when it does not open
 */
export function openProposal(rec: SealedProposal, readWith: HeldForReading): Proposal {
  const { id, accountId, status, createdAt, executedAt, digest, chainId, txRef } = rec;
  const beside = {
    id,
    accountId,
    status,
    createdAt,
    digest,
    chainId,
    ...(executedAt === undefined ? {} : { executedAt }),
    ...(txRef === undefined ? {} : { txRef })
  };
  return {
    ...openRecord<Omit<Proposal, keyof typeof beside>>(
      SERVICE.proposalsRecord,
      accountId,
      rec.sealed,
      keysByPurpose(readWith).at(rec.keyEpoch)
    ),
    ...beside
  } as Proposal;
}
