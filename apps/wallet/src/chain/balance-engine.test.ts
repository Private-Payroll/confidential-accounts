// @vitest-environment jsdom
import { shieldedToken } from '@midnightntwrk/ledger-v9';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity } from 'midnight-identity';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SavedBalances from '../accounts/saved-balances.js';
import type { BalanceState } from './balance.js';

/* The engine itself: the SDK's shielded wallet alone is stood in for, by one that reports a finished sync with a
 * chosen balance map. Nothing touches the network. */

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const TOKEN = '7e'.repeat(32);
const NIGHT_RAW = shieldedToken().raw;

/** The balance map the stand-in wallet reports when its sync completes. */
let reported: Record<string, bigint> = {};
/** Which door the engine took: the cold one or the restore one. */
const doors: string[] = [];
/** What the stand-in wallet holds in flight when it is serialised: a coin set aside, a coin expected, or nothing. */
let inFlight: 'spend' | 'output' | null = null;
/** Whose wallet it is. */
let coinPublicKey = '';
/** Every save the engine asked of the store, and what the store answered: kept, or refused. */
const saves: Promise<boolean>[] = [];
/** The configuration the app hands the SDK's shielded wallet. */
const configured: unknown[] = [];

const { snapshotForTest } = await import('../testing/snapshot.js');

vi.mock('@midnightntwrk/wallet-sdk/shielded', () => {
  const standIn = () => ({
    state: {
      subscribe: (observer: { next: (state: unknown) => void }) => {
        queueMicrotask(() =>
          observer.next({
            progress: { isConnected: true, isStrictlyComplete: () => true },
            balances: reported,
            serialize: () => snapshotForTest({ inFlight, coinPublicKey })
          })
        );
        return { unsubscribe: () => undefined };
      }
    },
    start: () => Promise.resolve(),
    stop: () => Promise.resolve()
  });
  return {
    ShieldedWallet: (config: unknown) => {
      configured.push(config);
      return {
        startWithKeys: async () => {
          doors.push('cold');
          return standIn();
        },
        restore: () => {
          doors.push('restore');
          return standIn();
        }
      };
    }
  };
});

/* The store the app runs, with each save the engine asks for kept, so a test waits for the store's answer rather than a clock. */
vi.mock('../accounts/saved-balances.js', async (original) => {
  const real = await original<typeof SavedBalances>();
  return {
    ...real,
    saveWalletCheckpoint: (...args: Parameters<typeof real.saveWalletCheckpoint>) => {
      const answered = real.saveWalletCheckpoint(...args);
      saves.push(answered);
      return answered;
    }
  };
});

const { READ_BATCH_SIZE, startBalance } = await import('./balance.js');
const { loadWalletCheckpoint, saveWalletCheckpoint } = await import('../accounts/saved-balances.js');
const { aWalletWithBalances } = await import('../testing/wallet-with-balances.js');
const { aFreshBrowser } = await import('../testing/wallets-here.js');

beforeEach(async () => {
  await aFreshBrowser();
  doors.length = 0;
  saves.length = 0;
  inFlight = null;
});

/** Runs the engine until it has said `count` synced states, then stops it. */
const syncedStates = async (
  whose: { readonly identity: Identity; readonly coinPublicKey: string },
  count: number
): Promise<Extract<BalanceState, { name: 'synced' }>[]> => {
  const seen: Extract<BalanceState, { name: 'synced' }>[] = [];
  coinPublicKey = whose.coinPublicKey;
  const stop = startBalance(whose.identity, 0, (state) => {
    if (state.name === 'synced') seen.push(state);
  });
  await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(count));
  stop();
  return seen;
};

