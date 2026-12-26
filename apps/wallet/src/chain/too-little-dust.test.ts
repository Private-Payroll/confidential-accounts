import { NIGHT } from 'vaults-core/core/assets.js';
import { describe, expect, it } from 'vitest';

import { type NightAndDust, tooLittleDustSaid } from './too-little-dust.js';

const coin = (registeredForDustGeneration: boolean, type: string = NIGHT) => ({
  utxo: { type },
  meta: { registeredForDustGeneration }
});
type Coin = ReturnType<typeof coin>;

const isAWallet = (x: object): x is NightAndDust => 'dust' in x;
const aWallet = (coins: readonly Coin[] | null, balance = 0n, pending: readonly Coin[] = []): NightAndDust => {
  const wallet = {
    dust: { waitForSyncedState: async () => ({ balance: () => balance }) },
    unshielded: {
      waitForSyncedState: async () => {
        if (coins === null) throw new Error('not read');
        return { availableCoins: coins, pendingCoins: pending };
      }
    }
  };
  if (!isAWallet(wallet)) throw new Error('the stand-in has a DUST part');
  return wallet;
};
const BUTTON = /press "Turn NIGHT into DUST"/u;
const WAIT = /wait a moment and press again/u;

describe('what a wallet with too little DUST to spend tells the person', () => {
  it('to wait, naming no button, when all its NIGHT makes DUST already', async () => {
    for (const wallet of [aWallet([coin(true)]), aWallet([], 0n, [coin(true)])]) {
      const said = await tooLittleDustSaid(wallet);
      /* RED WHEN: a person whose NIGHT is registered is sent to a button that does nothing for them. */
      expect(said).toMatch(WAIT);
      expect(said).not.toMatch(BUTTON);
    }
  });

  it('to wait when the balance shown now covers the fee, whatever its NIGHT does', async () => {
    const enough = await tooLittleDustSaid(aWallet([coin(false)], 10n), 10n);
    /* RED WHEN: a person who can see enough DUST is told they hold too little. */
    expect(enough).toMatch(/it holds enough, and can spend it in a moment/u);
    expect(enough).not.toMatch(BUTTON);
    expect(await tooLittleDustSaid(aWallet([coin(false)], 9n), 10n)).toMatch(BUTTON);
  });

  it('to press the button when it holds NIGHT that makes no DUST, and to wait as well when some does', async () => {
    const idle = await tooLittleDustSaid(aWallet([coin(false)]));
    /* RED WHEN: a person with NIGHT to register is not told what makes DUST. */
    expect(idle).toMatch(BUTTON);
    expect(idle).not.toMatch(WAIT);
    const some = await tooLittleDustSaid(aWallet([coin(false), coin(true)]));
    expect(some).toMatch(WAIT);
    expect(some).toMatch(BUTTON);
  });

  it('that it has no NIGHT when it has none, and nothing of its NIGHT when that could not be read', async () => {
    const none = await tooLittleDustSaid(aWallet([coin(false, 'ab'.repeat(32))]));
    /* RED WHEN: a person with no NIGHT, or with NIGHT not read, is told to press or to wait for what may never come. */
    expect(none).toMatch(/no NIGHT to make more/u);
    const unread = await tooLittleDustSaid(aWallet(null));
    expect(unread).toMatch(/too little DUST/u);
    for (const said of [none, unread]) {
      expect(said).not.toMatch(BUTTON);
      expect(said).not.toMatch(WAIT);
    }
  });
});
