// @vitest-environment jsdom
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { savedStateKeyOf } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { snapshotForTest } from '../testing/snapshot.js';
import { aFreshBrowser, aWalletHere, loadedAgain } from '../testing/wallets-here.js';
import { type CheckpointOf, loadWalletCheckpoint, saveWalletCheckpoint } from './saved-balances.js';

const A_STATE = snapshotForTest({ coinPublicKey: 'coin-key-a' });
const B_STATE = snapshotForTest({ coinPublicKey: 'coin-key-b' });

let browser: TestBrowser;
beforeEach(async () => {
  browser = await aFreshBrowser();
});

const twoWallets = async (): Promise<{ a: CheckpointOf; b: CheckpointOf }> => {
  const one = async (coinPublicKey: string): Promise<CheckpointOf> => {
    const secret = newSecret();
    const walletId = await aWalletHere({ secret });
    return { identity: identityFromSecret(secret), walletId, account: 0, coinPublicKey };
  };
  return { a: await one('coin-key-a'), b: await one('coin-key-b') };
};

describe('the checkpoint of an account’s shielded wallet', () => {
  it('IS NEVER A SNAPSHOT HOLDING ANYTHING IN FLIGHT, NOR ONE THAT CANNOT BE READ', async () => {
    const { a } = await twoWallets();
    for (const [why, serialized] of [
      ['a coin set aside', snapshotForTest({ inFlight: 'spend' })],
      ['a coin expected', snapshotForTest({ inFlight: 'output' })],
      ['unreadable', 'not a snapshot']
    ] as const) {
      /* RED WHEN: whichever writer asks, the store keeps a snapshot whose set-aside coins every restore would keep set aside for good. */
      expect(await saveWalletCheckpoint(a, { serialized, night: 3n, asOf: 2_000 }), why).toBe(false);
      expect(await loadWalletCheckpoint(a), why).toBeNull();
    }
    expect(await saveWalletCheckpoint(a, { serialized: A_STATE, night: 3n, asOf: 2_000 })).toBe(true);
  });

  it('IS NOT READ WHERE ONE HOLDING COINS SET ASIDE WAS KEPT BY ANOTHER VERSION', async () => {
    const { a } = await twoWallets();
    const serialized = snapshotForTest({ coinPublicKey: a.coinPublicKey, inFlight: 'spend' });
    await walletStore().of(a.walletId).cache.saveState(savedStateKeyOf(a.identity), '0', {
      coinPublicKey: a.coinPublicKey,
      serialized,
      night: '3',
      asOf: 2_000
    });
    /* RED WHEN: a screen draws a balance that no restore would take. */
    expect(await loadWalletCheckpoint(a)).toBeNull();
  });

  it('IS KEPT FOR EACH WALLET, SO A SWITCH OR A RELOAD IS NOT A COLD SYNC', async () => {
    const { a, b } = await twoWallets();
    await saveWalletCheckpoint(b, { serialized: B_STATE, night: 7n, asOf: 1_000 });
    await saveWalletCheckpoint(a, { serialized: A_STATE, night: 3n, asOf: 2_000 });
    await loadedAgain(browser);
    expect(await loadWalletCheckpoint(a)).toEqual({ serialized: A_STATE, night: 3n, asOf: 2_000 });
    /* RED WHEN: another wallet's save for the same account number replaces this one's. */
    expect((await loadWalletCheckpoint(b))?.serialized).toBe(B_STATE);
    /* RED WHEN: a checkpoint is given to a wallet whose coin key it does not name, or for another account. */
    expect(await loadWalletCheckpoint({ ...a, coinPublicKey: 'coin-key-b' })).toBeNull();
    expect(await loadWalletCheckpoint({ ...a, account: 1 })).toBeNull();
  });
});
