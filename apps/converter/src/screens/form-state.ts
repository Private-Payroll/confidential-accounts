/** What the form may do, and why not: read off the wallet, the token chosen, the amount and what is unfinished. */
import type { ConnectStop, Holdings, Way } from '../wallets/wallet.js';
import type { Typed } from './amount.js';
import type { TokenRow, TokenRows } from './tokens-view.js';

export interface Seen {
  /** Null until a wallet has said what it holds, and again once a payment may have changed it. */
  readonly holdings: Holdings | null;
  /** True where a wallet was read and a payment has since run. */
  readonly stale: boolean;
  readonly stop: ConnectStop | null;
}

export interface FormFacts {
  readonly way: Way;
  readonly seen: Seen;
  readonly rows: TokenRows | null;
  readonly row: TokenRow | undefined;
  readonly typed: Typed;
  /** `reading`: the record is not read yet. `unread`: it cannot be read at all. */
  readonly closed: 'reading' | 'unfinished' | 'unread' | null;
}

/** Why nothing can start, as a locale key, or null where nothing stands in the way. */
export function reasonOf(facts: FormFacts): string | null {
  const { way, seen, rows, row, typed, closed } = facts;
  if (closed === 'unread') return 'form.reason.no-record-here';
  if (closed === 'unfinished') return 'form.reason.unfinished';
  if (closed === 'reading') return null;
  if (seen.stop === 'other-network') return 'form.reason.network';
  if (seen.stop === 'network-not-reached') return 'form.reason.offline';
  if (rows === null) return null;
  if (!rows.read) return 'form.reason.not-read';
  if (rows.rows.length === 0) return way === 'in' ? 'form.reason.nothing-held' : 'form.reason.nothing-private';
  if (row === undefined) return 'form.reason.choose-token';
  if (typed.of === 'empty') return 'form.reason.amount';
  if (typed.of === 'amount' && typed.units > row.held) return 'form.reason.too-much';
  if (typed.of === 'bad') return 'form.reason.amount';
  return seen.holdings?.dust === 'none' ? 'form.reason.no-dust' : null;
}
