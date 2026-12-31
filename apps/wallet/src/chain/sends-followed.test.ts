// @vitest-environment node
/** The payments still asked about, followed in the worker for the home screen, and the wallet that is held for them. */
import { openTheStore } from 'vaults-web-shared/the-wallets-store.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aWalletHere, type WalletHere } from './a-wallet-on-a-stand-in.test-support.js';
import { aWorkerHere, type WorkerHere } from './a-worker-in-this-process.test-support.js';
import { type RunningWallet, stopEveryWallet, type WalletEnd } from './running-wallet.js';
import type * as SeenOnTheChain from './seen-on-the-chain.js';
import type { ChainAnswer } from './seen-on-the-chain.js';
import type { PendingOutcome } from './send-record.js';
import { followsSends } from './sends-followed.js';
import type { Word } from './wallet-asks.js';
import { walletWorker } from './wallet-worker-client.js';

vi.mock('./seen-on-the-chain.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SeenOnTheChain>()),
  LOOK_EVERY_MS: 100
}));

const HOUR_MS = 60 * 60_000;
const aPayment = (key = 'aa', ttlAt = Date.now() + HOUR_MS) => ({
  identifiers: [key],
  kind: 'unshielded' as const,
  parts: [1],
  ttlAt,
  feeSpent: ['7'],
  fromBlock: '9',
  isEnded: false
});
type Heard = { readonly key: string; readonly outcome: PendingOutcome }[];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('in the wallet’s worker', () => {
  let here: WalletHere;
  let workers: WorkerHere[];
  beforeEach(async () => {
    here = aWalletHere();
    await openTheStore(() => here.browser.factory).ready();
    workers = [];
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    for (const worker of workers) worker.terminate();
    await stopEveryWallet();
    here.browser.close();
    vi.unstubAllGlobals();
  });
  const theWorker = () =>
    walletWorker({ ...here.open, openSends: () => new Map([[0, 9n]]) }, () => {
      const worker = aWorkerHere(here);
      workers.push(worker);
      return worker;
    });

  it('tells what the chain shows until the asker lets go, and then saves and stops the wallet', async () => {
    const heard: Heard = [];
    const worker = theWorker();
    const asked = worker.ask(
      'sends-followed',
      { account: 0, sends: [aPayment('aa'), aPayment('bb')] },
      {
        news: (one) => heard.push(one)
      }
    );
    await vi.waitFor(
      () => expect(here.indexer.asked.filter(({ of }) => of === 'transactions').length).toBeGreaterThan(2),
      10_000
    );
    expect(heard).toEqual([]);
    here.indexer.statusOf = (identifier) => (identifier === 'bb' ? 'SUCCESS' : null);
    /* RED WHEN: one payment that has no answer holds back that of another, or an outcome is told once and may be lost. */
    await vi.waitFor(() => expect(heard.length).toBeGreaterThan(1), 5_000);
    expect(new Set(heard.map(({ key, outcome }) => `${key} ${outcome.name}`))).toEqual(new Set(['bb sent']));
    asked.letGo();
    expect(await asked.answer).toBeNull();
    /* RED WHEN: the wallet of a home screen that was left runs on. */
    expect(await here.row()).toBeDefined();
    await worker.stop();
  }, 30_000);

  it('reads the DUST of the wallet it holds: a payment whose fee is gone from it is not known, and never “never”', async () => {
    const heard: Heard = [];
    const sent = aPayment('aa', Date.now() - HOUR_MS);
    const worker = theWorker();
    const asked = worker.ask('sends-followed', { account: 0, sends: [sent] }, { news: (one) => heard.push(one) });
    await vi.waitFor(() => expect(here.indexer.asked.some(({ of }) => of === 'transactions')).toBe(true), 10_000);
    const growing = setInterval(() => (here.indexer.newestBlock.height += 1), 200);
    /* RED WHEN: the passes over the DUST never reach the look, so everybody waits seven minutes for the button. */
    await vi.waitFor(() => expect(heard[0]).toMatchObject({ outcome: { name: 'unconfirmed', feeGone: true } }), 25_000);
    clearInterval(growing);
    asked.letGo();
    await worker.stop();
  }, 40_000);

  it('asks the chain once more for the person with no wallet opened', async () => {
    const worker = theWorker();
    const { identifiers, kind, ttlAt } = aPayment('aa', Date.now() - HOUR_MS);
    expect(await worker.ask('look-once-more', { identifiers, kind, ttlAt }).answer).toMatchObject({ name: 'let-go' });
    expect(here.indexer.asked.map(({ of }) => of)).toEqual(['block', 'transactions']);
    await worker.stop();
  });
});

describe('the wallet held for them', () => {
  const chain = {
    status: async (): Promise<ChainAnswer> => ({ found: true, status: 'SUCCESS' }),
    newestBlock: async () => null
  };
  const wallets = () => {
    const ends: ((why: WalletEnd) => void)[] = [];
    const release = vi.fn(async () => undefined);
    const open = vi.fn(async (_account: number) => {
      const over = new Promise<WalletEnd>((resolve) => ends.push(resolve));
      return standIn<RunningWallet>({ over, release, dustReadings: () => [] });
    });
    return { ends, release, open };
  };
  const following = (open: (account: number) => Promise<RunningWallet>, isEnded = false) => {
    const words: ((word: Word) => void)[] = [];
    const tell = vi.fn();
    const answer = followsSends(chain, 10)(
      { account: 0, sends: [{ ...aPayment(), isEnded }] },
      { tell, hear: (listener) => words.push(listener), wallet: open }
    );
    return { tell, answer, letGo: () => words[0]?.('let-go') };
  };
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));

  it('is opened again when it ends to be read again, each one let go of once', async () => {
    const { ends, release, open } = wallets();
    const { answer, letGo } = following(open);
    await vi.waitFor(() => expect(ends).toHaveLength(1));
    ends[0]?.('dust-read-again');
    /* RED WHEN: a DUST begun again is never read for the payment that waits on it. */
    await vi.waitFor(() => expect(ends).toHaveLength(2));
    letGo();
    await answer;
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('is not opened at all for payments that have an end: only the chain is asked', async () => {
    const { open } = wallets();
    const { tell, letGo, answer } = following(open, true);
    await vi.waitFor(() => expect(tell).toHaveBeenCalled());
    /* RED WHEN: a card nobody answers keeps a wallet running for as long as the home screen is open. */
    expect(open).not.toHaveBeenCalled();
    letGo();
    await answer;
  });

  it('is not opened again once it was locked', async () => {
    const { ends, open } = wallets();
    const { answer } = following(open);
    await vi.waitFor(() => expect(ends).toHaveLength(1));
    ends[0]?.('stopped');
    /* RED WHEN: a home screen's ask opens a wallet that was just locked. */
    expect(await answer).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('is done without where none can be opened: the chain is asked all the same', async () => {
    const { tell, answer, letGo } = following(() => Promise.reject(new Error('it does not open')));
    await vi.waitFor(() =>
      expect(tell).toHaveBeenCalledWith({ key: 'aa', outcome: expect.objectContaining({ name: 'sent' }) })
    );
    letGo();
    expect(await answer).toBeNull();
  });
});
