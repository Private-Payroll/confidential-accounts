/** The fee sponsorship's answer held to being the proven call with only a DUST fee added. */
import { sameBytes } from 'midnight-identity';

import { fieldOf, isMethod } from './fields-read-off-unknown-values.js';

interface OfferLike {
  readonly inputs?: readonly unknown[];
  readonly outputs?: readonly unknown[];
  readonly transients?: readonly unknown[];
}
interface IntentLike {
  readonly actions?: readonly unknown[];
  readonly guaranteedUnshieldedOffer?: OfferLike | null;
  readonly fallibleUnshieldedOffer?: OfferLike | null;
  readonly dustActions?: { readonly spends?: readonly unknown[]; readonly registrations?: readonly unknown[] } | null;
  /** The intent's deadline, which the chain holds it to. */
  readonly ttl?: unknown;
}
export interface TxLike {
  readonly intents?: Map<number, IntentLike> | null;
  readonly guaranteedOffer?: OfferLike | null;
  readonly fallibleOffer?: Map<number, OfferLike> | null;
  imbalances?(segment: number): Map<{ readonly tag: string; readonly raw?: unknown }, bigint>;
  identifiers?(): readonly unknown[];
}

/* An offer is empty only when every list it is read by is there and empty: a list missing (a renamed ledger field) is never empty. */
const SHIELDED_LISTS = ['inputs', 'outputs', 'transients'] as const;
const PUBLIC_LISTS = ['inputs', 'outputs'] as const;
const empty = (o: OfferLike | null | undefined, lists: readonly (keyof OfferLike)[]): boolean =>
  o === undefined ||
  o === null ||
  lists.every((k) => {
    const list = o[k];
    return Array.isArray(list) && list.length === 0;
  });
export const noShieldedOffer = (t: TxLike): boolean =>
  empty(t.guaranteedOffer, SHIELDED_LISTS) &&
  (t.fallibleOffer === undefined ||
    t.fallibleOffer === null ||
    [...t.fallibleOffer.values()].every((o) => empty(o, SHIELDED_LISTS)));
export const noPublicOffer = (i: IntentLike): boolean =>
  empty(i.guaranteedUnshieldedOffer, PUBLIC_LISTS) && empty(i.fallibleUnshieldedOffer, PUBLIC_LISTS);
/** True when every field the checks read is a field of the transaction and of each of its parts, set or not. */
export const readable = (t: TxLike): boolean =>
  'guaranteedOffer' in t &&
  'fallibleOffer' in t &&
  t.intents instanceof Map &&
  [...t.intents.values()].every(
    (i) =>
      typeof i === 'object' &&
      i !== null &&
      'actions' in i &&
      'guaranteedUnshieldedOffer' in i &&
      'fallibleUnshieldedOffer' in i &&
      'dustActions' in i &&
      (i.dustActions === undefined ||
        i.dustActions === null ||
        (Array.isArray(i.dustActions.spends) && Array.isArray(i.dustActions.registrations)))
  );

/** The bytes the ledger writes of a part, or null for one it writes none of. */
const bytesOf = (x: unknown): Uint8Array | null => {
  const f = fieldOf(x, 'serialize');
  if (!isMethod(f)) return null;
  const out = f.call(x);
  return out instanceof Uint8Array ? out : null;
};

/** Whether both parts are written as bytes, and as the same ones: a part that cannot be written is the same as nothing. */
const writtenTheSame = (a: unknown, b: unknown): boolean => {
  const [ba, bb] = [bytesOf(a), bytesOf(b)];
  return ba !== null && bb !== null && sameBytes(ba, bb);
};

/** Whether two offers are both absent, or the same bytes. */
const sameOffer = (a: OfferLike | null | undefined, b: OfferLike | null | undefined): boolean =>
  (a ?? null) === null || (b ?? null) === null ? (a ?? null) === (b ?? null) : writtenTheSame(a, b);

/** A value as a transaction to read, or null where it is not an object. */
export const txOf = (value: unknown): TxLike | null => (typeof value === 'object' && value !== null ? value : null);

/**
 * Why what the fee sponsorship handed back is more than the call with only its fee added, or null when it is not.
 * The sponsorship is our service, so none of its answer is trusted: the wallet submits nothing that fails this.
 */
export function onlyTheFeeAddedRefusal(call: unknown, back: unknown): string | null {
  const c = txOf(call);
  const b = txOf(back);
  if (b === null || !(b.intents instanceof Map) || !readable(b)) return 'it is not a transaction this wallet can read';
  if (
    c === null ||
    !(c.intents instanceof Map) ||
    typeof c.imbalances !== 'function' ||
    typeof b.imbalances !== 'function'
  )
    return 'it is not a transaction this wallet can read';
  if (typeof c.identifiers !== 'function' || typeof b.identifiers !== 'function')
    return 'it is not a transaction this wallet can read';
  const carried = new Set(b.identifiers().map(String));
  if (
    !c
      .identifiers()
      .map(String)
      .every((id) => carried.has(id))
  )
    return 'it changes how the call is bound';
  if (!sameOffer(c.guaranteedOffer, b.guaranteedOffer)) return 'it changes the coins the call spends or makes';
  const mineFallible = [...(c.fallibleOffer?.entries() ?? [])];
  if (
    mineFallible.length !== (b.fallibleOffer?.size ?? 0) ||
    mineFallible.some(([k, o]) => !sameOffer(o, b.fallibleOffer?.get(k)))
  )
    return 'it changes the coins the call spends or makes';
  for (const [segment, mine] of c.intents) {
    const theirs = b.intents.get(segment);
    if (theirs === undefined) return 'it drops part of the call';
    const ttl = (i: IntentLike): number | null => (i.ttl instanceof Date ? i.ttl.getTime() : null);
    if (ttl(mine) !== ttl(theirs)) return 'it changes the deadline the call was built with';
    /* By the ledger's own bytes, which hold each call's proof: its written form prints every proof as the same word. */
    if (!writtenTheSame(mine, theirs)) return 'it changes the call itself';
  }
  let spends = 0;
  for (const [segment, added] of b.intents) {
    if (c.intents.has(segment)) continue;
    if ((added.actions?.length ?? 0) > 0) return 'it makes a call as well as paying the fee';
    if (!noPublicOffer(added)) return 'it moves public money as well as paying the fee';
    if ((added.dustActions?.registrations?.length ?? 0) > 0) return 'it registers DUST as well as paying the fee';
    spends += added.dustActions?.spends?.length ?? 0;
  }
  if (spends === 0) return 'it adds nothing to pay the fee';
  const owed = (t: TxLike, segment: number): string =>
    [...(t.intents!.has(segment) || segment === 0 ? t.imbalances!(segment) : new Map())]
      .filter(([token, n]) => token.tag !== 'dust' && n !== 0n)
      .map(([token, n]) => `${token.tag}:${String(token.raw)}=${n}`)
      .sort()
      .join(';');
  for (const segment of new Set([0, ...c.intents.keys(), ...b.intents.keys()])) {
    if (owed(c, segment) !== owed(b, segment)) return 'it owes or leaves over money that is not its fee';
  }
  return null;
}
