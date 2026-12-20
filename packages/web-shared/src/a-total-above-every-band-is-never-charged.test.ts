/** The approvals a run's total needs under a spending policy, worked out on a device by the contract's own functions. */
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../../../contracts/managed/contract/index.js';
import { assetIdHex } from '../../../src/core/assets.js';
import { TEST_TOKEN } from '../../../src/testing/assets.js';
import { type GovernedCallDeps, spendingPolicyKeysOf } from './governed-call-builder.js';

const deps: Pick<GovernedCallDeps, 'accountPure'> = { accountPure: pureCircuits };
const band = (ceiling: string, approvals: string) => ({ ceiling, approvals });
const policy = {
  terms: {
    bands: [band('10', '1'), band('20', '2'), band('30', '3'), band('40', '4')],
    periodLimit: '100',
    periodStart: '0',
    periodLength: '86400'
  },
  blinding: 'b4'.repeat(32)
};
const pair = { vault: 'fb'.repeat(32), asset: assetIdHex(TEST_TOKEN), assetBlinding: 'ab'.repeat(32), policy };

describe("a run's total under a spending policy", () => {
  it('needs the approvals of the first band it fits, up to the highest ceiling', () => {
    // RED WHEN: a total is given another band's approvals than the first whose ceiling it fits.
    expect(spendingPolicyKeysOf(deps, { ...pair, total: '15' }).required).toBe('2');
    expect(spendingPolicyKeysOf(deps, { ...pair, total: '40' }).required).toBe('4');
  });

  it('needs no number of approvals above every band', () => {
    // RED WHEN: a total above every band is given a band, or throws rather than reading as never charged.
    expect(spendingPolicyKeysOf(deps, { ...pair, total: '41' }).required).toBeNull();
  });
});
