/** What each account of the wallet was last known to hold: one reading, for the list at home, the switcher and what came back. */
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { useText } from 'vaults-ui';

import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { nightFromStars } from '../chain/amount.js';
import { BalanceEnginesContext, SavedFigureContext } from '../chain/balance-context.js';
import type { Side } from '../chain/balance-state.js';
import type { OtherTokens } from '../chain/shielded-tokens.js';
import { otherTokenLines, shortColour, smallestUnits } from '../chain/shielded-tokens.js';
import type { Looked, OpenedWallet, WalletBalanceRow, WalletBalanceRows } from './money-walk.js';
import { lookedAt, lookFor, whenLooked } from './money-walk.js';

const asMoment = (ms: number): string =>
  new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

export const rowFor = (rows: WalletBalanceRows, account: number): WalletBalanceRow =>
  rows[account] ?? { kind: 'unknown' };

export const anyNeverChecked = (rows: WalletBalanceRows): boolean =>
  WALLET_ACCOUNTS.some((account) => rowFor(rows, account).kind === 'unknown');

/** How far the looking through this wallet's accounts has come. */
export const useLooked = (walletId: string): Looked => useSyncExternalStore(whenLooked, () => lookedAt(walletId));

const newer = (a: Side | null, b: Side | null): Side | null => {
  if (a === null || b === null) return a ?? b;
  return a.asOf >= b.asOf ? a : b;
};

/** What was read and what was saved, as one: the newer figure of each side, whichever it came from. */
function together(read: WalletBalanceRow, saved: WalletBalanceRow): WalletBalanceRow {
  if (read.kind === 'checking' || saved.kind !== 'known') return read;
  if (read.kind !== 'known') return saved;
  const shielded = newer(read.shielded, saved.shielded);
  const unshielded = newer(read.unshielded, saved.unshielded);
  return { kind: 'known', shielded, unshielded, isWhole: shielded !== null && unshielded !== null };
}

/** The saved figures, read again whenever `changed` moves, and what was found since; and the way to look at every account. */
export function useWalletBalances(
  open: OpenedWallet,
  changed = 0
): {
  readonly rows: WalletBalanceRows;
  readonly isLooking: boolean;
  readonly lookAtAll: () => void;
} {
  const { identity, secret } = open;
  const walletId = walletIdOf(secret);
  const engines = useContext(BalanceEnginesContext);
  const savedFigure = useContext(SavedFigureContext);
  const { rows: read, isLooking } = useLooked(walletId);
  const [saved, setSaved] = useState<WalletBalanceRows>({});

  useEffect(() => {
    let isGone = false;
    void (async (): Promise<void> => {
      const loaded: Record<number, WalletBalanceRow> = {};
      try {
        for (const account of WALLET_ACCOUNTS) {
          if (isGone) return;
          const figure = await savedFigure(identity, account);
          if (figure !== null && (figure.shielded ?? figure.unshielded) !== null)
            loaded[account] = {
              kind: 'known',
              ...figure,
              isWhole: figure.shielded !== null && figure.unshielded !== null
            };
        }
      } catch (cause) {
        console.warn('The saved balances could not all be read; the rest are shown as never checked.', cause);
      }
      if (!isGone) setSaved(loaded);
    })();
    return () => {
      isGone = true;
    };
  }, [savedFigure, identity, changed]);

  const rows = Object.fromEntries(
    WALLET_ACCOUNTS.map((account) => [account, together(rowFor(read, account), rowFor(saved, account))])
  );
  return { rows, isLooking, lookAtAll: () => lookFor(walletId, open, engines) };
}

/** Both sides' tokens, one figure for each. */
function tokensOf(sides: readonly Side[]): OtherTokens {
  const all: Record<string, bigint> = {};
  for (const { others } of sides)
    for (const [colour, amount] of Object.entries(others)) all[colour] = (all[colour] ?? 0n) + amount;
  return all;
}

/** An account's money, each kind named. */
export function MoneyWords({ row }: { readonly row: Extract<WalletBalanceRow, { kind: 'known' }> }): ReactNode {
  const say = useText();
  const { shielded, unshielded } = row;
  const sides = [shielded, unshielded].filter((side) => side !== null);
  const isPrivate = (shielded?.night ?? 0n) > 0n;
  const isPublic = (unshielded?.night ?? 0n) > 0n;
  const kinds = isPrivate && isPublic ? 'both' : isPrivate ? 'private' : isPublic ? 'public' : 'none';
  return (
    <>
      {say(`money.night.${kinds}`, {
        amount: nightFromStars(sides.reduce((sum, { night }) => sum + night, 0n))
      })}
      {otherTokenLines(tokensOf(sides)).map(([colour, amount]) => (
        <span key={colour} data-token={colour}>
          {' '}
          &middot;{' '}
          <span title={colour}>
            {say('money.token', { amount: smallestUnits(amount), token: shortColour(colour) })}
          </span>
        </span>
      ))}
    </>
  );
}

/** One row's words. A failure is said not to be a zero, and so is a side that was not read. */
export function WalletBalanceCell({ row }: { readonly row: WalletBalanceRow }): ReactNode {
  const say = useText();
  if (row.kind === 'checking') return <span className="text-xs text-muted-foreground">{say('money.checking')}</span>;
  if (row.kind !== 'known') return <span className="text-xs text-warn-text">{say(`money.${row.kind}`)}</span>;
  const { shielded, unshielded } = row;
  const asOf = Math.min(shielded?.asOf ?? Infinity, unshielded?.asOf ?? Infinity);
  return (
    // It may break anywhere: a line that could not would push the switcher wider than the screen.
    <span className="text-xs break-words text-muted-foreground">
      <MoneyWords row={row} /> &middot; {asMoment(asOf)}
      {(shielded === null || unshielded === null) && (
        <span className="text-warn-text">
          {' '}
          &middot; {say(shielded === null ? 'money.private-unread' : 'money.public-unread')}
        </span>
      )}
    </span>
  );
}
