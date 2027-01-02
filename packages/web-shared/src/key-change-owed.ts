/**
 * When a change of the company's key is owed and what it waits for before this device makes it, read from the
 * directory this device believes and the chain's holders. The change itself is made in `company-key-here.ts`.
 */
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { DirectoryRotation, DirectorySeat, RotateChange } from 'vaults-core/midnight/seat-directory.js';

import type { RotationDoors } from './company-key-here.js';
import type { DirectoryHere } from './vault-page-doors.js';

/** Whether the chain no longer holds `seat` and recorded its removal, so the directory can file its retirement. */
export const removedWithRetirementOwed = (here: DirectoryHere, seat: string): boolean =>
  !here.holders.seats.includes(seat) && here.retiredOnChain(seat) !== null;

/**
 * The version of the newest retirement (`after`) and of the newest key change (`since`), when no key change has
 * followed that retirement yet; null when every retirement has been followed.
 */
export const owedIn = (here: DirectoryHere): { readonly after: number; readonly since: number } | null => {
  const retiredAt = here.dir.seats.flatMap((x) =>
    x.retired !== null && x.retiredAt !== undefined ? [x.retiredAt] : []
  );
  if (retiredAt.length === 0) return null;
  const after = Math.max(...retiredAt);
  const rotations = here.dir.rotations ?? [];
  const since = rotations.length === 0 ? 0 : rotations[rotations.length - 1]!.version;
  return after > since ? { after, since } : null;
};

/** Whether a change of the key was filed by a seat the directory has retired since and the chain no longer holds. */
export const filedByARemovedSeat = (here: DirectoryHere, r: DirectoryRotation): boolean => {
  const filer = here.dir.seats.find((x) => x.seat === r.by);
  return (
    filer !== undefined &&
    filer.retired !== null &&
    filer.retiredAt !== undefined &&
    filer.retiredAt > r.version &&
    !here.holders.seats.includes(filer.seat)
  );
};

/**
 * Whether the seats that stay are enough on their own for the account's threshold and its seat bar, whichever is
 * higher. A retired seat still on the chain gets no copy of a new key, so it cannot approve what is sealed under it.
 */
const stayersApproveAlone = (here: DirectoryHere): boolean => {
  const staying = here.holders.seats.filter((s) =>
    here.dir.seats.some((x) => x.seat === s && x.retired === null)
  ).length;
  return staying >= Math.max(Number(here.holders.approvals ?? 0), Number(here.holders.seatBar ?? 0));
};

/** Where a seat's device stands after a removal, before it changes the company's key or a vault's secret. */
type RemovalHeld = { readonly state: 'waits' | 'not-this-seat'; readonly why: string };
type RemovalWaited =
  | RemovalHeld
  | { readonly state: 'not-needed' }
  | { readonly state: 'ready'; readonly seat: DirectorySeat; readonly owed: KeyChangeOwed };

/** What a change of the key is owed for: a retirement no change has followed, or a read grant taken away (`repairs`). */
type KeyChangeOwed =
  { readonly after: number; readonly since: number } | { readonly after: number; readonly repairs: number };

/**
 * Makes a key change wait for a seat the chain holds and the roster admitted, but that has no directory entry yet:
 * changed now, the key would leave it out. Waits too when the roster cannot be read. Null when there is none.
 */
const admittedWaits = async (
  here: DirectoryHere,
  doors: Pick<RotationDoors, 'admitted'>
): Promise<RemovalHeld | null> => {
  const unentered = here.holders.seats.filter((s) => !here.dir.seats.some((x) => x.seat === s));
  if (unentered.length === 0) return null;
  let admitted: ReadonlySet<string> | null;
  try {
    admitted = doors.admitted === undefined ? new Set(unentered.map((s) => s.toLowerCase())) : await doors.admitted();
  } catch {
    /* A roster that cannot be read cannot say the seat was not admitted: the change waits, as below. */
    admitted = null;
  }
  if (admitted === null) {
    return {
      state: 'waits',
      why: "the chain holds a seat the company's directory has no entry for, and the company's roster could not be read to tell whether it was admitted"
    };
  }
  const roster = admitted;
  return unentered.some((s) => roster.has(s.toLowerCase()))
    ? {
        state: 'waits',
        why: "the chain holds a seat the company's directory has no entry for yet; that seat files its entry first"
      }
    : null;
};

