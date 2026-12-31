/** The network fee of a finished transaction paid from the person's own DUST: DUST is added and nothing else. */
import type { FinalizedTx, SignSegment, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { fromBase64 } from 'vaults-core/core/base64-bytes.js';
import { deadlineOf, FEE_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';

import { noPublicOffer, noShieldedOffer, readable, txOf } from './a-sponsored-call-held-to-its-fee-only.js';
import { saysNotEnough } from './balance-refused.js';
import { carriedBy } from './carried.js';
import { type ChoosesCoins, leftBy, type TheDoorOut } from './coins-in-hand.js';
import { OwnFeeNotPaid, type OwnFeeUnpaid, said } from './fee-refused.js';
import { fieldOf } from './fields-read-off-unknown-values.js';
import type { RunningWallet } from './running-wallet.js';
import { type NightAndDust, tooLittleDustSaid } from './too-little-dust.js';

/** The parts of the wallet's facade that pay a fee and send. */
export type OwnWalletFacade = Pick<
  WalletFacade,
  | 'dust'
  | 'state'
  | 'adoptTransaction'
  | 'estimateTransactionFee'
  | 'balanceFinalizedTransaction'
  | 'signRecipe'
  | 'finalizeRecipe'
  | 'submitTransaction'
  | 'submissionService'
  | 'revert'
> &
  NightAndDust;

/** The paying account's wallet, as a fee asks for it. */
export interface OwnFeeDoors {
  readonly facade: () => Promise<OwnWalletFacade>;
  readonly untilRead: RunningWallet['untilRead'];
  readonly signSegment: () => SignSegment;
  /** Chooses the fee's DUST, held under whoever runs the wallet. */
  readonly inHand: ChoosesCoins;
}

const refused = (why: OwnFeeUnpaid, what: string): OwnFeeNotPaid =>
  new OwnFeeNotPaid(why, `${what}, so it paid nothing and sent nothing`, what);

/** Refuses a fee whose wallet could not be opened. */
export const couldNotOpen = (e: unknown): never => {
  throw refused('not-paid', `this wallet could not open its DUST to pay the fee (${said(e)})`);
};

/** A failure of the SDK's balancing or estimate, told as too little DUST or in its own words. */
const notAdded = async (wallet: NightAndDust, e: unknown, doing: string, fee?: bigint): Promise<OwnFeeNotPaid> =>
  saysNotEnough(e)
    ? refused('too-little-dust', await tooLittleDustSaid(wallet, fee))
    : refused('not-paid', `this wallet could not ${doing} (${said(e)})`);

/**
 * What a transaction the wallet adds to pay a fee spends: its refusal when it does anything but spend DUST or spends
 * none; otherwise the DUST its spends pay, summed, or null when a spend's fee cannot be read.
 */
export function dustTheFeeSpends(balancing: unknown): { readonly refused: string } | { readonly fee: bigint | null } {
  const carried = carriedBy(balancing);
  if (carried === undefined || carried === null) return { refused: 'this wallet added nothing to pay the fee' };
  const fee = txOf(carried);
  if (fee === null || !readable(fee)) return { refused: 'this wallet could not read what it was about to add' };
  if (!noShieldedOffer(fee)) return { refused: 'this wallet was about to spend or make a coin as well as the fee' };
  let spends = 0;
  let total: bigint | null = 0n;
  for (const intent of fee.intents?.values() ?? []) {
    if ((intent.actions?.length ?? 0) > 0)
      return { refused: 'this wallet was about to make a call as well as pay the fee' };
    if (!noPublicOffer(intent)) return { refused: 'this wallet was about to move public money as well as pay the fee' };
    if ((intent.dustActions?.registrations?.length ?? 0) > 0)
      return { refused: 'this wallet was about to register DUST as well as pay the fee' };
    for (const spend of intent.dustActions?.spends ?? []) {
      spends += 1;
      const paid = fieldOf(spend, 'vFee');
      total = total === null || typeof paid !== 'bigint' ? null : total + paid;
    }
  }
  return spends > 0 ? { fee: total } : { refused: 'this wallet added nothing to pay the fee' };
}

/**
 * Why what the wallet adds to pay the fee is more than the fee, or null when it is not: the transaction is left as it
 * was, and what is added only spends DUST, no more than `shown` when given.
 */
export function addedMoreThanTheFeeRefusal(recipe: unknown, original: unknown, shown?: bigint): string | null {
  if (typeof recipe !== 'object' || recipe === null) return 'this wallet could not read what it was about to add';
  if (fieldOf(recipe, 'originalTransaction') !== original) return 'this wallet was about to change what it sends';
  const added = dustTheFeeSpends(fieldOf(recipe, 'balancingTransaction'));
  if ('refused' in added) return added.refused;
  if (shown === undefined) return null;
  if (added.fee === null) return 'this wallet could not read the fee it was about to pay';
  return added.fee > shown ? 'the network fee rose above the most you confirmed; try again to see it now' : null;
}

const isWithIntents = (tx: unknown): tx is Parameters<typeof deadlineOf>[0] => fieldOf(tx, 'intents') instanceof Map;

/** How long a fee added now holds good: never longer than the transaction it pays for, which must still be alive. */
function feeDeadline(finished: FinalizedTx, now: number): Date {
  const carried = carriedBy(finished);
  const lives = isWithIntents(carried) ? deadlineOf(carried) : null;
  if (lives === null) throw refused('not-paid', 'this wallet could not read until when the transaction can be sent');
  if (lives <= now) {
    throw refused('not-paid', 'the transaction can no longer be sent: its time to live has passed');
  }
  return new Date(Math.min(now + FEE_LIFETIME_MS, lives));
}

/** How one fee is paid: who is asked, and what sends the finished transaction. */
export interface OwnFeeWay<T> extends TheDoorOut {
  readonly now: () => number;
  readonly stillWanted: () => boolean;
  /** Shows the person the most the fee may cost, in SPECKs, and is true only on their yes. Absent, they chose it already. */
  readonly confirm?: (fee: bigint) => Promise<boolean>;
  readonly send: (facade: OwnWalletFacade, paid: FinalizedTx) => Promise<T>;
}

/** The most a fee may come to, as it is shown: two workings of one fee differ by a few parts in ten thousand. */
const mostItMayCost = (estimate: bigint): bigint => estimate + estimate / 100n;

/** The most the person confirmed the fee may cost, or undefined when they chose their own wallet already. */
async function confirmedFee<T>(
  facade: OwnWalletFacade,
  finished: FinalizedTx,
  way: OwnFeeWay<T>
): Promise<bigint | undefined> {
  if (way.confirm === undefined) return undefined;
  const ttl = feeDeadline(finished, way.now());
  const estimate = await facade.estimateTransactionFee(finished, { ttl }).catch(async (e: unknown) => {
    throw await notAdded(facade, e, 'work out the fee');
  });
  const fee = mostItMayCost(estimate);
  if (!(await way.confirm(fee))) {
    throw new OwnFeeNotPaid(
      'declined',
      'you chose not to pay the fee from your own DUST, so this wallet paid nothing and sent nothing',
      'you chose not to pay the fee from your own DUST'
    );
  }
  return fee;
}

/**
 * Pays the network fee of a finished transaction from this wallet's own DUST, and sends it.
 *
 * @param o The paying account's wallet.
 * @param finished The transaction, bound, as base64: its own bytes are never changed.
 * @param way Who is asked and what sends it.
 * @returns What `way.send` returned.
 * @throws OwnFeeNotPaid when nothing was paid and nothing was sent, with the DUST set aside given back; what
 *   `way.send` throws passes as it is, since the transaction may have been sent.
 */
export async function paidFromOwnDust<T>(o: OwnFeeDoors, finished: string, way: OwnFeeWay<T>): Promise<T> {
  const facade = await o.facade().catch(couldNotOpen);
  await o.untilRead(['dust'], way.stillWanted).catch((e: unknown) => {
    throw refused('not-paid', `this wallet could not read its DUST up to date (${said(e)})`);
  });
  let original: FinalizedTx;
  try {
    original = facade.adoptTransaction(fromBase64(finished), 'Finalized');
  } catch {
    throw refused('not-paid', 'this wallet could not read the transaction it finished');
  }
  const shown = await confirmedFee(facade, original, way);
  /* The person may take a while to answer: the deadline is read again from the time they confirmed. */
  const ttl = feeDeadline(original, way.now());
  /* Only the DUST added here is ever given back: the transaction's own coins may still be on their way with it. */
  const inHand = await o
    .inHand(
      () => facade.balanceFinalizedTransaction(original, { ttl, tokenKindsToBalance: ['dust'] }),
      ({ balancingTransaction }) => facade.revert(balancingTransaction)
    )
    .catch(async (e: unknown) => {
      throw await notAdded(facade, e, 'add the fee', shown);
    });
  const recipe = inHand.chosen;
  const givenBack = async (refusal: OwnFeeNotPaid): Promise<never> => {
    await inHand.giveBack().catch(() => {
      /* The refusal is what is told: a give-back that fails does not change that nothing was sent. */
    });
    throw refusal;
  };
  const more = addedMoreThanTheFeeRefusal(recipe, original, shown);
  if (more !== null) return givenBack(refused('not-paid', more));
  const unfinished = (e: unknown): OwnFeeNotPaid =>
    refused('not-paid', `this wallet could not sign or finish the fee (${said(e)})`);
  const signed = await facade.signRecipe(recipe, o.signSegment()).catch((e: unknown) => givenBack(unfinished(e)));
  /* A finishing that fails is given back by the wallet SDK itself, so it is not given back here again. */
  const paid = await facade.finalizeRecipe(signed).catch((e: unknown) => {
    inHand.over();
    throw unfinished(e);
  });
  const stopped = refused('not-paid', 'the window was stopped before the transaction was sent');
  if (!way.stillWanted()) return givenBack(stopped);
  await leftBy(inHand, way).catch((e: unknown) => {
    console.warn('A fee was made ready and not sent.', e);
    return givenBack(stopped);
  });
  try {
    return await way.send(facade, paid);
  } finally {
    inHand.over();
  }
}
