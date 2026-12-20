/** The company's keys as a seat reads them from the chain's pay keys: no served copy needed, no link walked for a landed change. */
import { describe, expect, it } from 'vitest';

import { companyKeyOfPayKey } from '../../../src/core/company-key.js';
import type { Hex } from '../../../src/core/crypto.js';
import { newNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import { companyKeyHere, CompanyKeyNotHeld } from './company-key-here.js';
import {
  ADA,
  aRotation,
  aWorld,
  BO,
  byEpoch,
  CY,
  DEE,
  deviceOn,
  KEY0,
  PAY0,
  type World
} from './company-key-here.test-support.js';

/** A company of three where Cy left and Ada changed the key once: its world and the pay key of epoch 1. */
const changedOnce = async (): Promise<{ readonly w: World; readonly pay1: Hex }> => {
  const w = aWorld([ADA, BO, CY]);
  w.retire(CY);
  expect((await deviceOn(w, ADA).rotate()).state).toBe('rotated');
  const pay1 = (await deviceOn(w, ADA).key()).payKey!;
  return { w, pay1 };
};

describe("THE COMPANY'S KEYS FROM THE CHAIN'S PAY KEYS", () => {
  // RED WHEN the keys are read only from the service's copy or this seat's copies, not from the chain's pay keys.
  it('a seat with no copy of its own opens every epoch from the chain while the service serves no copy', async () => {
    const { w, pay1 } = await changedOnce();
    w.seat(DEE);
    const served = { asked: 0 };
    const keys = await companyKeyHere({
      ...deviceOn(w, DEE, { released: null }).doors,
      payKeyOpened: async () => null,
      served: async () => {
        served.asked += 1;
        throw new Error('the service serves no copy');
      },
      chainPayKeys: async () => [PAY0, pay1]
    });
    expect([keys.epoch, keys.keyAt(0), keys.keyAt(1)]).toEqual([1, KEY0, companyKeyOfPayKey(pay1)]);
    expect(byEpoch(keys)).toEqual([
      [0, PAY0],
      [1, pay1]
    ]);
    expect(served.asked).toBe(0);
  });

  // RED WHEN a change the chain holds is still held to the directory's link to the pay key before it.
  it("a change that landed on the chain is believed by the chain's links, whatever link the directory carries", async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    const pay1 = newNonceSecret();
    await aRotation(w, ADA, { key: pay1, previous: PAY0, payKeyUnder: newNonceSecret() });
    const fromTheDirectory = await deviceOn(w, ADA).key();
    expect(fromTheDirectory.epoch).toBe(0);
    const fromTheChain = await companyKeyHere({ ...deviceOn(w, ADA).doors, chainPayKeys: async () => [PAY0, pay1] });
    expect([fromTheChain.epoch, fromTheChain.keyAt(1)]).toEqual([1, companyKeyOfPayKey(pay1)]);
  });

  // RED WHEN a pay key the chain holds that no anchored change names is set at some epoch.
  it('a chain pay key no anchored change names yet is passed over, and the keys below it still open', async () => {
    const { w, pay1 } = await changedOnce();
    const keys = await companyKeyHere({
      ...deviceOn(w, ADA).doors,
      chainPayKeys: async () => [PAY0, pay1, newNonceSecret()]
    });
    expect([keys.epoch, keys.newest, keys.keyAt(1)]).toEqual([1, 1, companyKeyOfPayKey(pay1)]);
    expect(() => keys.keyAt(2)).toThrow(CompanyKeyNotHeld);
    // RED WHEN: the refusal goes back to naming an epoch a person cannot read, or stops naming it for the code.
    const refused = new CompanyKeyNotHeld(2);
    expect([refused.epoch, refused.message]).toEqual([
      2,
      "this device does not hold one of the company's keys, so it cannot open what was sealed under it."
    ]);
    expect(() => keys.keyAt(2)).toThrow(refused.message);
  });
});