/** Why this seat is not the one to act after a removal: not in the directory's seats that stay, or its role may not. */
const seatNotActing = (
  here: DirectoryHere,
  seat: DirectorySeat,
  leaf: string | undefined,
  mayAct: (seat: DirectorySeat) => string | null
): RemovalHeld | null => {
  if (seat.retired !== null) return { state: 'not-this-seat', why: 'this seat is retired from the company' };
  if (typeof leaf === 'string' && leaf.toLowerCase() === seat.seat)
    return { state: 'not-this-seat', why: 'this seat is the one leaving' };
  if (!here.holders.seats.includes(seat.seat))
    return { state: 'not-this-seat', why: 'the chain no longer holds this seat' };
  const roleMayNot = mayAct(seat);
  return roleMayNot === null ? null : { state: 'not-this-seat', why: roleMayNot };
};

/** Why this seat waits or stands aside while who is under an approved removal is read: null when it acts. */
const leavingWaits = async (
  seat: DirectorySeat,
  doors: Pick<RotationDoors, 'leaving'>
): Promise<RemovalHeld | null> => {
  let leaving: ReadonlySet<string>;
  try {
    leaving = await doors.leaving();
  } catch (e) {
    return { state: 'waits', why: `${messageOf(e)}; the company's key is changed once it can be read` };
  }
  return leaving.has(seat.signingKey.toLowerCase())
    ? { state: 'not-this-seat', why: 'a removal of this seat is approved' }
    : null;
};

/** The seats the directory has not retired that the chain removed, recording their removal. */
export const removedNotRetired = (here: DirectoryHere): string[] =>
  here.dir.seats.filter((x) => x.retired === null && removedWithRetirementOwed(here, x.seat)).map((x) => x.seat);

/**
 * What on the chain a key change must wait for: a retired seat still held, a seat with no directory entry, or a removed
 * seat not retired yet. `removedFirst: false` leaves out the last one.
 */
const chainWaits = async (
  here: DirectoryHere,
  owed: { readonly after: number; readonly since: number } | null,
  doors: Pick<RotationDoors, 'admitted'>,
  removedFirst: boolean
): Promise<RemovalHeld | null> => {
  if (owed !== null && !here.records.directory.has(owed.after))
    return { state: 'waits', why: 'the retirement of the leaving seat is filed and not yet anchored' };
  const stillHeld =
    owed === null
      ? []
      : here.dir.seats.filter(
          (x) => x.retired !== null && (x.retiredAt ?? 0) > owed.since && here.holders.seats.includes(x.seat)
        );
  if (
    stillHeld.some((x) => !here.records.directory.has(x.retiredAt ?? 0)) ||
    (stillHeld.length > 0 && !stayersApproveAlone(here))
  ) {
    return {
      state: 'waits',
      why: 'the chain still holds a retired seat, so the removal is not carried out on the chain yet'
    };
  }
  const admittedWait = await admittedWaits(here, doors);
  if (admittedWait !== null) return admittedWait;
  if (removedFirst && removedNotRetired(here).length > 0) {
    return {
      state: 'waits',
      why: 'the chain no longer holds a seat the directory has not retired; its retirement is filed and anchored first'
    };
  }
  return null;
};

/**
 * Whether any of `seats` got the company's newest key: no change of the key is anchored yet, the newest one holds a
 * copy for the seat, or the seat had no directory entry when that change was made and so was seated under it.
 */
export const newestKeyReachedIn = (
  here: DirectoryHere,
  anchored: readonly { readonly rotation: DirectoryRotation; readonly change: RotateChange }[],
  seats: readonly string[]
): boolean => {
  const newest = anchored.at(-1);
  if (newest === undefined) return true;
  const entered = here.at(newest.rotation.version)?.dir.seats;
  return seats.some(
    (s) => newest.change.wraps.some((w) => w.seat === s) || entered?.some((x) => x.seat === s) !== true
  );
};

