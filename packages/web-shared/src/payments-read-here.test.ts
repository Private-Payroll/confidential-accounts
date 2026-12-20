import type { AccountPaymentFacts } from 'midnight-identity/profile/records-key';
import { MOST_ENTRIES_ASKED } from 'midnight-identity/profile/request';
import { describe, expect, it } from 'vitest';

import { paymentsReadFor } from './payments-read-here.js';

const FACTS: AccountPaymentFacts = {
  payKeyCommitments: ['aa'.repeat(32)],
  payKeyLinks: ['00'.repeat(32)],
  payKeyWraps: [],
  held: [],
  heldBefore: [],
  openRounds: ['bb'.repeat(32)],
  entries: 4
};
const entry = (i: number): string => i.toString(16).padStart(64, '0');
const ASKED = Array.from({ length: MOST_ENTRIES_ASKED + 2 }, (_, i) => entry(i));

/** A wallet holding `held` that answers its `n`th part with `changed` laid over the facts. */
const aWallet = (held: readonly string[], changed: (n: number) => Partial<AccountPaymentFacts> = () => ({})) => {
  const parts: number[] = [];
  return {
    parts,
    read: async (entries: readonly string[]): Promise<AccountPaymentFacts> => {
      parts.push(entries.length);
      return { ...FACTS, held: entries.filter((e) => held.includes(e)), ...changed(parts.length) };
    }
  };
};

describe('THE PAYMENTS READ THROUGH THE WALLET ARE ONE STATE OF THE CHAIN, HOWEVER MANY PARTS THE ASK TAKES', () => {
  it('reads every entry asked, in parts the wallet takes, and holds what every part holds', async () => {
    const wallet = aWallet([entry(1), entry(MOST_ENTRIES_ASKED + 1)]);
    const read = await paymentsReadFor(wallet, ASKED);
    /* RED WHEN: an ask past the wallet's limit is sent whole, or a part is skipped. */
    expect(wallet.parts).toEqual([MOST_ENTRIES_ASKED, 2]);
    /* RED WHEN: what a later part holds is dropped. */
    expect(read?.held).toEqual([entry(1), entry(MOST_ENTRIES_ASKED + 1)]);
    expect(read?.openRounds).toEqual(FACTS.openRounds);
  });

  it.each([
    ['open rounds', { openRounds: [] }],
    ['entries', { entries: 6 }],
    ['pay keys', { payKeyCommitments: [...FACTS.payKeyCommitments, 'cc'.repeat(32)] }],
    ['pay key wraps', { payKeyWraps: ['dd'.repeat(32)] }]
  ])('refuses parts whose %s differ, as they were read from different states', async (_, changed) => {
    const wallet = aWallet([], (n) => (n === 2 ? changed : {}));
    /* RED WHEN: a later part is taken although the chain moved between the parts. */
    await expect(paymentsReadFor(wallet, ASKED)).rejects.toThrow('the chain changed between the parts of one read');
  });

  it('refuses a part that did not read the account this one replaces, and asks nothing when nothing is asked', async () => {
    const notBefore = { ...FACTS };
    Reflect.deleteProperty(notBefore, 'heldBefore');
    /* RED WHEN: a read that never looked at the replaced account is taken as holding nothing there. */
    await expect(paymentsReadFor({ read: async () => notBefore }, ASKED)).rejects.toThrow(
      'it did not read the account this one replaces'
    );
    const none = aWallet([]);
    /* RED WHEN: an empty ask still reads the chain. */
    expect(await paymentsReadFor(none, [])).toBeNull();
    expect(none.parts).toEqual([]);
  });
});
