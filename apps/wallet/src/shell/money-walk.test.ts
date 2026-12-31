/** Looking for money in every account of a wallet: both kinds, one account after another, whatever one of them does. */
import { identityFromSecret, newSecret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import type { BalanceEngine, BalanceState } from '../chain/balance-state.js';
import { goOnLooking, holdsMoney, lookedAt, lookFor, restFromLooking } from './money-walk.js';

const openedHere = () => {
  const secret = newSecret();
  return { secret, identity: identityFromSecret(secret) };
};
let open: ReturnType<typeof openedHere>;
let id: string;
beforeEach(() => {
  vi.useFakeTimers();
  open = openedHere();
  id = walletIdOf(open.secret);
});
afterEach(() => {
  restFromLooking(id);
  vi.useRealTimers();
});

const has = (night: bigint, others: Readonly<Record<string, bigint>> = {}): BalanceState => ({
  name: 'synced',
  night,
  asOf: Date.now(),
  others
});
/** A side of every account, answered at once by its number. */
const answering =
  (state: (account: number) => BalanceState): BalanceEngine =>
  (_, account, tell) => {
    tell(state(account));
    return () => undefined;
  };
const nothing = answering(() => has(0n));
const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const rowOf = (account: number) => lookedAt(id).rows[account];

it('finds public NIGHT in the sixth account where nothing private is anywhere, and says that all were read', async () => {
  const unshielded = answering((account) => has(account === 5 ? 7_000_000n : 0n));
  lookFor(id, open, { shielded: nothing, unshielded });
  await passes(0);
  /* RED WHEN: a person's public money is not looked for, and nothing says so. */
  expect(rowOf(5)).toMatchObject({ kind: 'known', isWhole: true, unshielded: { night: 7_000_000n } });
  expect(WALLET_ACCOUNTS.filter((a) => holdsMoney(rowOf(a) ?? { kind: 'unknown' }))).toEqual([5]);
  expect(lookedAt(id)).toMatchObject({ left: [], isLooking: false });
  expect(WALLET_ACCOUNTS.every((a) => rowOf(a)?.kind === 'known')).toBe(true);
});

it('says of an account that did not answer that it was not read, and goes on to the next', async () => {
  const silent: BalanceEngine = (who, account, tell) => (account === 4 ? () => undefined : nothing(who, account, tell));
  lookFor(id, open, { shielded: nothing, unshielded: silent });
  await passes(0);
  expect(lookedAt(id).left[0]).toBe(4);
  await passes(45_000);
  /* RED WHEN: an account that nobody read is shown as one that holds nothing. */
  expect(rowOf(4)).toMatchObject({ kind: 'known', isWhole: false, unshielded: null });
  expect(rowOf(10)).toMatchObject({ kind: 'known', isWhole: true });
  lookFor(id, open, { shielded: nothing, unshielded: nothing }, [4]);
  await passes(0);
  expect(rowOf(4)).toMatchObject({ isWhole: true });
});

it('that failed on both sides is said to have failed, and never to be empty', async () => {
  const fails = answering(() => ({ name: 'failed', message: 'gone' }));
  lookFor(id, open, { shielded: fails, unshielded: fails }, [0]);
  await passes(0);
  expect(rowOf(0)).toEqual({ kind: 'failed' });
});

it('waits for as long as an account is being read, and 45 seconds after it last went on', async () => {
  let applied = 0n;
  const slow: BalanceEngine = (_, account, tell) => {
    if (account > 0) return nothing(open.identity, account, tell);
    const reading = setInterval(() => {
      if (applied < 5n) applied += 1n;
      tell({ name: 'syncing', applied, highest: 9n });
    }, 40_000);
    return () => {
      clearInterval(reading);
    };
  };
  lookFor(id, open, { shielded: slow, unshielded: nothing });
  await passes(200_000);
  /* RED WHEN: an account with a long history is given up while it is being read. */
  expect(rowOf(0)).toEqual({ kind: 'checking' });
  /* It says the same again and again from here on, which is no progress. */
  await passes(45_000);
  expect(rowOf(0)).toMatchObject({ kind: 'known', isWhole: false, shielded: null });
  expect(lookedAt(id).isLooking).toBe(false);
});

it('takes a figure saved before for what it is, an older one, and not for the answer', async () => {
  const replays: BalanceEngine = (_, _account, tell) => {
    tell({ name: 'synced', night: 3n, asOf: 1_000, others: {} });
    return () => undefined;
  };
  lookFor(id, open, { shielded: replays, unshielded: nothing }, [2]);
  await passes(45_000);
  expect(rowOf(2)).toMatchObject({ kind: 'known', isWhole: false, shielded: { night: 3n, asOf: 1_000 } });
});

it('stops with the wallet, and goes on where it was once the wallet is open again', async () => {
  const stopped: number[] = [];
  const asked: number[] = [];
  const waits: BalanceEngine = (_, account, tell) => {
    asked.push(account);
    if (account < 3) tell(has(1n));
    return () => stopped.push(account);
  };
  lookFor(id, open, { shielded: waits, unshielded: nothing });
  await passes(0);
  restFromLooking(id);
  expect(stopped).toEqual([0, 1, 2, 3]);
  expect(lookedAt(id)).toMatchObject({ isLooking: false, left: [3, 4, 5, 6, 7, 8, 9, 10] });
  await passes(100_000);
  expect(asked).toEqual([0, 1, 2, 3]);
  goOnLooking(id, open, { shielded: nothing, unshielded: nothing });
  await passes(0);
  /* RED WHEN: a wallet that locked meanwhile never says what the other accounts hold. */
  expect(lookedAt(id).left).toEqual([]);
  expect(rowOf(2)).toMatchObject({ shielded: { night: 1n } });
  expect(rowOf(10)).toMatchObject({ kind: 'known' });
});

it('reads nothing of a wallet with the keys of another', async () => {
  const asked: number[] = [];
  const counts: BalanceEngine = (who, account, tell) => {
    asked.push(account);
    return nothing(who, account, tell);
  };
  /* RED WHEN: a wallet with money is said to be empty, since another one's accounts were read. */
  expect(() => lookFor(id, openedHere(), { shielded: counts, unshielded: counts })).toThrow(/another wallet/u);
  lookFor(id, open, { shielded: () => () => undefined, unshielded: nothing });
  restFromLooking(id);
  expect(() => goOnLooking(id, openedHere(), { shielded: counts, unshielded: counts })).toThrow(/another wallet/u);
  await passes(0);
  expect(asked).toEqual([]);
});
