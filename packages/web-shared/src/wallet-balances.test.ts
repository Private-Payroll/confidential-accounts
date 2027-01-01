/** The page's side of asking a wallet what it holds: what it sends, and what it believes of the answer. */
import {
  addressesAndBalancesAnswerFor,
  type AddressesAndBalancesShown,
  type BalancesShown
} from 'midnight-identity/profile/addresses-and-balances';
import { type AddressesAndBalancesRequest, parseAsk } from 'midnight-identity/profile/request';
import { describe, expect, it } from 'vitest';

import { asItCrosses, aWalletThatAnswers, type Crossing, isCrossing } from './testing/a-wallet-that-answers.js';
import { askWalletForAddressesAndBalances, askWalletForBalances } from './wallet-balances.js';

const WALLET = 'https://wallet.example';
const US = 'https://payroll.example';
const PUBLIC = `mn_addr_test1${'p'.repeat(60)}`;
const PRIVATE = `mn_shield-addr_test1${'q'.repeat(60)}`;
const HELD: BalancesShown = {
  balances: [
    { token: '00'.repeat(32), amount: '5', visibility: 'private' },
    { token: '00'.repeat(32), amount: '9', visibility: 'public' }
  ],
  read: { private: 900, public: 950 }
};
const SHOWN: AddressesAndBalancesShown = { ...HELD, addresses: { private: PRIVATE } };
const asked = { atOrigin: US, name: 'Us', rdns: 'example.us', nonce: 'n9', now: () => 1_000 };
const alone = { ...asked, purpose: 'To list your tokens.' };

/** The ask as the wallet's own parser takes it. */
const taken = (ask: unknown): AddressesAndBalancesRequest => {
  const read = parseAsk(ask, US, 1_000);
  if (read.kind !== 'addresses-and-balances') throw new Error('that asks for no balances');
  return read;
};
const showing = (shown: BalancesShown) => (ask: unknown) => addressesAndBalancesAnswerFor(taken(ask), shown, 1_000);
const EVERY_ASK = ['expiresAt', 'kind', 'nonce', 'purpose', 'requester', 'schema'];

describe('a wallet asked where it receives privately and what it holds', () => {
  it('is sent an ask its own parser takes, with nothing in it that chooses the wallet, and what it showed comes back', async () => {
    const { view, asked: sent } = aWalletThatAnswers(WALLET, showing(SHOWN));
    const got = await askWalletForAddressesAndBalances(view, WALLET, asked);
    /* RED WHEN: the ask names anything beyond what every ask carries, or the page reads back other than what was shown. */
    expect(sent.map((ask) => Object.keys(ask).sort())).toEqual([EVERY_ASK]);
    expect(got).toEqual({ shown: SHOWN, at: 1_000 });
  });

  it.each([
    ['another nonce', (a: Crossing) => ({ ...a, nonce: 'n2' }), 'nonce-mismatch'],
    ['another page', (a: Crossing) => ({ ...a, origin: 'https://elsewhere.example' }), 'origin-mismatch'],
    [
      'a figure for a side not read',
      (a: Crossing) => ({ ...a, read: { private: null, public: 950 } }),
      'not-an-answer'
    ],
    [
      'the public address beside the private one',
      (a: Crossing) => ({ ...a, addresses: { ...(isCrossing(a['addresses']) ? a['addresses'] : {}), public: PUBLIC } }),
      'not-an-answer'
    ]
  ] as const)('is not believed with %s', async (_why, bend, code) => {
    const { view } = aWalletThatAnswers(WALLET, (ask) => bend(asItCrosses(showing(SHOWN)(ask))));
    /* RED WHEN: a page takes an answer that is not its own, not whole, or carries the public address. */
    await expect(askWalletForAddressesAndBalances(view, WALLET, asked)).rejects.toMatchObject({
      name: 'WalletDidNotShowAddressesAndBalances',
      code
    });
  });
});

describe('a wallet asked what it holds and nothing else', () => {
  it('is told that no address is wanted, and gives none', async () => {
    const { view, asked: sent } = aWalletThatAnswers(WALLET, showing(HELD));
    const got = await askWalletForBalances(view, WALLET, alone);
    expect(sent.map((ask) => Object.keys(ask).sort())).toEqual([[...EVERY_ASK, 'withoutAddress'].sort()]);
    expect(sent.map(taken)).toMatchObject([{ withoutAddress: true, purpose: 'To list your tokens.' }]);
    expect(got).toEqual({ shown: HELD, at: 1_000 });
  });

  it('is not believed where its answer carries an address all the same', async () => {
    const { view } = aWalletThatAnswers(WALLET, (ask) => ({
      ...asItCrosses(showing(HELD)(ask)),
      addresses: { private: PRIVATE }
    }));
    /* RED WHEN: a page that asked for no address is handed one, and keeps it. */
    await expect(askWalletForBalances(view, WALLET, alone)).rejects.toMatchObject({ code: 'not-an-answer' });
  });
});
