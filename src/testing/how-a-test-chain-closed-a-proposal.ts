/*
 * The product's proposal routes for a test, which ask the test's own chain how a proposal was closed. A running service
 * reads that from the account's history at its indexer.
 */
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';

import { closingOf } from '../server/proposal-closed-on-chain.js';
import type * as Relays from '../server/proposal-relays.js';

/** Where a company's proposals stand on the test's chain, set by the test that keeps the chain. */
export const theTestChain: {
  rounds: ((company: string, ids: readonly string[]) => Promise<Readonly<Record<string, RoundOnChain>>>) | null;
} = { rounds: null };

/** The proposal routes' module with that chain read in place of the indexer's history, for `vi.mock`. */
export const relaysOverTheTestChain = async (original: () => Promise<typeof Relays>): Promise<typeof Relays> => {
  const real = await original();
  return {
    ...real,
    proposalRelayRoutes: (deps) =>
      real.proposalRelayRoutes({
        ...deps,
        closedOnChain: async (company, chainId) =>
          closingOf((await theTestChain.rounds?.(company, [chainId]))?.[chainId.toLowerCase()])
      })
  };
};
