/** The most that can leave this wallet if it signs what it balanced: counted from what it puts in, never from a promise. */
import {
  addressFromKey,
  type Proofish,
  Transaction,
  type UtxoOutput,
  type UtxoSpend,
  ZswapLocalState,
  type ZswapOffer,
  type ZswapSecretKeys
} from '@midnightntwrk/ledger-v9';
import type { BalancingRecipe } from '@midnightntwrk/wallet-sdk-facade';
import { toHex } from 'vaults-core/core/crypto.js';

import { BalanceRefused } from './balance-refused.js';
import { carriedBy } from './carried.js';

/** The account that pays: its public address as the ledger writes it, and what opens its private coins. */
export interface OwnMoney {
  readonly address: string;
  readonly zswap: ZswapSecretKeys;
}

/** An amount of one token, public or private. */
export interface Money {
  readonly kind: 'public' | 'private';
  readonly token: string;
  readonly amount: bigint;
}

/** What signing can cost, and what the transaction promises in return. */
export interface WhatLeaves {
  /** Summed over the parts of the transaction, since one can land and another fail. */
  readonly leaves: readonly Money[];
  /** The DUST this wallet spends, in SPECKs. */
  readonly fee: bigint;
  /** What was already made out to this wallet. It is never taken off what leaves. */
  readonly promised: readonly Money[];
}

const provenIn = (raw: Uint8Array) => Transaction.deserialize('signature', 'proof', 'pre-binding', raw);
const addedIn = (raw: Uint8Array) => Transaction.deserialize('signature', 'pre-proof', 'pre-binding', raw);
export type ProvenTransaction = ReturnType<typeof provenIn>;
type Added = ReturnType<typeof addedIn>;

const refused = (why: string, cause?: unknown): BalanceRefused =>
  Object.assign(new BalanceRefused(`${why}, so this wallet signed nothing. Nothing has been paid.`), { cause });

const UNREADABLE = 'this wallet could not read what it was asked to pay for';

function read<T extends ProvenTransaction | Added>(from: (raw: Uint8Array) => T, raw: Uint8Array): T {
  let tx: T;
  try {
    tx = from(raw);
  } catch (cause) {
    throw refused(UNREADABLE, cause);
  }
  /* A claim of block rewards has none of the parts read here. */
  if (tx.rewards !== undefined) throw refused(UNREADABLE);
  return tx;
}

/** A proven transaction, from the bytes it was handed over in. @throws BalanceRefused when they cannot be read */
export const proven = (raw: Uint8Array): ProvenTransaction => read(provenIn, raw);

/** The private coins of an offer that this wallet can open and spend. The state is new each time, since a wallet's live one
 * also counts a coin that it expects and cannot open. */
export const ownCoinsMade = <P extends Proofish>({ zswap }: Pick<OwnMoney, 'zswap'>, offer: ZswapOffer<P>) =>
  new ZswapLocalState().applyWithChanges(zswap, offer).changes.flatMap(({ receivedCoins }) => receivedCoins);

/** The private offers of a transaction, one for each part that has any. */
export const privateOffers = <P extends Proofish>(tx: {
  readonly guaranteedOffer: ZswapOffer<P> | undefined;
  readonly fallibleOffer: Map<number, ZswapOffer<P>> | undefined;
}): readonly ZswapOffer<P>[] =>
  [tx.guaranteedOffer, ...(tx.fallibleOffer?.values() ?? [])].filter((offer) => offer !== undefined);

/** The public coins of one part of a transaction. */
interface PublicPart {
  readonly inputs: readonly UtxoSpend[];
  readonly outputs: readonly UtxoOutput[];
}
const NOTHING: PublicPart = { inputs: [], outputs: [] };

/** The public coins of a transaction, by their intent and their place in it. */
export const publicParts = (tx: ProvenTransaction | Added): ReadonlyMap<string, PublicPart> =>
  new Map(
    [...(tx.intents ?? [])].flatMap(([segment, intent]) => [
      [`${segment} guaranteed`, intent.guaranteedUnshieldedOffer ?? NOTHING] as const,
      [`${segment} fallible`, intent.fallibleUnshieldedOffer ?? NOTHING] as const
    ])
  );

/** A coin that is spent names its owner by key, while one that is made names it by address. */
const isOwn = ({ address }: OwnMoney, { owner }: UtxoSpend): boolean => addressFromKey(owner) === address;

/**
 * Refuses a transaction that already spends a public coin of this wallet, or registers its key for DUST. Warning: ask this
 * before balancing, since the wallet library signs every coin of ours that it finds, whoever put it there.
 */
export function refuseWhatIsAlreadyOurs(tx: ProvenTransaction, own: OwnMoney): void {
  for (const { inputs } of publicParts(tx).values())
    if (inputs.some((input) => isOwn(own, input)))
      throw refused('it already spends public money of this wallet that this wallet did not add');
  for (const { dustActions } of tx.intents?.values() ?? [])
    if (dustActions?.registrations.some(({ nightKey }) => addressFromKey(nightKey) === own.address) === true)
      throw refused('it already changes where the DUST of this wallet goes');
}

const CHANGED = 'something in it was changed while it was balanced';

/** What `after` holds beyond `before`, by count. */
function addedTo<T>(before: readonly T[], after: readonly T[], nameOf: (one: T) => string): readonly T[] {
  const rest = [...after];
  for (const one of before) {
    const at = rest.findIndex((other) => nameOf(other) === nameOf(one));
    if (at < 0) throw refused(CHANGED);
    rest.splice(at, 1);
  }
  return rest;
}

