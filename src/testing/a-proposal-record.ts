/** An open proposal's record as the account stores it, for a test that stands the account's ledger in. */
import { type Proposal, ProposalKind } from '../../contracts/managed/contract/index.js';

/** A run's record with nothing set, and what the test names over it. */
export const aProposalRecord = (named: Partial<Proposal> = {}): Proposal => ({
  kind: ProposalKind.run,
  change: new Uint8Array(32),
  window: { opensAt: 0n, closesAt: 0n },
  deadline: 0n,
  needed: 0n,
  removals: 0n,
  withdrawKey: new Uint8Array(32),
  head: new Uint8Array(32),
  payees: 1n,
  byGrant: false,
  ...named
});
