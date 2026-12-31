/** The wait for a wallet to have read the chain: which parts, for how long each, and what is told when it is given up. */
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { ReplaySubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NOT_ON_THIS_WALLETS_LEDGER } from './carried.js';
import {
  CHAIN_STOPPED,
  CHAIN_WENT_QUIET,
  CHAIN_WOULD_NOT_ANSWER,
  ChainUnread,
  GIVES_UP_AFTER_MS,
  type ReadingWallet,
  untilRead
} from './chain-read-wait.js';
import { PARTS, type WalletPart } from './wallet-parts.js';

interface Report {
  readonly connected?: boolean;
  readonly complete?: boolean;
  readonly applied?: bigint;
  readonly highest?: bigint;
}

/** A wallet whose reading the test drives, one report of one part at a time. */
const aReading = () => {
  const states = { shielded: new ReplaySubject(1), unshielded: new ReplaySubject(1), dust: new ReplaySubject(1) };
  const whole = new ReplaySubject<{ activeProtocolVersion: bigint }>(1);
  whole.next({ activeProtocolVersion: DefaultForkSchedule.v9 });
  const isAWallet = (x: object): x is ReadingWallet => 'state' in x;
  const wallet = { ...Object.fromEntries(PARTS.map((part) => [part, { state: states[part] }])), state: () => whole };
  if (!isAWallet(wallet)) throw new Error('the stand-in is a wallet');
  return {
    wallet,
    states,
    onLedger: (version: bigint) => whole.next({ activeProtocolVersion: version }),
    says: (part: WalletPart, { connected = true, complete = false, applied = 0n, highest = 9_000n }: Report) =>
      states[part].next({
        progress: {
          isConnected: connected,
          isStrictlyComplete: () => complete,
          ...(part === 'unshielded'
            ? { appliedId: applied, highestTransactionId: highest }
            : { appliedIndex: applied, highestRelevantWalletIndex: highest })
        }
      })
  };
};
/** What a wait has come to by now, or null while it goes on. */
const cameTo = (waiting: Promise<void>) => {
  const come: { to: unknown } = { to: null };
  waiting.then(
    () => {
      come.to = 'read';
    },
    (cause: unknown) => {
      come.to = cause;
    }
  );
  return come;
};
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a wait for a part to have read the chain', () => {
  it('ends once that part is connected and read to its end, and listens to no other', async () => {
    const { wallet, states, says } = aReading();
    const come = cameTo(untilRead(wallet, ['shielded']));
    says('shielded', { connected: false, complete: true });
    says('shielded', { connected: true, complete: false });
    says('unshielded', { complete: true });
    await pass();
    /* RED WHEN: coins are chosen from a part that has not read the chain, or is only connected. */
    expect(come.to).toBeNull();
    /* RED WHEN: a public deposit waits for the private coins to be read, or the other way round. */
    expect(states.unshielded.observed).toBe(false);
    says('shielded', { complete: true });
    await pass();
    expect(come.to).toBe('read');
    /* RED WHEN: the wait keeps listening after it has what it waited for. */
    expect(states.shielded.observed).toBe(false);
  });

  it.each([
    ['shielded', 45_000],
    ['unshielded', 45_000],
    ['dust', 7 * 60_000]
  ] as const)('is given up for %s after its own silence, and says it was not reached', async (part, ms) => {
    expect(GIVES_UP_AFTER_MS[part]).toBe(ms);
    const { wallet, says } = aReading();
    const gaveUp = vi.fn(async () => undefined);
    const come = cameTo(untilRead(wallet, [part], gaveUp));
    says(part, { connected: false });
    await pass(ms - 1);
    /* RED WHEN: a first read of the DUST, which says nothing for minutes, is cut short. */
    expect(come.to).toBeNull();
    await pass(1);
    /* RED WHEN: a wait of one of the parts goes on for minutes on a chain that says nothing. */
    expect(come.to).toEqual(new ChainUnread(CHAIN_WOULD_NOT_ANSWER));
    expect(gaveUp).toHaveBeenCalledOnce();
  });

  it('is never cut short while it moves, and a report that repeats itself is silence', async () => {
    const { wallet, says } = aReading();
    const come = cameTo(untilRead(wallet, ['unshielded']));
    for (let applied = 1n; applied <= 20n; applied += 1n) {
      says('unshielded', { applied });
      await pass(44_000);
    }
    /* RED WHEN: a long read that keeps moving is cut off at the first clock. */
    expect(come.to).toBeNull();
    says('unshielded', { applied: 20n });
    await pass(1_000);
    /* RED WHEN: a connection that is dead and repeats its last word is waited for without an end. */
    expect(come.to).toEqual(new ChainUnread(CHAIN_WENT_QUIET));
  });

  it('that heard the network once is not told that it could not reach it', async () => {
    const { wallet, says } = aReading();
    const come = cameTo(untilRead(wallet, ['shielded']));
    says('shielded', { connected: false, applied: 51_333n, highest: 0n });
    says('shielded', { applied: 51_333n });
    says('shielded', { connected: false, applied: 51_333n });
    await pass(45_000);
    expect(come.to).toEqual(new ChainUnread(CHAIN_WENT_QUIET));
  });

  it.each(['fails', 'ends'])('says so in its own words when the reading %s', async (how) => {
    const { wallet, says, states } = aReading();
    const come = cameTo(untilRead(wallet, ['shielded']));
    says('shielded', {});
    if (how === 'fails') states.shielded.error(new Error('socket closed'));
    else states.shielded.complete();
    await pass();
    /* RED WHEN: a read that failed or ended is taken for a finished one, or is told in the library's words. */
    expect(come.to).toEqual(new ChainUnread(CHAIN_STOPPED));
  });

  it('reads again what was read before the wallet was on this ledger, and gives up on one that never is', async () => {
    const { wallet, says, onLedger } = aReading();
    onLedger(DefaultForkSchedule.v9 - 1n);
    says('shielded', { complete: true });
    const come = cameTo(untilRead(wallet, ['shielded']));
    await pass(1);
    says('shielded', { applied: 5n });
    onLedger(DefaultForkSchedule.v9);
    await pass(1);
    /* RED WHEN: a read finished at the fork is paid from, holding none of the coins received since. */
    expect(come.to).toBeNull();
    says('shielded', { applied: 9n, complete: true });
    await pass(1);
    expect(come.to).toBe('read');
    onLedger(DefaultForkSchedule.v9 - 1n);
    const gaveUp = vi.fn(async () => undefined);
    const never = cameTo(untilRead(wallet, ['shielded'], gaveUp));
    await pass(7 * 60_000 + 1);
    expect(never.to).toEqual(new ChainUnread(NOT_ON_THIS_WALLETS_LEDGER));
    /* RED WHEN: a saved wallet that was read to its end is let go of for this. */
    expect(gaveUp).not.toHaveBeenCalled();
  });
});