/** Whether a seat the chain removed with no retirement filed still holds the newest key: nothing new is sealed then. */
export const removedHoldingTheKey = (
  here: DirectoryHere,
  anchored: readonly { readonly rotation: DirectoryRotation; readonly change: RotateChange }[]
): boolean => {
  const removed = removedNotRetired(here);
  return removed.length > 0 && newestKeyReachedIn(here, anchored, removed);
};

/**
 * Whether a seat the chain removed, with no retirement filed, had got the newest key (`reachedRemoved`). The key change
 * is then owed as a repair and does not wait for that retirement, which the leaver may never file.
 */
const removedReached = async (
  here: DirectoryHere,
  reachedRemoved: ((seats: readonly string[]) => Promise<boolean>) | undefined
): Promise<boolean | RemovalHeld> => {
  const removed = reachedRemoved === undefined ? [] : removedNotRetired(here);
  if (removed.length === 0) return false;
  try {
    return await reachedRemoved!(removed);
  } catch (e) {
    return { state: 'waits', why: `${messageOf(e)}; the company's key is changed once it can be read` };
  }
};

/**
 * What every change after a removal waits for: `seat` is this device's entry, `leaf` the leaver, `mayAct` refuses a role
 * in the caller's words; `revoked`, `repair`, `reachedRemoved`, `copyMissing` and `admittedFirst` widen what is owed.
 */
export async function removalWaitsHere(
  here: DirectoryHere,
  seat: DirectorySeat | undefined,
  o: {
    readonly leaf?: string;
    readonly revoked?: () => Promise<number | null>;
    readonly admittedFirst?: boolean;
    readonly repair?: boolean;
    readonly reachedRemoved?: (seats: readonly string[]) => Promise<boolean>;
    readonly copyMissing?: () => Promise<boolean>;
  },
  mayAct: (seat: DirectorySeat) => string | null,
  doors: Pick<RotationDoors, 'leaving' | 'admitted'>
): Promise<RemovalWaited> {
  if (seat === undefined)
    return { state: 'not-this-seat', why: "this device's seat has no entry in the company's directory" };
  const notActing = seatNotActing(here, seat, o.leaf, mayAct);
  if (notActing !== null) return notActing;
  const leavingWait = await leavingWaits(seat, doors);
  if (leavingWait !== null) return leavingWait;
  const rotations = here.dir.rotations ?? [];
  if (rotations.some((r) => !here.records.directory.has(r.version))) {
    return { state: 'waits', why: "a change of the company's key is filed and not yet anchored" };
  }
  const owed = owedIn(here);
  const last = rotations[rotations.length - 1];
  const reached = owed === null ? await removedReached(here, o.reachedRemoved) : false;
  if (typeof reached !== 'boolean') return reached;
  let revokedAt: number | null = null;
  if (owed === null && !reached && o.revoked !== undefined) {
    try {
      revokedAt = await o.revoked();
    } catch (e) {
      return { state: 'waits', why: `${messageOf(e)}; the company's read grants are read again first` };
    }
  }
  let repairOwed = o.repair === true || reached || (revokedAt !== null && revokedAt >= (last?.epoch ?? 0));
  if (!repairOwed && owed === null && o.copyMissing !== undefined) {
    try {
      repairOwed = await o.copyMissing();
    } catch (e) {
      return { state: 'waits', why: `${messageOf(e)}; whether a seat holds no copy of the key is read again first` };
    }
  }
  const repairs = repairOwed ? (last?.epoch ?? 0) : null;
  if (owed === null && repairs === null)
    return (o.admittedFirst === true ? await admittedWaits(here, doors) : null) ?? { state: 'not-needed' };
  if (o.repair === true && owed !== null) {
    return {
      state: 'waits',
      why: "a signer's removal owes the company a change of its key, with a new payout seed, which is made before any repair: the next action of a signer who stays makes it at its start"
    };
  }
  const chainWait = await chainWaits(here, owed, doors, o.reachedRemoved === undefined);
  if (chainWait !== null) return chainWait;
  return { state: 'ready', seat, owed: owed ?? { after: last?.after ?? 0, repairs: repairs ?? last?.epoch ?? 0 } };
}
