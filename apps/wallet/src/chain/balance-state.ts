/** What a screen may say of a balance, and the clock that ends a silent wait for one. */
import { nativeToken, shieldedToken } from '@midnightntwrk/ledger-v9';
import type { Identity } from 'midnight-identity';

import type { OtherTokens } from './shielded-tokens.js';

/** NIGHT as a record of balances keys it, private and public. */
export const NIGHT_RAW = shieldedToken().raw;
export const NIGHT_UNSHIELDED_RAW = nativeToken().raw;

/** What may be said about money. Only `synced` carries a number, with the moment it was true of: a zero shown because nothing
 * answered would tell somebody their money is gone. */
export type BalanceState =
  /** Nothing has answered yet. `quietMs` is set once the silence is long enough to say aloud. `again` says that it is read
   * from the chain once more, because what was saved could not be used. */
  | { readonly name: 'connecting'; readonly quietMs?: number; readonly again?: boolean }
  /** Events are arriving; the balance is not yet a fact. */
  | { readonly name: 'syncing'; readonly applied: bigint; readonly highest: bigint; readonly again?: boolean }
  /** True at `asOf`, just read or as it was saved. `night` is in the line's own smallest unit: STARs, or SPECKs for DUST.
   * `others` is every other token it holds. */
  | {
      readonly name: 'synced';
      readonly night: bigint;
      readonly asOf: number;
      readonly others: OtherTokens;
    }
  /** The indexer could not be reached or the sync died. NOT a zero. */
  | { readonly name: 'failed'; readonly message: string };

/** What one kind of money of an account came to, and when that was true. */
export interface Side {
  readonly night: bigint;
  readonly others: OtherTokens;
  readonly asOf: number;
}

export type StopBalance = () => void;

/** Starts reading one wallet's balance, reports every change, and returns the way to stop. A screen that leaves or switches must
 * stop it, so that only the wallet on screen is ever syncing. */
export type BalanceEngine = (
  identity: Identity,
  account: number,
  onState: (state: BalanceState) => void
) => StopBalance;

/** When the silence gets said out loud, and when the wallet gives up. */
export const QUIET_AFTER_MS = 10_000;
export const GIVE_UP_AFTER_MS = 45_000;
