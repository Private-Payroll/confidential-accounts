/** Which wallet a site is offered first. It is a default and never a refusal: the picker still offers every wallet. */
import type { Profile } from 'midnight-identity/profile/model';

import { MAIN_ACCOUNT, SUBWALLET_ACCOUNTS } from './subwallets.js';

/**
 * The order an unused wallet is looked for in. The main wallet is last, since an employer paid into it sees everything else
 * that arrives there. Separate wallets keep two employers apart from each other; they do not make a person anonymous.
 */
export const OFFER_ORDER: readonly number[] = Object.freeze([...SUBWALLET_ACCOUNTS, MAIN_ACCOUNT]);

/** Why the screen is proposing the wallet it is proposing. */
export type Because =
  /** This site has been given this wallet before, and keeps it: money would otherwise arrive in two places. */
  | 'already-theirs'
  /** No site has been given this one. */
  | 'unused'
  /** Every wallet has gone to somebody, so whatever is offered is shared. */
  | 'every-slot-used';

export interface SlotChoice {
  readonly account: number;
  readonly because: Because;
}

/** Every site that has seen a wallet's address, in the order they first did. A key given is not one: it names no wallet. */
export const originsOfSlot = (profile: Profile, account: number): readonly string[] =>
  Object.freeze([
    ...new Set(profile.grants.filter((grant) => grant.subwallet === account).map((grant) => grant.recipient.origin))
  ]);

/** Who else already has a wallet's address, for the warning that two employers could learn of each other. */
export const alsoUsedBy = (profile: Profile, account: number, origin: string): readonly string[] =>
  Object.freeze(originsOfSlot(profile, account).filter((o) => o !== origin));

/**
 * The wallet a screen opens on, from the details and the observed origin alone, so a wallet brought back opens on the one its
 * own history says.
 *
 * @param order replaceable so a test can use a short list.
 */
export function chooseSlot(profile: Profile, origin: string, order: readonly number[] = OFFER_ORDER): SlotChoice {
  const itsOwn = profile.grants.filter((g) => g.recipient.origin === origin && order.includes(g.subwallet));
  // An account the site was sent something from is chosen before one whose address it was only shown.
  const theirs = itsOwn.find((g) => g.disclosures.length > 0) ?? itsOwn[0];
  if (theirs !== undefined) return Object.freeze({ account: theirs.subwallet, because: 'already-theirs' });
  const fresh = order.find((account) => originsOfSlot(profile, account).length === 0);
  if (fresh !== undefined) return Object.freeze({ account: fresh, because: 'unused' });
  // The first one, not the least shared: which address to share is the person's to choose.
  return Object.freeze({ account: order[0] ?? MAIN_ACCOUNT, because: 'every-slot-used' });
}
