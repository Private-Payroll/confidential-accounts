/** A seal of the pay key that may still land is left for the next upkeep; one that went and is over is made again. */
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { sealingKeyPairOf } from 'vaults-core/midnight/on-chain-seal.js';
import type { PayKeyWrapsRead } from 'vaults-core/midnight/pay-key-wraps.js';
import { describe, expect, it } from 'vitest';

import { MayStillLand } from './hand-over.js';
import { payKeyWrappedHere } from './pay-key-wrapped-here.js';

const KEY: Hex = 'ab'.repeat(32);
const OWN: Hex = '11'.repeat(32);
const OTHER: Hex = '22'.repeat(32);
/* The account shows no copy, however often it is read: the seal sent has not landed. */
const READ: PayKeyWrapsRead = {
  newest: { epoch: 0, commitment: KEY },
  seats: [
    { leaf: OWN, sealingKey: null, wraps: [] },
    { leaf: OTHER, sealingKey: toHex(sealingKeyPairOf(new Uint8Array(32).fill(3)).publicKey), wraps: [] }
  ],
  openRuns: 0,
  runsPastTheirTime: []
};
const sentWhenItEndsIn = async (e: Error): Promise<number> => {
  let sent = 0;
  await payKeyWrappedHere({
    account: 'cc'.repeat(32),
    leaf: OWN,
    wraps: async () => READ,
    open: () => null,
    commitmentOf: (key) => key,
    held: async () => [KEY],
    sealed: async () => {
      sent += 1;
      throw e;
    },
    stops: () => false
  });
  return sent;
};

describe('a seal of the pay key the chain does not show yet', () => {
  it('is not sent a second time while the first may still land', async () => {
    /* RED WHEN: two network fees are paid for one copy, the first still on its way. */
    expect(await sentWhenItEndsIn(new MayStillLand('the network does not show it'))).toBe(1);
  });

  it('is sent once more when the chain took the first and refused it', async () => {
    /* RED WHEN: a seal that lost to another at the same moment is never made again, so its seat reads no pay records. */
    expect(await sentWhenItEndsIn(new Error('the chain took this call and refused what it does'))).toBe(2);
  });
});
