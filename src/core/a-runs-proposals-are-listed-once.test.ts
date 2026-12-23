/*
 * A run's proposals are listed once, inside its seal; the list outside is made only from what is inside, and a run whose
 * outside list says anything else is not opened, so a filing cannot name one proposal to the service and another to devices.
 */
import { randomBytes, toHex } from 'vaults-core/core/crypto.js';
import {
  openSealedRun,
  proposalListOf,
  PROPOSALS_OUTSIDE_ARE_NOT_INSIDE,
  sealedRunOf
} from 'vaults-core/core/run-legs.js';
import type { PayrollRun, RunPayout, SealedRun } from 'vaults-core/core/types.js';
import { anEmptyRun } from 'vaults-web-shared/testing/a-round-as-a-one-off-test-reads-it.js';
import { describe, expect, it } from 'vitest';

const KEY = toHex(randomBytes(32));
const LEG = 'aa'.repeat(32) + ':shielded';
const payout = (retries: string[]): RunPayout => ({
  root: '00'.repeat(32),
  payees: 1n,
  opensAt: 1n,
  closesAt: 2n,
  vault: 'c5'.repeat(32),
  leaves: ['01'.repeat(32)],
  facts: [],
  runId: '02'.repeat(32),
  payKeyEpoch: 0,
  retries: retries.map((proposalId) => ({
    originalIndices: [0],
    root: '03'.repeat(32),
    payees: 1n,
    opensAt: 1n,
    closesAt: 2n,
    vault: 'c5'.repeat(32),
    proposalId,
    proposedBy: 'seat_1',
    payKeyEpoch: 0,
    leaves: ['04'.repeat(32)],
    at: '2026-10-08T00:00:00.000Z'
  }))
});
const run = (proposalIds: Record<string, string>, retries: string[] = []): PayrollRun => ({
  ...anEmptyRun('acc_1', '2026-11'),
  id: 'run_abcdefghijkl',
  status: 'proposed',
  proposalIds,
  ...(Object.keys(proposalIds).length === 0 ? {} : { payout: { [LEG]: payout(retries) } })
});
const kept = (r: PayrollRun): SealedRun => sealedRunOf(r, KEY, 0);

describe("A RUN'S PROPOSALS, OUTSIDE ITS SEAL AND IN", () => {
  it("THE LIST OUTSIDE IS EACH LEG'S PROPOSAL AND EVERY RETRY'S, MADE FROM INSIDE, AND THE RUN OPENS", () => {
    const r = run({ [LEG]: 'prp_leg' }, ['prp_retry_b', 'prp_retry_a']);
    const sealed = kept(r);
    /* RED WHEN: the list outside leaves out a retry's proposal, or a leg's, or is not in one order. */
    expect(sealed.proposalIds).toEqual(['prp_leg', 'prp_retry_a', 'prp_retry_b']);
    expect(proposalListOf(r)).toEqual(sealed.proposalIds);
    /* RED WHEN: a run sealed as it is kept does not open again as itself. */
    expect(openSealedRun(sealed, KEY).proposalIds).toEqual({ [LEG]: 'prp_leg' });
    /* A drawn run, raised as nothing yet, lists nothing and opens. */
    expect(openSealedRun(kept(run({})), KEY).proposalIds).toEqual({});
    /* Listed in another order is the same list. */
    expect(() => openSealedRun({ ...sealed, proposalIds: [...sealed.proposalIds!].reverse() }, KEY)).not.toThrow();
  });

  it('A RUN WHOSE LIST OUTSIDE NAMES A PROPOSAL ITS SEAL DOES NOT, OR LEAVES ONE OUT, IS NOT OPENED', () => {
    const sealed = kept(run({ [LEG]: 'prp_leg' }, ['prp_retry']));
    /* One the seal does not name, the leg's own left out, a retry swapped, one named twice, and none at all. */
    const lists: (string[] | undefined)[] = [
      ['prp_leg', 'prp_retry', 'prp_other'],
      ['prp_retry'],
      ['prp_leg', 'prp_other'],
      ['prp_leg', 'prp_leg', 'prp_retry'],
      undefined
    ];
    for (const proposalIds of lists) {
      const { proposalIds: _drop, ...rest } = sealed;
      const changed: SealedRun = proposalIds === undefined ? rest : { ...rest, proposalIds };
      /* RED WHEN: a run is opened while its list outside, which the service checks a raise against, says other than its seal. */
      expect(() => openSealedRun(changed, KEY), JSON.stringify(proposalIds)).toThrow(PROPOSALS_OUTSIDE_ARE_NOT_INSIDE);
    }
  });
});
