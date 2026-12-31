/** Puts this wallet's own coins into a deposit it built, private or public, and never pays its fee: DUST is added later. */
import type { SignSegment, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { bare } from 'vaults-core/midnight/account-deploy.js';
import { FEE_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';

import { asTransaction, carriesDustActions } from './a-public-deposit-read-for-itself.js';
import { BalanceRefused, NoOneCoinCovers } from './balance-refused.js';
import { carriedBy } from './carried.js';
import type { ChoosesCoins, CoinsInHand } from './coins-in-hand.js';
import type { TakenByTheDeposit, UnboundTransactionLike } from './deposit-read.js';
import { said } from './fee-refused.js';
import { fieldOf } from './fields-read-off-unknown-values.js';
import type { RunningWallet } from './running-wallet.js';

/**
 * The facade's own calls the wallet pays with, in the SDK's own types: `shielded` and `unshielded` hold this wallet's
 * private and public coins, and the rest pay a call's own fee and send it.
 */
export type FacadeForBalancing = Pick<
  WalletFacade,
  | 'shielded'
  | 'unshielded'
  | 'dust'
  | 'state'
  | 'adoptTransaction'
  | 'balanceUnboundTransaction'
  | 'balanceFinalizedTransaction'
  | 'signRecipe'
  | 'finalizeRecipe'
  | 'estimateTransactionFee'
  | 'submitTransaction'
  | 'submissionService'
  | 'revert'
>;

export interface BalanceDoors {
  readonly facade: () => Promise<FacadeForBalancing>;
  readonly untilRead: RunningWallet['untilRead'];
  readonly signSegment: () => SignSegment;
  /** Chooses the deposit's coins, held under whoever runs the wallet. */
  readonly inHand: ChoosesCoins;
  /** This wallet's own public address, as the ledger writes it. Asked only for a public deposit, whose change comes back here. */
  readonly ownPublicAddress?: () => string;
  readonly now?: () => number;
}

/** The only token kinds this wallet ever balances for a private deposit, and for a public one. */
export const PRIVATE_DEPOSIT_TOKEN_KINDS = ['shielded'] as const;
export const PUBLIC_DEPOSIT_TOKEN_KINDS = ['unshielded'] as const;

const refused = (why: string): BalanceRefused => new BalanceRefused(`${why}. Nothing has been paid.`);

/**
 * Why what a public deposit's balancing added is not what was approved, or null when it is: it spends exactly the
 * approved amount of the approved token, net of change, from one coin, and every public coin made comes back to `own`.
 */
export function whyThePublicBalancingIsNotWhatWasApproved(
  recipe: unknown,
  approved: TakenByTheDeposit,
  own: string
): string | null {
  const base = asTransaction(carriedBy(fieldOf(recipe, 'baseTransaction')));
  if (base === null) return 'this wallet could not read what it was about to add';
  const balancing = fieldOf(recipe, 'balancingTransaction');
  if (balancing !== undefined && balancing !== null) {
    return 'this wallet was about to add more to it than this deposit';
  }
  if (
    carriesDustActions(base) ||
    (base.guaranteedOffer ?? null) !== null ||
    (base.fallibleOffer !== undefined && base.fallibleOffer !== null && base.fallibleOffer.size > 0)
  ) {
    return 'this wallet was about to add more to it than this deposit';
  }
  const net = new Map<string, bigint>();
  let spent = 0;
  for (const intent of base.intents?.values() ?? []) {
    for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
      if (offer === undefined || offer === null) continue;
      for (const input of offer.inputs ?? []) {
        const value = fieldOf(input, 'value');
        if (typeof value !== 'bigint') return 'this wallet could not read what it was about to add';
        const type = bare(String(fieldOf(input, 'type')));
        spent += 1;
        net.set(type, (net.get(type) ?? 0n) + value);
      }
      for (const output of offer.outputs ?? []) {
        const value = fieldOf(output, 'value');
        if (typeof value !== 'bigint') return 'this wallet could not read what it was about to add';
        if (bare(String(fieldOf(output, 'owner'))) !== bare(own))
          return 'this wallet was about to pay public money to someone other than itself';
        const type = bare(String(fieldOf(output, 'type')));
        net.set(type, (net.get(type) ?? 0n) - value);
      }
    }
  }
  for (const [token, value] of net) {
    if (value === 0n) continue;
    if (token !== bare(approved.token) || value !== approved.amount) {
      return 'this wallet was about to spend a different public amount from the one you approved';
    }
  }
  if (net.get(bare(approved.token)) !== approved.amount) {
    return 'this wallet was about to spend a different public amount from the one you approved';
  }
  /* The deposit is laid out for one public coin, and the chain refuses one that spends two. */
  return spent > 1 ? 'more-than-one-coin' : null;
}

/** A deposit paid: the finished transaction, as base64, and its coins, still set aside. */
interface PaidHere {
  readonly finished: string;
  readonly coins: CoinsInHand<unknown>;
}

/**
 * Pays what `readTheDeposit` read from this wallet's own coins.
 *
 * @throws NoOneCoinCovers for a public deposit no single coin covers, BalanceRefused when it cannot pay as read; what was
 *   set aside is let go
 */
export async function payForTheDeposit(
  doors: BalanceDoors,
  tx: UnboundTransactionLike,
  takes: TakenByTheDeposit
): Promise<PaidHere> {
  const publicly = takes.kind === 'public';
  const own = publicly ? doors.ownPublicAddress?.() : undefined;
  if (publicly && own === undefined) throw refused('this wallet could not read its own public address');
  const facade = await doors.facade();
  /* Only the part that pays has to have read the chain. */
  await doors.untilRead([publicly ? 'unshielded' : 'shielded']).catch((e: unknown) => {
    throw refused(said(e));
  });
  const now = doors.now ?? Date.now;
  const inHand = await doors.inHand(
    () =>
      facade.balanceUnboundTransaction(facade.adoptTransaction(tx.serialize(), 'Unbound'), {
        ttl: new Date(now() + FEE_LIFETIME_MS),
        tokenKindsToBalance: publicly ? [...PUBLIC_DEPOSIT_TOKEN_KINDS] : [...PRIVATE_DEPOSIT_TOKEN_KINDS]
      }),
    (booked) => facade.revert(booked)
  );
  const recipe = inHand.chosen;
  /* From this line coins are booked, and every way out below lets them go. */
  try {
    if (own !== undefined) {
      const why = whyThePublicBalancingIsNotWhatWasApproved(recipe, takes, own);
      if (why === 'more-than-one-coin') throw new NoOneCoinCovers(takes.token, takes.amount);
      if (why !== null) throw refused(`${why}, so it signed nothing`);
    }
    const signed = await facade.signRecipe(recipe, doors.signSegment());
    return { finished: toBase64((await facade.finalizeRecipe(signed)).serialize()), coins: inHand };
  } catch (e) {
    try {
      await inHand.giveBack();
    } catch {
      /* the original failure is the one to report */
    }
    throw e;
  }
}
