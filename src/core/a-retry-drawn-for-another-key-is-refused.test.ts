/** A retry drawn for another account, run or pay key than the payment it retries is refused in words a person can act on. */
import { refuseRetryMaterialThatIsNotItsPeople } from 'vaults-core/core/run-raising.js';
import type { PayrollRun, RunPayout } from 'vaults-core/core/types.js';
import { anEmptyRun } from 'vaults-web-shared/testing/a-round-as-a-one-off-test-reads-it.js';
import { describe, expect, it } from 'vitest';

const LEG = 'aa'.repeat(32) + ':shielded';
const ROOT = '03'.repeat(32);
const RAISED_UNDER = { accountId: 'acct_1', runId: '02'.repeat(32), payKeyEpoch: 1 };

const raised: RunPayout = {
  root: '00'.repeat(32),
  payees: 1n,
  opensAt: 1n,
  closesAt: 2n,
  vault: 'c5'.repeat(32),
  leaves: ['01'.repeat(32)],
  facts: [],
  runId: RAISED_UNDER.runId,
  payKeyEpoch: RAISED_UNDER.payKeyEpoch
};
const run: PayrollRun = { ...anEmptyRun('acct_1', '2026-01'), payout: { [LEG]: raised } };

const refusalOf = (identity: typeof RAISED_UNDER): string => {
  try {
    refuseRetryMaterialThatIsNotItsPeople(
      run,
      LEG,
      [0],
      { run: { root: ROOT, payees: 1n }, leaves: ['01'.repeat(32)], identity },
      () => ROOT
    );
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return 'accepted';
};

const SAID =
  'This retry was drawn for a different account, run or pay key than the payment it retries. Nothing was raised. Prepare the retry again from run run_x and send it.';

describe('a retry drawn for another key than its payment is refused in plain words', () => {
  it.each([
    ['an older pay key', { ...RAISED_UNDER, payKeyEpoch: 0 }],
    ['another run', { ...RAISED_UNDER, runId: '04'.repeat(32) }],
    ['another account', { ...RAISED_UNDER, accountId: 'acct_2' }]
  ])('%s says what to do next', (_name, identity) => {
    // RED WHEN: the refusal goes back to naming epochs and ids a person cannot read.
    expect(refusalOf(identity)).toBe(SAID);
  });

  it('a retry drawn for the same account, run and pay key is accepted', () => {
    // RED WHEN: the check refuses a retry built under the leg's own key.
    expect(refusalOf(RAISED_UNDER)).toBe('accepted');
  });
});
