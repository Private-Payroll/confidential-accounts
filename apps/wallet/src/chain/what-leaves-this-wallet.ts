/**
 * Works out the most this wallet can lose by signing a balanced transaction. It counts what the wallet puts in, and
 * never what the transaction promises to pay back.
 */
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
  /** Counted for each part of the transaction and added up, because one part can land while another fails. */
  readonly leaves: readonly Money[];
  /** The DUST this wallet spends, in SPECKs. */
  readonly fee: bigint;
  /** What the transaction already paid to this wallet before balancing. It is never subtracted from what leaves. */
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

/**
 * The private coins in an offer that this wallet can open and spend. Each call uses a new, empty state, because the
 * wallet's live state also counts coins it expects but cannot open.
 */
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

/** A spent coin names its owner by key, and a new coin names its owner by address. */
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

/** What `after` has that `before` does not, with repeats counted. Refuses if something in `before` is gone. */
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

/**
 * What one part costs in public: the coins the wallet put in, minus only the change paid back to it in that same part.
 */
function publicCost(own: OwnMoney, before: PublicPart, after: PublicPart): readonly Money[] {
  const spent = addedTo(before.inputs, after.inputs, spentAs);
  if (!spent.every((input) => isOwn(own, input))) throw refused('a public coin of somebody else was added to it');
  /*
   * This uses only the balanced transaction: one of our coins that was not counted as added must have been there
   * before.
   */
  if (after.inputs.filter((input) => isOwn(own, input)).length !== spent.length)
    throw refused('it spends public money of this wallet that this wallet did not add');
  const change = addedTo(before.outputs, after.outputs, madeAs).filter(({ owner }) => owner === own.address);
  return summed('public', [
    ...spent.map(({ type, value }) => [type, value] as const),
    ...change.map(({ type, value }) => [type, -value] as const)
  ]);
}

/**
 * What one private offer added by the wallet costs. Every output must be one this wallet can open: change paid to
 * somebody else would leave the net amount the same.
 */
function privateCost<P extends Proofish>(own: OwnMoney, offer: ZswapOffer<P>): readonly Money[] {
  if (offer.transients.length > 0) throw refused('this wallet could not read a private coin added to it');
  if (ownCoinsMade(own, offer).length !== offer.outputs.length)
    throw refused('a private coin that this wallet cannot open was added to it');
  return summed('private', offer.deltas);
}

/** The transaction's bytes without its public coins. Balancing may change nothing in them. */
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
