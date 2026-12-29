/** The account that an ask pays from, picked once before the passkey and kept in this page's memory for that one
 * ask. */

/** The account offered to the asking site, used for a network fee alone until the person picks another. */
export const OFFERED = 'offered-to-the-site';

/** An account picked by its number, or the account offered to the asking site. */
export type PickedAccount = number | typeof OFFERED;

/** What was picked: the wallet, and the account in it. */
export interface PayingPick {
  readonly walletId: string;
  readonly account: PickedAccount;
}

/** Which account the opened wallet pays from, or why it pays from none. */
export type PaysFrom =
  | { readonly of: 'picked'; readonly account: PickedAccount }
  | { readonly of: 'not-picked' }
  | { readonly of: 'another-wallet' };

/* `takenBy` is the delivered ask that read the pick first: the same object on every render of that delivery. */
let kept: { readonly ask: string; readonly pick: PayingPick; readonly takenBy: object | null } | null = null;

/** Keeps the pick made for this ask, replacing any earlier one. */
export function keepPayingPick(ask: unknown, pick: PayingPick): void {
  kept = { ask: JSON.stringify(ask), pick: { ...pick }, takenBy: null };
}

/** Forgets the pick, as a Decline does. */
export function forgetPayingPick(): void {
  kept = null;
}

/** The first delivery of the ask takes the pick, and a later one finds none. */
export function paysFrom(ask: object, opened: string): PaysFrom {
  if (kept === null || kept.ask !== JSON.stringify(ask)) return { of: 'not-picked' };
  if (kept.takenBy !== null && kept.takenBy !== ask) {
    kept = null;
    return { of: 'not-picked' };
  }
  kept = { ...kept, takenBy: ask };
  const { pick } = kept;
  return pick.walletId === opened ? { of: 'picked', account: pick.account } : { of: 'another-wallet' };
}
