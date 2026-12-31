// @vitest-environment node
/** What the screens are told of a balance, from what the worker says of a part of the wallet. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startBalance, startDustBalance, startUnshieldedBalance } from './balance-engines.js';
import {
  type BalanceState,
  GIVE_UP_AFTER_MS,
  NIGHT_RAW,
  NIGHT_UNSHIELDED_RAW,
  QUIET_AFTER_MS
} from './balance-state.js';
import type { PartRead } from './wallet-asks.js';

const worker = vi.hoisted(() => ({
  asked: [] as unknown[],
  letGo: 0,
  news: (_: unknown): void => undefined,
  fail: (_: Error): void => undefined
}));
vi.mock('./the-wallets-worker.js', () => ({
  theWalletsWorker: () => ({
    ask: (name: string, what: unknown, { news }: { news: (read: unknown) => void }) => {
      worker.asked.push([name, what]);
      worker.news = news;
      const answer = new Promise((_, reject) => {
        worker.fail = reject;
      });
      return { answer, letGo: () => (worker.letGo += 1) };
    }
  })
}));

const TOKEN = '5a'.repeat(32);
const ours = identityFromSecret(newSecret());
const READING: PartRead = {
  balances: {},
  asOf: null,
  connected: true,
  complete: false,
  applied: 3n,
  highest: 9n,
  again: false
};
const told = (start = startBalance) => {
  const states: BalanceState[] = [];
  const stop = start(ours, 2, (state) => states.push(state));
  return { states, stop, last: () => states.at(-1) };
};

beforeEach(() => {
  worker.asked.length = 0;
  worker.letGo = 0;
});

describe('a balance', () => {
  it('is asked of the one wallet that runs, by account and part, and let go of with the screen', () => {
    const stops = [startBalance, startUnshieldedBalance, startDustBalance].map((start) => told(start).stop);
    expect(worker.asked).toEqual(['shielded', 'unshielded', 'dust'].map((part) => ['balances', { account: 2, part }]));
    for (const stop of stops) stop();
    /* RED WHEN: a screen that is left keeps the wallet running. */
    expect(worker.letGo).toBe(3);
  });

  it('is shown as it was saved at once, as of its own time, and stands until a fresher one replaces it', () => {
    const { states, last } = told();
    expect(last()).toEqual({ name: 'connecting' });
    const saved = { ...READING, connected: false, balances: { [NIGHT_RAW]: 5n }, asOf: 1_000 };
    worker.news(saved);
    /* RED WHEN: a person waits for the chain before they see what is known already, or it is shown as if it were new. */
    expect(last()).toEqual({ name: 'synced', night: 5n, asOf: 1_000, others: {} });
    const before = states.length;
    worker.news({ ...saved, connected: true, balances: {}, applied: 4n });
    /* RED WHEN: a figure half way through the reading takes the place of one that was whole. */
    expect(states).toHaveLength(before);
    worker.news({ ...saved, connected: true, complete: true, balances: { [NIGHT_RAW]: 7n, [TOKEN]: 2n }, asOf: 2_000 });
    expect(last()).toEqual({ name: 'synced', night: 7n, asOf: 2_000, others: { [TOKEN]: 2n } });
  });

  it('never read is no number, and says so when it is read from the chain again', () => {
    const { last } = told();
    worker.news({ ...READING, balances: { [NIGHT_RAW]: 1n }, again: true });
    /* RED WHEN: a figure not yet read to the end is shown as money. */
    expect(last()).toEqual({ name: 'syncing', applied: 3n, highest: 9n, again: true });
    worker.news({ ...READING, connected: false, again: true });
    expect(last()).toEqual({ name: 'connecting', again: true });
  });

  it('that failed says why, unless a number stands', async () => {
    const first = told();
    worker.fail(new Error('the indexer is gone'));
    await vi.waitFor(() => expect(first.last()).toEqual({ name: 'failed', message: 'the indexer is gone' }));
    const second = told(startUnshieldedBalance);
    worker.news({ ...READING, balances: { [NIGHT_UNSHIELDED_RAW]: 5n, [TOKEN]: 700n }, asOf: 7 });
    worker.fail(new Error('the indexer is gone'));
    await Promise.resolve();
    /* RED WHEN: a public token is left out, or a number that was true is taken away by a failure. */
    expect(second.last()).toEqual({ name: 'synced', night: 5n, asOf: 7, others: { [TOKEN]: 700n } });
  });
});

describe('the clock of a balance, since a connection that is refused is never reported', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says the silence aloud, then gives up and lets go of the wallet', () => {
    const { last } = told();
    vi.advanceTimersByTime(QUIET_AFTER_MS - 1);
    expect(last()).toEqual({ name: 'connecting' });
    vi.advanceTimersByTime(1);
    expect(last()).toEqual({ name: 'connecting', quietMs: QUIET_AFTER_MS });
    worker.news({ ...READING, connected: false });
    /* RED WHEN: a silence once said is quietly unsaid. */
    expect(last()).toEqual({ name: 'connecting', quietMs: QUIET_AFTER_MS });
    vi.advanceTimersByTime(GIVE_UP_AFTER_MS - QUIET_AFTER_MS);
    expect(last()).toMatchObject({
      name: 'failed',
      message: expect.stringMatching(/nothing answered in 45 seconds/u)
    });
    /* RED WHEN: a screen that gave up keeps the wallet running. */
    expect(worker.letGo).toBe(1);
  });

  it.each([
    ['a number', { ...READING, asOf: 1 }],
    ['progress', READING]
  ])('ends with %s', (_, read) => {
    const { last } = told();
    worker.news(read);
    const answer = last();
    vi.advanceTimersByTime(GIVE_UP_AFTER_MS * 2);
    /* RED WHEN: a wallet that is reading is given up on. */
    expect(last()).toEqual(answer);
    expect(worker.letGo).toBe(0);
  });

  it('ends with an error, and with the screen', async () => {
    const failing = told();
    worker.fail(new Error('real error'));
    await vi.advanceTimersByTimeAsync(0);
    const left = told();
    left.stop();
    vi.advanceTimersByTime(GIVE_UP_AFTER_MS * 2);
    expect(failing.last()).toEqual({ name: 'failed', message: 'real error' });
    expect(left.states).toEqual([{ name: 'connecting' }]);
  });

  it('waits for a time a person would wait', () => {
    /* RED WHEN: the wait is set so long that in practice the wallet never gives up. */
    expect(QUIET_AFTER_MS).toBeGreaterThan(0);
    expect(QUIET_AFTER_MS).toBeLessThan(GIVE_UP_AFTER_MS);
    expect(GIVE_UP_AFTER_MS).toBeLessThanOrEqual(120_000);
  });
});
