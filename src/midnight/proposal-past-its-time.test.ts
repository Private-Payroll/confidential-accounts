/** A proposal's time read two ways: a close waits until the chain surely agrees, a refusal starts once it may. */
import { ProposalKind } from 'vaults-contracts/account';
import { CLOCK_AHEAD_SECONDS } from 'vaults-core/core/proposal-filing.js';
import {
  governanceMayBePastDeadline,
  mayBePastItsTime,
  runsPastTheirTime,
  surelyPastItsTime,
  voidedByARemoval
} from 'vaults-core/midnight/proposal-past-its-time.js';
import { aProposalRecord } from 'vaults-core/testing/a-proposal-record.js';
import { anAccountLedger } from 'vaults-web-shared/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { describe, expect, it } from 'vitest';

const DEADLINE = 1_900_000_000n;
const MARGIN = BigInt(CLOCK_AHEAD_SECONDS);
const change = aProposalRecord({ kind: ProposalKind.governance, deadline: DEADLINE });

describe("A PROPOSAL'S TIME", () => {
  it('is surely past only from its deadline plus the clock margin', () => {
    /* RED WHEN: a close is built while the chain may still hold the proposal inside its time. */
    expect([surelyPastItsTime(change, DEADLINE + MARGIN - 1n), surelyPastItsTime(change, DEADLINE + MARGIN)]).toEqual([
      false,
      true
    ]);
  });

  it('may be past from its deadline less the clock margin', () => {
    /* RED WHEN: an approval or carry is proved and sent when the chain may refuse it by the time it lands. */
    expect([mayBePastItsTime(change, DEADLINE - MARGIN - 1n), mayBePastItsTime(change, DEADLINE - MARGIN)]).toEqual([
      false,
      true
    ]);
  });

  it("is never a governance deadline for a run, whose window's end bounds it", () => {
    const run = aProposalRecord({ kind: ProposalKind.run, deadline: DEADLINE });
    /* RED WHEN: a run is refused for the raise deadline a change carries. */
    expect(governanceMayBePastDeadline(run, DEADLINE + MARGIN)).toBe(false);
  });

  it('is voided only for a governance proposal raised before a removal the account has counted since', () => {
    const raised = aProposalRecord({ kind: ProposalKind.governance, removals: 2n });
    /* RED WHEN: a change raised at the account's current removals is read as voided, or one a removal outran is not. */
    expect([voidedByARemoval(raised, 2n), voidedByARemoval(raised, 3n)]).toEqual([false, true]);
    /* RED WHEN: a run raised before a removal is read as voided; one more approval may still pay it. */
    expect(voidedByARemoval(aProposalRecord({ kind: ProposalKind.run, removals: 0n }), 3n)).toBe(false);
  });
});

describe('THE RUNS ANY DEVICE MAY CLOSE', () => {
  it('are the open runs surely past their window, never a change past its deadline or a run inside its window', () => {
    const id = (b: number) => new Uint8Array(32).fill(b);
    const held: [Uint8Array, ReturnType<typeof aProposalRecord>][] = [
      [id(1), aProposalRecord({ kind: ProposalKind.run, window: { opensAt: 0n, closesAt: DEADLINE } })],
      [id(2), aProposalRecord({ kind: ProposalKind.run, window: { opensAt: 0n, closesAt: DEADLINE + MARGIN } })],
      [id(3), change]
    ];
    const ledger = anAccountLedger({ proposals: { [Symbol.iterator]: () => held[Symbol.iterator]() } });
    /* RED WHEN: a run past its window is not offered for closing, or a live run or a governance change is. */
    expect(runsPastTheirTime(ledger, DEADLINE + MARGIN)).toEqual(['01'.repeat(32)]);
  });
});
