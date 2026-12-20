import { describe, expect, it, vi } from 'vitest';

import type * as roundOpenedHereModule from '../../../../packages/web-shared/src/round-opened-here.js';
import type * as runRebuiltHereModule from '../../../../packages/web-shared/src/run-rebuilt-here.js';
import type * as vaultPageDoorsModule from '../../../../packages/web-shared/src/vault-page-doors.js';
import { aSealedAccount } from '../../../../src/testing/a-sealed-account-of-members.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { aServedProposal } from '../../../../src/testing/sealed-records.js';
import { aCompanyKeyHere, aCompanyOfOneSeat, aDirectoryWith, judgesServing } from './a-company-reach.test-support.js';
import { aViewServing } from './step-views.test-support.js';

// Who is leaving the company is read strictly by the wallet's seat actions: an open removal this wallet cannot open
// stops the read, so nothing is sealed to a seat whose removal it could not see.

const t = vi.hoisted(() => ({ opens: 'fails' as 'fails' | 'not-a-removal' }));
vi.mock('../../../../packages/web-shared/src/vault-page-doors.js', async (real) => ({
  ...(await real<typeof vaultPageDoorsModule>()),
  listedHere: (_dir: unknown, _kind: unknown, served: unknown) => served
}));
vi.mock('../../../../packages/web-shared/src/run-rebuilt-here.js', async (real) => ({
  ...(await real<typeof runRebuiltHereModule>()),
  standingOnChainHere: async (_records: unknown, listed: unknown) => listed
}));
vi.mock('../../../../packages/web-shared/src/round-opened-here.js', async (real) => ({
  ...(await real<typeof roundOpenedHereModule>()),
  openTheRoundHere: async () => {
    if (t.opens === 'fails') throw new Error('this proposal is sealed under a company key this wallet does not hold');
    return { governance: { kind: 'add-signer' } };
  }
}));

/*
 * The change to the company is loaded first: the opener stood in for above reaches it through its own imports, and
 * loaded first it is not loaded in the middle of them, so who is leaving is read through the stand-in.
 */
await import('../../../../packages/web-shared/src/company-change-on-device.js');
const { rotationDoorsIn } = await import('./upkeep-rotation-doors.js');

const reach = () =>
  aCompanyOfOneSeat({
    sealed: aSealedAccount('acc_1', []),
    judges: judgesServing({
      keysFoundFor: async () => aCompanyKeyHere(),
      directoryHereFor: () => async () => aDirectoryWith('acc_1', []),
      leavesFor: () => async () => [],
      vouchingFor: () => ({ runs: async () => [], identity: async () => null }),
      tagSeatsFor: () => async () => new Map()
    }),
    /* The step's view lists the company's proposals: one open removal this wallet cannot open. */
    stepView: aViewServing({ company: 'acc_1', list: async () => [aServedProposal('acc_1', 'prp_9')] }),
    builder: aWorkerAnswering({ roundsOnChain: async () => ({}) })
  });

describe('A REMOVAL THIS WALLET CANNOT OPEN STOPS THE READ OF WHO IS LEAVING', () => {
  it('an open proposal this wallet cannot open stops the read, never read as nobody leaving; one that opens as another kind is passed over', async () => {
    const doors = await rotationDoorsIn(reach());
    /* RED WHEN: a removal this wallet cannot open is read as nobody leaving, so a new key or vault secret is sealed to the seat leaving. */
    await expect(doors.leaving()).rejects.toThrow(/did not open on this device/);
    /* RED WHEN: the stop does not name the proposal that holds it up, or does not say only the signer who raised it can withdraw it. */
    await expect(doors.leaving()).rejects.toThrow(
      /proposal prp_9 did not open on this device \(this proposal is sealed under a company key this wallet does not hold\)\. Its kind could not be read/u
    );
    t.opens = 'not-a-removal';
    expect([...(await doors.leaving())]).toEqual([]);
  });
});
