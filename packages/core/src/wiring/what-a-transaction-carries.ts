/** What a transaction a device hands the fee payer carries, read the same way by every refusal. */
import type {
  ContractAction,
  Proofish,
  SignatureEnabled,
  UnshieldedOffer,
  ZswapInput,
  ZswapOffer,
  ZswapOutput
} from '@midnightntwrk/ledger-v9';

import {
  bare,
  movesNoPrivateCoin,
  movesNoPublicCoin,
  nameOf,
  paysNoFeeOfItsOwn,
  type SubmittedIntent,
  type SubmittedTransaction
} from '../midnight/account-deploy.js';

/** The one intent a transaction carries, or null when it carries none or several. */
export const theOneIntentOf = (tx: SubmittedTransaction): SubmittedIntent | null => {
  const intents = [...(tx.intents?.values() ?? [])];
  return intents.length === 1 ? (intents[0] ?? null) : null;
};

/** Each action as `address/circuit`, or null when one of them is not a call. */
export const callsIn = (actions: readonly ContractAction<Proofish>[]): string[] | null => {
  const calls: string[] = [];
  for (const action of actions) {
    if (!('entryPoint' in action)) return null;
    calls.push(`${bare(action.address)}/${nameOf(action.entryPoint)}`);
  }
  return calls;
};

/** Whether `calls` are exactly `wanted`, in any order. */
export const sameCalls = (calls: readonly string[], wanted: readonly string[]): boolean =>
  calls.length === wanted.length && [...calls].sort().join() === [...wanted].sort().join();

/** The private offers of every part of a transaction. */
export const privateOffersOf = (tx: SubmittedTransaction): ZswapOffer<Proofish>[] => [
  ...(tx.guaranteedOffer === undefined ? [] : [tx.guaranteedOffer]),
  ...(tx.fallibleOffer?.values() ?? [])
];

/** The public offers of an intent. */
export const publicOffersOf = (intent: SubmittedIntent): UnshieldedOffer<SignatureEnabled>[] =>
  [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer].filter((o) => o !== undefined);

/** The coins private offers spend and make, or 'transient' when one makes and spends a coin in one go. */
export const coinsOf = (
  offers: readonly ZswapOffer<Proofish>[]
): { readonly inputs: ZswapInput<Proofish>[]; readonly outputs: ZswapOutput<Proofish>[] } | 'transient' => {
  if (offers.some((o) => o.transients.length > 0)) return 'transient';
  return { inputs: offers.flatMap((o) => o.inputs), outputs: offers.flatMap((o) => o.outputs) };
};

/** The contract a coin belongs to, or null for a person's. */
export const ownerOf = (coin: { readonly contractAddress: string | undefined }): string | null =>
  coin.contractAddress === undefined ? null : bare(coin.contractAddress);

/** Every segment a transaction's money can sit in: 0, its fallible offers', and with `withIntents` its intents'. */
export const segmentsOf = (tx: SubmittedTransaction, withIntents: boolean): number[] => [
  ...new Set([0, ...(withIntents ? (tx.intents?.keys() ?? []) : []), ...(tx.fallibleOffer?.keys() ?? [])])
];

/** Whether every token but DUST adds up to nothing in each of `segments`. */
export const balancedIn = (tx: SubmittedTransaction, segments: readonly number[]): boolean =>
  segments.every((segment) =>
    [...tx.imbalances(segment)].every(([token, amount]) => token.tag === 'dust' || amount === 0n)
  );

/**
 * What a transaction does besides calling contracts: it moves a coin, spends or registers DUST, or takes an action that
 * is not a call.
 */
export type MoreThanCalls = 'public-money' | 'dust' | 'private-coins' | 'not-a-call';

/** The calls a transaction makes, over every intent, each as `address/circuit`, or the first thing it does beside them. */
export const callsAloneIn = (tx: SubmittedTransaction): readonly string[] | MoreThanCalls => {
  const intents = [...(tx.intents?.values() ?? [])];
  if (!intents.flatMap(publicOffersOf).every(movesNoPublicCoin)) return 'public-money';
  if (!intents.every(paysNoFeeOfItsOwn)) return 'dust';
  if (!privateOffersOf(tx).every(movesNoPrivateCoin)) return 'private-coins';
  return callsIn(intents.flatMap((intent) => intent.actions)) ?? 'not-a-call';
};
