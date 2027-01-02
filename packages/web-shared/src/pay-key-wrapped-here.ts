/** Seals the company's newest pay key on the chain to every seat owed it, from a seat that holds it. */
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import {
  type NewestPayKey,
  ownPayKeyIn,
  type OwnPayKeyOpener,
  ownWrapsIn,
  type PayKeyWrapsRead,
  seatsOwedThePayKey
} from 'vaults-core/midnight/pay-key-wraps.js';

import { MayStillLand } from './hand-over.js';

/** The wrap one `sealToSeat` call carries, as `buildSealToSeatCall` takes it. */
export interface PayKeyWrap {
  readonly recipient: Hex;
  readonly sealed: Hex;
  readonly payKey: Hex;
}

/** What the step reads and does: the account's wraps, this seat's own opener, and one sealed call sent. */
export interface PayKeyWrapDoors {
  readonly account: Hex;
  readonly leaf: Hex;
  readonly wraps: () => Promise<PayKeyWrapsRead>;
  readonly open: OwnPayKeyOpener;
  readonly commitmentOf: (key: Uint8Array) => Uint8Array;
  readonly sealed: (wrap: PayKeyWrap) => Promise<void>;
  /** Whether an error ends the whole step, rather than the one seal it was thrown from. */
  readonly stops: (e: unknown) => boolean;
  /**
   * The pay keys this seat holds from the company's key changes. The seat that carried a change out needs them until
   * its own copy is on the chain.
   */
  readonly held?: () => Promise<readonly Hex[]>;
  /**
   * Each seat's copy in the company's newest key change. A seat whose copy there is the very seal it is owed seals it
   * to itself.
   */
  readonly selfSealing?: () => Promise<ReadonlyMap<string, string>>;
}

/** The seats a step sealed the pay key to, and each seat owed whose seal failed, with why. */
interface PayKeySeals {
  readonly sealed: readonly Hex[];
  readonly notSealed: readonly { readonly leaf: Hex; readonly why: unknown }[];
}

/** What a step left: as `PayKeySeals`, and every seat with a published key still holding no wrap when it read again. */
interface PayKeyWrapped extends PayKeySeals {
  readonly unwrapped: readonly Hex[];
}

/** Seals `newest` to each seat `owed`, each on its own, so one refused seal leaves the others sealed. */
export async function sealedToEach(
  doors: Pick<PayKeyWrapDoors, 'sealed' | 'stops'>,
  newest: NewestPayKey,
  owed: readonly { readonly leaf: Hex; readonly sealed: Hex }[]
): Promise<PayKeySeals> {
  const sealed: Hex[] = [];
  const notSealed: { leaf: Hex; why: unknown }[] = [];
  for (const { leaf, sealed: wrap } of owed) {
    try {
      await doors.sealed({ recipient: leaf, sealed: wrap, payKey: newest.key });
      sealed.push(leaf);
    } catch (e) {
      if (doors.stops(e)) throw e;
      notSealed.push({ leaf, why: e });
    }
  }
  return { sealed, notSealed };
}

/** The newest pay key as this seat holds it: from its own wrap, or else from the keys it holds, checked by commitment. */
async function newestHeldIn(doors: PayKeyWrapDoors, read: PayKeyWrapsRead): Promise<NewestPayKey | null> {
  const newest = read.newest;
  if (newest === null) return null;
  const own = await ownPayKeyIn(ownWrapsIn(read, doors.leaf), newest.commitment, doors.open, doors.commitmentOf);
  if (own !== null) return { epoch: newest.epoch, key: own };
  if (doors.held === undefined) return null;
  const key = (await doors.held()).find((k) => toHex(doors.commitmentOf(fromHex(k))) === newest.commitment);
  return key === undefined ? null : { epoch: newest.epoch, key };
}

/** The owed seats this seat seals to: itself, and each seat that has no copy of its own equal to the seal owed. */
async function ownedHere<T extends { readonly leaf: Hex; readonly sealed: Hex }>(
  doors: PayKeyWrapDoors,
  owed: readonly T[]
): Promise<T[]> {
  if (owed.length === 0 || doors.selfSealing === undefined) return [...owed];
  const selfSealing = await doors.selfSealing();
  return owed.filter((x) => x.leaf === doors.leaf || selfSealing.get(x.leaf)?.toLowerCase() !== x.sealed);
}

/**
 * Whether a failed seal was sent and is over, so it may have failed on the chain. One that may still land is left out,
 * or its fee would be paid twice.
 */
const mayHaveGone = (e: unknown): boolean => !saysNothingWasSent(e) && !(e instanceof MayStillLand);

/**
 * Seals the newest pay key this seat holds, checked by its commitment, to itself and each seat owed it with no copy of its
 * own; read again after, a seat still owed whose seal may have gone is sealed once more (two first wraps at once leave one).
 * @returns the seats sealed to, the seals failed and the seats still without a wrap, or `not-held` holding no newest key
 */
export async function payKeyWrappedHere(doors: PayKeyWrapDoors): Promise<PayKeyWrapped | 'not-held'> {
  const read = await doors.wraps();
  if (read.newest === null) return { sealed: [], notSealed: [], unwrapped: [] };
  const newest = await newestHeldIn(doors, read);
  if (newest === null) return 'not-held';
  const made = new Map<string, Hex>();
  const first = await sealedToEach(
    doors,
    newest,
    await ownedHere(doors, seatsOwedThePayKey(read, doors.account, newest, made))
  );
  if (first.sealed.length === 0 && first.notSealed.length === 0) return { ...first, unwrapped: [] };
  const tried = new Set([...first.sealed, ...first.notSealed.filter((x) => mayHaveGone(x.why)).map((x) => x.leaf)]);
  const again = await doors.wraps();
  const still =
    again.newest?.commitment === read.newest.commitment ? seatsOwedThePayKey(again, doors.account, newest, made) : [];
  const second = await sealedToEach(
    doors,
    newest,
    still.filter((x) => tried.has(x.leaf))
  );
  const after = second.sealed.length === 0 && second.notSealed.length === 0 ? again : await doors.wraps();
  const unwrapped =
    after.newest?.commitment === read.newest.commitment
      ? seatsOwedThePayKey(after, doors.account, newest, made).map((x) => x.leaf)
      : [];
  const lastWhy = new Map<Hex, unknown>();
  for (const x of [...first.notSealed, ...second.notSealed]) lastWhy.set(x.leaf, x.why);
  for (const leaf of second.sealed) lastWhy.delete(leaf);
  return {
    sealed: [...new Set([...first.sealed, ...second.sealed])].filter((l) => !unwrapped.includes(l)),
    notSealed: [...lastWhy].filter(([l]) => unwrapped.includes(l)).map(([leaf, why]) => ({ leaf, why })),
    unwrapped
  };
}
