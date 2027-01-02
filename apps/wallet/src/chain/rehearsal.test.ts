// @vitest-environment jsdom
/** The pretend chain a payment is rehearsed on: the version its wallet reports, and the records it keeps. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity } from 'midnight-identity';
import { identityFromWords } from 'midnight-identity';
import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { type Rehearsal, startRehearsal, throwawaySendRecords } from './rehearsal.js';

/* On the live schedule ledger 9 starts after the first version, and the facade builds for the lowest version its parts
 * report, so a part held on the earlier ledger is caught here. */

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const ours: Identity = identityFromWords(TEST_MNEMONIC);
const LEDGER_NINE = DefaultForkSchedule.v9;

/** What each part, and the facade over them, reports. */
const reported = async (r: Rehearsal) => ({
  facade: (await firstValueFrom(r.facade.state())).activeProtocolVersion,
  shielded: (await firstValueFrom(r.facade.shielded.state)).protocolVersion,
  unshielded: (await firstValueFrom(r.facade.unshielded.state)).protocolVersion,
  dust: (await firstValueFrom(r.facade.dust.state)).protocolVersion
});

describe('a rehearsal on the live fork schedule stamps each part with the version the chain is on', () => {
  it("a wallet synced past ledger-v9 reports ledger-v9's version in all three parts and in the facade", async () => {
    const rehearsal = await startRehearsal(ours, 0, {
      ledgerNineFrom: LEDGER_NINE,
      chainVersion: LEDGER_NINE,
      withoutDust: true
    });
    try {
      /* RED WHEN: the private or the DUST part is still reported at the first version after it has synced past ledger-v9,
       * which makes the facade stamp everything it builds with the first version and refuse it. */
      expect(await reported(rehearsal)).toEqual({
        facade: LEDGER_NINE,
        shielded: LEDGER_NINE,
        unshielded: LEDGER_NINE,
        dust: LEDGER_NINE
      });
    } finally {
      await rehearsal.stop();
    }
  });

  it('a wallet held on the earlier ledger, with the chain not yet past ledger-v9, is reported below it', async () => {
    const rehearsal = await startRehearsal(ours, 0, { ledgerNineFrom: LEDGER_NINE, withoutDust: true });
    try {
      /* RED WHEN: a wallet the chain has not carried to ledger-v9 is reported as having reached it. */
      expect((await reported(rehearsal)).facade).toBeLessThan(LEDGER_NINE);
    } finally {
      await rehearsal.stop();
    }
  });

  it('a rehearsal that pays for DUST on the live schedule is refused while the chain is still on the earlier ledger', async () => {
    /* RED WHEN: the live schedule is not given to the facade, so a rehearsal of a wallet the chain has not carried to
     * ledger-v9 starts as though it had. */
    await expect(startRehearsal(ours, 0, { ledgerNineFrom: LEDGER_NINE })).rejects.toThrow(
      /stamped 0|protocol version 0/u
    );
  });
});

describe('the records of a pretend payment', () => {
  it('refuse the same payment as the real ones do, and let it be made again once it has ended', async () => {
    const PAYMENT = { recipientBech32: 'mn_addr_stagenet1recipient', stars: 25_000_000n };
    const records = throwawaySendRecords();
    const about = { kind: 'unshielded', parts: [1], feeSpecks: 1n, ttlAt: 1, feeSpent: ['7'], fromBlock: '1' } as const;
    await records.write({ identifiers: ['aa'], ...PAYMENT, ...about }, await records.atThePress(PAYMENT));
    /* RED WHEN: a rehearsal lets a person do what the wallet would refuse. */
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'on-its-way' });
    await records.settle('aa', { name: 'sent', at: 1 });
    expect([...(await records.atThePress(PAYMENT)).keys()]).toEqual(['aa']);
  });
});
