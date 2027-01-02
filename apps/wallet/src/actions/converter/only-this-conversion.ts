/**
 * The check a conversion must pass before it is signed: what it takes from this wallet, and what its call makes, are
 * this conversion and nothing else.
 */
import { type ConverterRequest, wrappedColour } from 'native-token-converter';
import { NIGHT } from 'vaults-core/core/assets.js';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';

import { BalanceRefused } from '../../chain/balance-refused.js';
import {
  ownCoinsMade,
  type OwnMoney,
  privateOffers,
  proven,
  type ProvenTransaction,
  publicParts,
  type WhatLeaves
} from '../../chain/what-leaves-this-wallet.js';

const refused = (why: string): BalanceRefused =>
  new BalanceRefused(`${why}, so this wallet signed nothing. Nothing has been paid.`);

/** Refuses to make NIGHT private: only NIGHT held in public makes the DUST that pays to turn it back. */
export function refuseNight({ kind, token }: Pick<ConverterRequest, 'kind' | 'token'>): void {
  if (kind === 'wrap' && token === NIGHT)
    throw refused('NIGHT cannot be made private, because NIGHT held in private makes no DUST');
}

/** The id that a public token has once it is private. */
const privateIdOf = ({ token, converter }: ConverterRequest): string => toHex(wrappedColour(fromHex(token), converter));

/** Refuses anything but one call, to this conversion's circuit of its converter. */
function oneCall(tx: ProvenTransaction, { converter, kind }: ConverterRequest): void {
  const intents = [...(tx.intents?.values() ?? [])];
  const [action, ...more] = intents.flatMap(({ actions }) => actions);
  const isIt =
    action !== undefined && 'entryPoint' in action && action.address === converter && action.entryPoint === kind;
  if (!isIt || more.length > 0 || intents.length > 1 || intents.some(({ dustActions }) => dustActions !== undefined))
    throw refused('it does something other than this conversion');
}

/**
 * The one private coin the call makes, with the token and amount it adds. Null if the call makes another number of
 * coins or spends any.
 */
function onlyPrivateCoin(tx: ProvenTransaction) {
  const offers = privateOffers(tx);
  const outputs = offers.flatMap((offer) => offer.outputs);
  const isAlone =
    outputs.length === 1 && offers.every(({ inputs, transients }) => inputs.length + transients.length === 0);
  return isAlone ? { output: outputs[0], offers } : null;
}

/**
 * The private coin of a wrap must open with this wallet's own keys. The library compares only the coin's commitment,
 * which is the same even when the coin is encrypted for somebody else.
 */
function makesOurCoin(tx: ProvenTransaction, request: ConverterRequest, own: OwnMoney): boolean {
  const [coin] = onlyPrivateCoin(tx)?.offers.flatMap((offer) => ownCoinsMade(own, offer)) ?? [];
  return (
    coin !== undefined &&
    coin.type === privateIdOf(request) &&
    coin.value === BigInt(request.amount) &&
    coin.nonce === request.nonce
  );
}

/** The coin that an unwrap spends goes to the converter, as a coin the converter owns. */
function paysTheConverter(tx: ProvenTransaction, request: ConverterRequest): boolean {
  const made = onlyPrivateCoin(tx);
  const deltas = made?.offers.flatMap((offer) => [...offer.deltas]) ?? [];
  return (
    made?.output?.contractAddress === request.converter &&
    deltas.length === 1 &&
    deltas.every(([token, amount]) => token === privateIdOf(request) && amount === -BigInt(request.amount))
  );
}

/** A wrap's call makes no public coin. An unwrap's call makes one, paid to this wallet. */
function onlyPaysUs(tx: ProvenTransaction, { kind, token, amount }: ConverterRequest, { address }: OwnMoney): boolean {
  const parts = [...publicParts(tx).values()];
  const outputs = parts.flatMap((part) => part.outputs);
  return (
    parts.every(({ inputs }) => inputs.length === 0) &&
    outputs.length === (kind === 'wrap' ? 0 : 1) &&
    outputs.every(({ owner, type, value }) => owner === address && type === token && value === BigInt(amount))
  );
}

/**
 * Refuses a balanced transaction that is not `request` and nothing more, paid to the wallet that pays for it.
 *
 * @param handed Its bytes from before the balancing, which hold what the call makes and nothing of this wallet's.
 * @throws BalanceRefused before anything is signed
 */
export function onlyThisConversion(
  handed: Uint8Array,
  request: ConverterRequest,
  { leaves }: Pick<WhatLeaves, 'leaves'>,
  own: OwnMoney
): void {
  refuseNight(request);
  const tx = proven(handed);
  oneCall(tx, request);
  if (!onlyPaysUs(tx, request, own)) throw refused('it pays public money to somebody other than this wallet');
  if (request.kind === 'wrap' && !makesOurCoin(tx, request, own))
    throw refused('the private coin it makes is not one this wallet could open and spend');
  if (request.kind === 'redeem' && !paysTheConverter(tx, request))
    throw refused('it puts something other than this amount into the converter');
  const [paid, ...more] = leaves;
  const [kind, token] =
    request.kind === 'wrap' ? (['public', request.token] as const) : (['private', privateIdOf(request)] as const);
  if (paid?.kind !== kind || paid.token !== token || paid.amount !== BigInt(request.amount) || more.length > 0)
    throw refused('it would take something other than the amount you asked for');
}
