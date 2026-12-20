import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';

import { accountAtOneBlockOver, accountCallChainOf } from '../../../../packages/web-shared/src/one-block-read.js';
import { publicDataProviderFor } from '../../../../packages/web-shared/src/public-data.js';
import type { CompanyChain } from '../actions/company-reach.js';
import { deployFromIndexerAt, fromIndexerAt, holdersOnChain } from './company-label-on-chain.js';

/** What an action on a company reads of the chain, at this wallet's own indexer and nowhere else: who holds the
 * account, its state at one block for a call, and its record of payments and roles that a payment is checked against. */
export function liveCompanyChain(indexer: {
  readonly indexerUri: string;
  readonly indexerWsUri: string;
}): CompanyChain {
  let reader: ReturnType<typeof publicDataProviderFor> | null = null;
  return Object.freeze({
    indexer,
    holders: async (account: AccountAddress, label: CompanyLabel) => {
      const read = await holdersOnChain(
        account,
        label,
        fromIndexerAt(indexer.indexerUri),
        deployFromIndexerAt(indexer.indexerUri)
      );
      if (read.of === 'read') return { ...read.holders, account } as AccountHoldersRead;
      return { key: `act.company.why.${read.of}` };
    },
    payments: async (account: AccountAddress, label: CompanyLabel) => {
      const read = await holdersOnChain(
        account,
        label,
        fromIndexerAt(indexer.indexerUri),
        deployFromIndexerAt(indexer.indexerUri),
        true
      );
      if (read.of === 'read' && read.payments !== undefined) return read.payments;
      return { key: `act.company.why.${read.of === 'read' ? 'unreadable' : read.of}` };
    },
    roles: async (account: AccountAddress, label: CompanyLabel, keys: readonly string[]) => {
      const read = await holdersOnChain(
        account,
        label,
        fromIndexerAt(indexer.indexerUri),
        deployFromIndexerAt(indexer.indexerUri),
        false,
        keys
      );
      if (read.of === 'read' && read.roles !== undefined) return read.roles;
      return { key: `act.company.why.${read.of === 'read' ? 'unreadable' : read.of}` };
    },
    callState: async (account: AccountAddress) => {
      reader ??= publicDataProviderFor(indexer);
      return accountCallChainOf(await accountAtOneBlockOver(await reader, account));
    }
  });
}