const spentAs = ({ intentHash, outputNo, owner, type, value }: UtxoSpend): string =>
  JSON.stringify([intentHash, outputNo, owner, type, String(value)]);
const madeAs = ({ owner, type, value }: UtxoOutput): string => JSON.stringify([owner, type, String(value)]);

/** Amounts of one kind summed by token. One that is not above zero is left out. */
function summed(kind: Money['kind'], amounts: Iterable<readonly [token: string, amount: bigint]>): readonly Money[] {
  const sums = new Map<string, bigint>();
  for (const [token, amount] of amounts) sums.set(token, (sums.get(token) ?? 0n) + amount);
  return [...sums].flatMap(([token, amount]) => (amount > 0n ? [{ kind, token, amount }] : []));
}

/** What one part costs in public: the coins the wallet added, less only the change it added to itself in that part. */
function publicCost(own: OwnMoney, before: PublicPart, after: PublicPart): readonly Money[] {
  const spent = addedTo(before.inputs, after.inputs, spentAs);
  if (!spent.every((input) => isOwn(own, input))) throw refused('a public coin of somebody else was added to it');
  /* This needs no copy from before: a coin of ours that was not counted was there already. */
  if (after.inputs.filter((input) => isOwn(own, input)).length !== spent.length)
    throw refused('it spends public money of this wallet that this wallet did not add');
  const change = addedTo(before.outputs, after.outputs, madeAs).filter(({ owner }) => owner === own.address);
  return summed('public', [
    ...spent.map(({ type, value }) => [type, value] as const),
    ...change.map(({ type, value }) => [type, -value] as const)
  ]);
}

/** What one private offer the wallet added costs. Its net amount alone would miss change made out to somebody else. */
function privateCost<P extends Proofish>(own: OwnMoney, offer: ZswapOffer<P>): readonly Money[] {
  if (offer.transients.length > 0) throw refused('this wallet could not read a private coin added to it');
  if (ownCoinsMade(own, offer).length !== offer.outputs.length)
    throw refused('a private coin that this wallet cannot open was added to it');
  return summed('private', offer.deltas);
}

/** The bytes of a transaction without its public coins: all of it that balancing leaves as it was. */
function withoutPublicCoins(raw: Uint8Array): string {
  const tx = proven(raw);
  const intents = new Map(tx.intents);
  for (const intent of intents.values()) {
    intent.guaranteedUnshieldedOffer = undefined;
    intent.fallibleUnshieldedOffer = undefined;
  }
  tx.intents = intents;
  return toHex(tx.serialize());
}

/** The DUST spent by what the wallet added, which holds coins and DUST and nothing else. */
function dustSpentIn(added: Added): bigint {
  let fee = 0n;
  for (const { actions, dustActions } of added.intents?.values() ?? []) {
    if (actions.length > 0) throw refused('a call was added to it');
    if ((dustActions?.registrations.length ?? 0) > 0) throw refused('a change of where DUST goes was added to it');
    for (const { vFee } of dustActions?.spends ?? []) fee += vFee;
  }
  return fee;
}

const bytesIn = (handle: unknown): Uint8Array => {
  const tx = carriedBy(handle);
  if (!(tx instanceof Transaction)) throw refused('this wallet could not read what it was about to add');
  return tx.serialize();
};

/** What was made out to this wallet before it added anything. */
const promisedIn = (tx: ProvenTransaction, own: OwnMoney): readonly Money[] => [
  ...summed(
    'public',
    [...publicParts(tx).values()]
      .flatMap(({ outputs }) => outputs)
      .filter(({ owner }) => owner === own.address)
      .map(({ type, value }) => [type, value] as const)
  ),
  ...summed(
    'private',
    privateOffers(tx)
      .flatMap((offer) => ownCoinsMade(own, offer))
      .map(({ type, value }) => [type, value] as const)
  )
];

/**
 * Reads a transaction this wallet has balanced and not yet signed.
 *
 * @param handed Its bytes from before the balancing, which writes public coins into the very object it is given.
 * @param recipe What the balancing made of it.
 * @param own The account that pays.
 * @returns The most that can leave, the fee, and what is promised.
 * @throws BalanceRefused for whatever cannot be read, or that balancing has no reason to add
 */
export function whatLeavesThisWallet(handed: Uint8Array, recipe: BalancingRecipe, own: OwnMoney): WhatLeaves {
  if (recipe.type !== 'UNBOUND_TRANSACTION') throw refused('this wallet does not know this kind of transaction');
  const before = proven(handed);
  const balanced = bytesIn(recipe.baseTransaction);
  if (withoutPublicCoins(handed) !== withoutPublicCoins(balanced)) throw refused(CHANGED);
  const added = recipe.balancingTransaction === undefined ? null : read(addedIn, bytesIn(recipe.balancingTransaction));

  const partsBefore = publicParts(before);
  const costs = [
    ...[...publicParts(proven(balanced))].flatMap(([place, after]) =>
      publicCost(own, partsBefore.get(place) ?? NOTHING, after)
    ),
    ...(added === null ? [] : [...publicParts(added).values()].flatMap((after) => publicCost(own, NOTHING, after))),
    ...(added === null ? [] : privateOffers(added).flatMap((offer) => privateCost(own, offer)))
  ];
  const over = (kind: Money['kind']) =>
    summed(
      kind,
      costs.filter((cost) => cost.kind === kind).map(({ token, amount }) => [token, amount] as const)
    );
  return {
    leaves: [...over('public'), ...over('private')],
    fee: added === null ? 0n : dustSpentIn(added),
    promised: promisedIn(before, own)
  };
}
