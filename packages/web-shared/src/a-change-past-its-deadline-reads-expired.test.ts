/** A change to the company still held on the chain past its deadline reads as expired; a run never does. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';

import { ProposalKind, pureCircuits } from '../../../contracts/managed/contract/index.js';
import { CLOCK_AHEAD_SECONDS } from '../../../src/core/proposal-filing.js';
import { aProposalRecord } from '../../../src/testing/a-proposal-record.js';
import { anAccountLedger } from '../../../src/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { roundsOnChainIn } from './account-rounds-read.js';

const ID = 'a1'.repeat(32);
const DEADLINE = 1_900_000_000n;
const raisedIn = [
  {
    kind: 'call',
    transaction: 't1',
    state: Uint8Array.of(1),
    entryPoint: 'propose',
    block: { height: 1, at: 1_000 },
    succeeded: true
  }
];

const NOT_CHARGED = {
  placedBy: new Uint8Array(32),
  releaseNeeded: 0n,
  releaseApprovals: 0n,
  releaseRemovals: 0n,
  charged: false
};

const readAt = (nowMs: number, isRun: boolean) => {
  const record = aProposalRecord({
    kind: isRun ? ProposalKind.run : ProposalKind.governance,
    deadline: DEADLINE
  });
  const view = anAccountLedger({
    proposals: { member: () => true, lookup: () => record },
    proposalState: { member: () => isRun, lookup: () => NOT_CHARGED },
    approvalCounts: { lookup: () => ({ read: () => 1n }) },
    removals: 0n,
    signerRoles: { member: () => false }
  });
  const deps = {
    accountPure: pureCircuits,
    accountLedger: () => view,
    runtimeState: { deserialize: () => new ContractState() },
    now: () => nowMs
  };
  return roundsOnChainIn(deps, raisedIn, [ID]).get(ID);
};

describe('A CHANGE PAST ITS DEADLINE', () => {
  it('reads as expired from its deadline less the clock margin, and not a moment before', () => {
    const at = (Number(DEADLINE) - CLOCK_AHEAD_SECONDS) * 1000;
    /* RED WHEN: a change the chain may refuse before an approval sent now lands reads as open and approvable. */
    expect(readAt(at, false)).toMatchObject({ held: 'open', expired: true });
    /* RED WHEN: a change reads as expired while an approval sent now still reaches the chain in time. */
    expect(readAt(at - 1000, false)?.expired).toBeUndefined();
  });

  it('is never said of a run, whose window and not its raise deadline bounds it', () => {
    /* RED WHEN: a run past its raise deadline reads as expired. */
    expect(readAt((Number(DEADLINE) + CLOCK_AHEAD_SECONDS) * 1000, true)?.expired).toBeUndefined();
  });
});
