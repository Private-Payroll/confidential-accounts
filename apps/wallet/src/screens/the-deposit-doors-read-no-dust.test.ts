// @vitest-environment jsdom
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as FacadeModule from '../chain/facade.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';

/* The doors a deposit is paid through (`liveBalanceDoors`), with only the SDK's facade replaced: restored from this
 * wallet's own checkpoint, starting its private and public parts and never DUST. */

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

/** Every facade the doors asked for, with what it was asked to restore from, and every part that was started. */
const asked: { account: number; restoreShieldedFrom?: string }[] = [];
const started: string[] = [];

vi.mock('../chain/facade.js', async (original) => {
  const real = await original<typeof FacadeModule>();
  return {
    ...real,
    facadeFor: async (
      _identity: unknown,
      account: number,
      _proving: unknown,
      _overrides: unknown,
      from: { restoreShieldedFrom?: string } = {}
    ) => {
      asked.push({ account, restoreShieldedFrom: from.restoreShieldedFrom });
      const part = (name: string) => ({
        start: async () => {
          started.push(name);
        }
      });
      return {
        shielded: part('shielded'),
        unshielded: part('unshielded'),
        dust: part('dust'),
        transactionLifecycleService: part('lifecycle'),
        start: async () => {
          started.push('all three, DUST with them');
        },
        stop: async () => {
          started.push('stopped');
        }
      };
    }
  };
});

const { liveBalanceDoors } = await import('../chain/balance-doors.js');
const { saveWalletCheckpoint } = await import('../accounts/saved-balances.js');
const { coinPublicKeyOf } = await import('../chain/balance.js');
const { snapshotForTest } = await import('../testing/snapshot.js');

beforeEach(async () => {
  await aFreshBrowser();
  asked.length = 0;
  started.length = 0;
});

describe("THE DEPOSIT SCREEN'S DOORS", () => {
  it("RESTORE THE PRIVATE PART FROM THIS WALLET'S OWN CHECKPOINT, AND START NO DUST", async () => {
    const secret = newSecret();
    const identity = identityFromSecret(secret);
    const walletId = await aWalletHere({ secret });
    const coinPublicKey = coinPublicKeyOf(identity, 0);
    const snapshot = snapshotForTest({ coinPublicKey });
    expect(
      await saveWalletCheckpoint(
        { identity, walletId, account: 0, coinPublicKey },
        { serialized: snapshot, night: 5n, asOf: 1 }
      )
    ).toBe(true);
    const doors = liveBalanceDoors(identity, 0);
    await doors.facade();
    /* RED WHEN: the doors read the private chain from the beginning although this wallet has its own checkpoint. */
    expect(asked).toEqual([{ account: 0, restoreShieldedFrom: snapshot }]);
    /* RED WHEN: the doors start DUST beside the private read, which a deposit's coins never come from and which doubled the wait. */
    expect(started.sort()).toEqual(['lifecycle', 'shielded', 'unshielded']);
    await doors.stop();
    expect(started).toContain('stopped');
  });

  it('with no checkpoint, start the private part from the beginning, and still no DUST', async () => {
    const identity = identityFromSecret(newSecret());
    const doors = liveBalanceDoors(identity, 0);
    await doors.facade();
    /* RED WHEN: another wallet's checkpoint, or anything but none, is handed in. */
    expect(asked).toEqual([{ account: 0, restoreShieldedFrom: undefined }]);
    expect(started.sort()).toEqual(['lifecycle', 'shielded', 'unshielded']);
  });
});
