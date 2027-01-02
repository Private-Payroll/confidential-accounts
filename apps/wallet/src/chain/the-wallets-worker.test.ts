// @vitest-environment jsdom
/** The one worker of the wallet open on a page: who gets it, what it hears of the payments still open, and its end. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { walletIdOf } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';
import { sendRecordsFor } from './pending.js';
import { openTheWalletsWorker, theLastHasStopped, theWalletsWorker } from './the-wallets-worker.js';
import type { WalletPart } from './wallet-parts.js';
import type { WalletWorkerLike } from './wallet-worker-client.js';

const secret = newSecret();
const walletId = walletIdOf(secret);
const identity = identityFromSecret(secret);
let posted: {
  readonly kind?: string;
  readonly from?: ReadonlyMap<number, bigint>;
  readonly savedStateKey?: Uint8Array;
}[];
let spawned: number;
/** Whether the stand-in worker answers a stop by saying that it has stopped. */
let stops: boolean;
/** Sends the 'stopped' answer by hand, for a worker that was told to stop and did not answer. */
let stopsNow: () => void;
let letGo: () => void;

/** A worker that listens at once and answers nothing but its stop. */
const spawn = (): WalletWorkerLike => {
  spawned += 1;
  let say = (_: unknown): void => undefined;
  return {
    postMessage: (word) => {
      posted.push(word);
      stopsNow = () => say({ kind: 'stopped' });
      if (stops && 'kind' in word && word.kind === 'stop') queueMicrotask(stopsNow);
    },
    addEventListener: (type: string, listener: (event: { data: unknown; message?: string }) => void) => {
      if (type !== 'message') return;
      say = (data) => listener({ data });
      queueMicrotask(() => say({ kind: 'ready' }));
    },
    terminate: () => undefined
  };
};
const from = () => posted.filter(({ kind }) => kind === 'open-sends').map((word) => [...(word.from ?? [])]);
const draft = (key: string, fromBlock: string) => ({
  identifiers: [key],
  kind: 'unshielded' as const,
  recipientBech32: `to ${key}`,
  stars: 1n,
  feeSpecks: 1n,
  ttlAt: Date.now() + 3_600_000,
  parts: [1],
  feeSpent: [],
  fromBlock
});

beforeEach(async () => {
  posted = [];
  spawned = 0;
  stops = true;
  await aFreshBrowser();
  await aWalletHere({ secret });
  await walletStore().openRoot(walletId);
  letGo = openTheWalletsWorker(identity, walletId, spawn);
});
afterEach(async () => {
  stops = true;
  letGo();
  await theLastHasStopped();
});

const asks = (part: WalletPart = 'dust') =>
  theWalletsWorker(identity)
    .ask('balances', { account: 3, part })
    .answer.catch(() => undefined);
const kinds = () => posted.map(({ kind }) => kind);

it('is one for every asker, hears from which block an open payment is to be looked for, and ends with the wallet', async () => {
  const records = sendRecordsFor(secret, 3);
  await records.write(draft('aa', '40'), new Map());
  void asks();
  void asks('shielded');
  await vi.waitFor(() => expect(posted.filter(({ kind }) => kind === 'ask')).toHaveLength(2));
  /* RED WHEN: a balance and a payment on one page each start a worker, and so a wallet, of their own. */
  expect(spawned).toBe(1);
  expect(kinds()).toEqual(['open', 'open-sends', 'account', 'ask', 'ask']);
  expect(from()).toEqual([[[3, 40n]]]);
  await records.write(draft('bb', '12'), new Map());
  /* RED WHEN: DUST spent by a payment from another tab is looked for only from the last block read. */
  await vi.waitFor(() => expect(from().at(-1)).toEqual([[3, 12n]]));
  await records.settle('bb', { name: 'unconfirmed', at: 1 });
  await records.settle('aa', { name: 'sent', at: 1 });
  /* RED WHEN: a payment that has an end is looked for at every pass over the DUST. */
  await vi.waitFor(() => expect(from().at(-1)).toEqual([]));
  letGo();
  await vi.waitFor(() => expect(posted.at(-1)).toEqual({ kind: 'stop' }));
  /* RED WHEN: a screen of a wallet that was locked starts it again, keys and all. */
  expect(() => theWalletsWorker(identity)).toThrow('this wallet was closed');
  expect(spawned).toBe(1);
});

it('answers only for the wallet that is open, and never closes that one for another', () => {
  /* RED WHEN: a screen that still holds the wallet before is given a worker, under the keys of one and the name of the other. */
  expect(() => theWalletsWorker(identityFromSecret(newSecret()))).toThrow('this wallet was closed');
  expect(theWalletsWorker(identity)).toBe(theWalletsWorker(identity));
});

it('starts for a wallet opened again only once the one before has stopped, and has then cleared the key it was given', async () => {
  stops = false;
  void asks();
  await vi.waitFor(() => expect(kinds()).toContain('ask'));
  const { savedStateKey } = posted.find(({ kind }) => kind === 'open') ?? {};
  letGo();
  letGo = openTheWalletsWorker(identity, walletId, spawn);
  void asks();
  await new Promise((resolve) => setTimeout(resolve, 50));
  /* RED WHEN: the last save of the worker before lands over what this one saved, a payment just made among it. */
  expect(spawned).toBe(1);
  expect(savedStateKey?.some((byte) => byte !== 0)).toBe(true);
  stopsNow();
  await vi.waitFor(() => expect(spawned).toBe(2));
  /* RED WHEN: the key of the saved wallets stays in the page after a lock. */
  expect(savedStateKey?.every((byte) => byte === 0)).toBe(true);
});