describe('the engine reads the whole balance map and seals all of it', () => {
  it('tells the screen NIGHT and every other held token, and saves both', async () => {
    const { of } = await aWalletWithBalances();
    reported = { [NIGHT_RAW]: 1_234_567n, [TOKEN]: 5_000n };
    const [synced] = await syncedStates(of(0), 1);
    /* RED WHEN the engine reads NIGHT alone out of the map. */
    expect(synced?.night).toBe(1_234_567n);
    expect(synced?.others).toEqual({ [TOKEN]: 5_000n });
    expect(doors).toEqual(['cold']);
    /* RED WHEN the checkpoint the engine writes drops the other tokens. */
    await vi.waitFor(async () => {
      const saved = await loadWalletCheckpoint(of(0));
      expect(saved).toMatchObject({
        serialized: snapshotForTest(of(0)),
        night: 1_234_567n,
        others: { [TOKEN]: 5_000n }
      });
    });
  });

  it('opens from a checkpoint that recorded other tokens WITH them, before the live answer', async () => {
    const { of } = await aWalletWithBalances();
    await saveWalletCheckpoint(of(0), {
      serialized: snapshotForTest(of(0)),
      night: 9n,
      others: { [TOKEN]: 7n },
      asOf: 1_000
    });
    reported = { [TOKEN]: 5_000n };
    const [fromDisk] = await syncedStates(of(0), 2);
    expect(doors).toEqual(['restore']);
    /* RED WHEN a checkpoint that did record other tokens reopens as "not
     * recorded", or with its NIGHT moved. */
    expect(fromDisk).toEqual({ name: 'synced', night: 9n, asOf: 1_000, others: { [TOKEN]: 7n } });
  });

  it('opens from an old checkpoint as NIGHT only, then the live sync brings the whole map', async () => {
    const { of } = await aWalletWithBalances();
    await saveWalletCheckpoint(of(0), {
      serialized: snapshotForTest(of(0)),
      night: 9n,
      asOf: 1_000
    });
    reported = { [TOKEN]: 5_000n };
    const [fromDisk, live] = await syncedStates(of(0), 2);
    expect(doors).toEqual(['restore']);
    /* RED WHEN an old checkpoint is shown as holding no other token. */
    expect(fromDisk).toEqual({ name: 'synced', night: 9n, asOf: 1_000 });
    expect(fromDisk && 'others' in fromDisk).toBe(false);
    /* RED WHEN the live answer after it still reads only NIGHT. */
    expect(live?.night).toBe(0n);
    expect(live?.others).toEqual({ [TOKEN]: 5_000n });
  });
});

describe('A CHECKPOINT IS NEVER WRITTEN WITH ANYTHING IN FLIGHT', () => {
  it('a state holding coins set aside, or coins expected, is shown and never written down', async () => {
    for (const which of ['spend', 'output'] as const) {
      saves.length = 0;
      const { of } = await aWalletWithBalances();
      inFlight = which;
      reported = { [NIGHT_RAW]: 5n };
      const [synced] = await syncedStates(of(0), 1);
      expect(synced?.night, which).toBe(5n);
      /* The store's own answer to the engine's save, awaited rather than guessed at with a clock. */
      await vi.waitFor(() => expect(saves.length, which).toBeGreaterThan(0));
      /* RED WHEN: a snapshot with coins set aside is sealed, and every wallet restored from it keeps them set aside for good. */
      expect(await Promise.all(saves), which).toEqual(saves.map(() => false));
      expect(await loadWalletCheckpoint(of(0)), which).toBeNull();
    }
  });
});

describe('THE WALLET READS THE NETWORK A HUNDRED EVENTS AT A TIME', () => {
  it('hands the SDK a batch of a hundred and nothing else about the read', async () => {
    configured.length = 0;
    const { of } = await aWalletWithBalances();
    reported = {};
    await syncedStates(of(0), 1);
    /* RED WHEN: the batch goes back to the SDK's ten, and a cold private read takes about three fifths longer. */
    expect(configured[0]).toMatchObject({ batchUpdates: { size: READ_BATCH_SIZE } });
    expect(READ_BATCH_SIZE).toBe(100);
  });
});
