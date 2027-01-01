/* The asks answered from an account the person picks, and whether the wallet on screen is one that carries no warning
 * for the page asking. */
import type { Profile } from 'midnight-identity/profile/model';
import type { Ask } from 'midnight-identity/profile/request';

/* Which wallet a company is OFFERED, which is a rule and a default
 * rather than a refusal: `../accounts/slot-choice.ts`. */
import { alsoUsedBy, chooseSlot } from '../accounts/slot-choice.js';
import { actionFor } from '../actions/registry.js';

/**
 * The actions that send nothing to the chain at all: no route of theirs carries a transaction, and no
 * call of their own goes from the person's wallet.
 */
export const SENDS_NOTHING: ReadonlySet<string> = new Set([
  'claim-by-address',
  'join-by-code',
  'reader-keys',
  'drop-role-change'
]);

/**
 * The actions whose payment is coins from the person's own account, not only a call's network fee. A test refuses an
 * action given the doors that move coins that is not named here.
 */
export const PAYS_COINS: ReadonlySet<string> = new Set(['private-deposit', 'public-deposit', 'wrap', 'unwrap']);

/** True for an action that pays from the account picked before the passkey: any action but one that sends nothing. */
export const actionPaysFromThePick = (name: string): boolean => !SENDS_NOTHING.has(name);

/** True for an ask whose action asks the person again right before it sends, so it needs no second press once the wallet
 * is open, unless the wallet's record could not be read. */
export const asksBeforeItSends = (ask: Ask): boolean =>
  ask.kind === 'act' && actionFor(ask.intent.name)?.asksBeforeItSends === true;

/**
 * True for an ask that pays from one of the person's accounts: an action that can send. The account it pays from is the
 * one picked in the window before the passkey and never the one open last.
 */
export const isPayingAsk = (ask: Ask): boolean =>
  ask.kind === 'act' &&
  actionPaysFromThePick(ask.intent.name) &&
  actionFor(ask.intent.name)?.paysNothingFor?.(ask.intent) !== true;

/** True for an ask that pays coins from the account picked; any other ask that pays pays only a call's network fee from it. */
export const paysCoins = (ask: Ask): boolean => ask.kind === 'act' && PAYS_COINS.has(ask.intent.name);

/** True for an ask to be shown what an account holds, with no address in the answer. */
export const showsBalancesAlone = (ask: Ask): boolean =>
  ask.kind === 'addresses-and-balances' && ask.withoutAddress === true;

/** True for an ask answered from the account picked in the window before the passkey, or in a wallet already open. */
export const picksItsAccount = (ask: Ask): boolean => isPayingAsk(ask) || showsBalancesAlone(ask);

/** True where that pick starts on the main account, and never on the one offered to the site. */
export const startsOnTheMain = (ask: Ask): boolean => paysCoins(ask) || showsBalancesAlone(ask);

/**
 * True when the wallet offered for `origin` is the one on screen and nothing about it warns: it has not been given to
 * another site, and not every wallet here has been.
 */
export const slotIsQuiet = (profile: Profile, origin: string, subwallet: number): boolean => {
  const offered = chooseSlot(profile, origin);
  return (
    offered.account === subwallet &&
    offered.because !== 'every-slot-used' &&
    alsoUsedBy(profile, subwallet, origin).length === 0
  );
};
