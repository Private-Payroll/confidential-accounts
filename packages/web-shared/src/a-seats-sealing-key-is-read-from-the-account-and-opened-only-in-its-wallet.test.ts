import { describe, expect, it } from 'vitest';

import { toHex } from '../../../src/core/crypto.js';
import { NonceSecretUnreadable } from '../../../src/midnight/company-nonce-secret.js';
import { cellsOf, SEALING_KEY_BYTES } from '../../../src/midnight/on-chain-seal.js';
import { aSeat } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { accountReadsAnswered } from './account-reads-answered.js';
import { nonceSecretOpenerOf } from './own-copy-opened.js';

/*
 * A seat's sealing key is read from the company's account by this device's own worker, and only the seat's wallet opens
 * what is sealed to it: a page holding no opener says so rather than open a vault's secret some other way.
 */
const ADA = aSeat(1);
const BO = aSeat(2);

describe("A SEAT'S SEALING KEY IS READ FROM THE ACCOUNT, AND ITS COPIES ARE OPENED ONLY BY ITS OWN OPENER", () => {
  it('the worker answers each seat with the key it published on the account, and null for a seat that published none', async () => {
    /* As the account keeps it: the key in 32-byte cells. */
    const published = new Map([[ADA.seat, ADA.sealingKey]]);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stand-in worker: only the account read is given
    const d = {
      runtimeState: { deserialize: () => ({ data: 'the account' }) },
      accountLedger: () => ({
        sealingKeys: {
          member: (k: Uint8Array) => published.has(toHex(k)),
          lookup: (k: Uint8Array) => cellsOf(published.get(toHex(k))!, SEALING_KEY_BYTES)
        }
      })
    } as never;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the sealing-keys read builds nothing, so no builder is given
    const answer = await accountReadsAnswered(d, null as never, {
      id: 3,
      network: 'undeployed',
      ask: 'sealing-keys',
      accountState: '',
      seats: [ADA.seat.toUpperCase(), BO.seat]
    });
    /* RED WHEN: a seat with no key is answered with some other key, or a key is answered for the wrong seat. */
    expect(answer).toEqual({ id: 3, ok: true, ask: 'sealing-keys', keys: [toHex(ADA.sealingKey), null] });
  });

  it("a device that holds no opener of its seat's copies is refused, naming that only the seat's wallet does", () => {
    /* RED WHEN: a device with no opener is handed one that opens nothing, so a vault's secret reads as missing. */
    expect(() => nonceSecretOpenerOf({ signerId: ADA.seat })).toThrow(NonceSecretUnreadable);
    expect(() => nonceSecretOpenerOf({ signerId: ADA.seat })).toThrow(/only the seat's wallet does/u);
    const opener = nonceSecretOpenerOf({ signerId: ADA.seat.toUpperCase(), ownCopy: ADA.open });
    expect(opener).toEqual({ seat: ADA.seat, open: ADA.open });
  });
});
