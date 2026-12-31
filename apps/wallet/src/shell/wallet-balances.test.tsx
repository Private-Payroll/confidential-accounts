// @vitest-environment jsdom
/** Every account's last known money, as the lists of accounts show it. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity';
import { beforeEach, describe, expect, it } from 'vitest';

import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { BalanceEnginesContext, SavedFigureContext } from '../chain/balance-context.js';
import type { BalanceEngine, Side } from '../chain/balance-state.js';
import { act, cleanup, render, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser } from '../testing/wallets-here.js';
import type { OpenedWallet } from './money-walk.js';
import { rowFor, useWalletBalances, WalletBalanceCell } from './wallet-balances.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

beforeEach(async () => {
  cleanup();
  await aFreshBrowser();
});

const holds = (night: bigint, asOf = 1_000): Side => ({ night, others: {}, asOf });
const cell = (row: Parameters<typeof WalletBalanceCell>[0]['row']): string => {
  cleanup();
  render(<WalletBalanceCell row={row} />);
  return document.body.textContent;
};

describe('the words of a row', () => {
  it('name each kind of money it holds, and every token, with the time of the older figure', () => {
    const shielded = { ...holds(2_500_000n), others: { ab: 5n } };
    expect(cell({ kind: 'known', isWhole: true, shielded, unshielded: holds(1_000_000n) })).toMatch(
      /^3\.5 tNIGHT, public and private · 5 of token ab · .*1970/u
    );
    expect(cell({ kind: 'known', isWhole: true, shielded: holds(0n), unshielded: holds(1_000_000n) })).toContain(
      '1 tNIGHT, public ·'
    );
    expect(cell({ kind: 'known', isWhole: true, shielded: holds(1_000_000n), unshielded: holds(0n) })).toContain(
      '1 tNIGHT, private ·'
    );
    expect(cell({ kind: 'known', isWhole: true, shielded: holds(0n), unshielded: holds(0n) })).toContain('0 tNIGHT ·');
  });

  it('say which kind was not read, and never a zero for it', () => {
    /* RED WHEN: a person reads that an account is empty when half of it was never looked at. */
    expect(cell({ kind: 'known', isWhole: false, shielded: holds(0n), unshielded: null })).toContain(
      'its public money was not read'
    );
    expect(cell({ kind: 'known', isWhole: false, shielded: null, unshielded: holds(0n) })).toContain(
      'its private money was not read'
    );
    expect(cell({ kind: 'failed' })).toContain('not a zero');
    expect(cell({ kind: 'unknown' })).toBe('never checked');
  });
});

describe('the lists', () => {
  const secret = newSecret();
  const identity = identityFromSecret(secret);
  let check: () => void = () => undefined;
  function List({ name, of }: { readonly name: string; readonly of: OpenedWallet }) {
    const { rows, isLooking, lookAtAll } = useWalletBalances(of);
    check = lookAtAll;
    return (
      <ul aria-label={name} data-looking={isLooking}>
        {WALLET_ACCOUNTS.map((account) => (
          <li key={account}>
            <WalletBalanceCell row={rowFor(rows, account)} />
          </li>
        ))}
      </ul>
    );
  }
  const rowsOf = (name: string): readonly string[] =>
    [...screen.getByRole('list', { name }).children].map((row) => row.textContent);
  const live =
    (night: (account: number) => bigint): BalanceEngine =>
    (_, account, tell) => {
      tell({ name: 'synced', night: night(account), asOf: Date.now(), others: {} });
      return () => undefined;
    };
  const drawn = (of: OpenedWallet) =>
    render(
      <SavedFigureContext.Provider
        value={async (_, account) =>
          account === 3 ? { shielded: holds(2_000_000n), unshielded: holds(4_000_000n) } : null
        }
      >
        <BalanceEnginesContext.Provider
          value={{ shielded: live(() => 0n), unshielded: live((a) => BigInt(a) * 1_000_000n), dust: live(() => 0n) }}
        >
          <List name="one" of={of} />
          <List name="two" of={of} />
        </BalanceEnginesContext.Provider>
      </SavedFigureContext.Provider>
    );

  it('show what was saved of both kinds, and are each told what a check of all accounts finds', async () => {
    drawn({ identity, secret });
    await waitFor(() => expect(rowsOf('one')[3]).toMatch(/^6 tNIGHT, public and private ·.*1970/u));
    expect(rowsOf('one')[4]).toBe('never checked');
    act(() => check());
    /* RED WHEN: a list that did not begin the check goes on saying that nobody has looked. */
    await waitFor(() => expect(rowsOf('two')[10]).toMatch(/^10 tNIGHT, public ·/u));
    /* What was read now wins over what was saved before. */
    expect(rowsOf('one')[3]).toMatch(/^3 tNIGHT, public ·/u);
    expect(rowsOf('one')).toEqual(rowsOf('two'));
  });
});
