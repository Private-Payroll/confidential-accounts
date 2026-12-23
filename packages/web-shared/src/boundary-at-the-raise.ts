/** A leaving seat's boundary: the last version of each record it filed that the anchored head of its removal's raise holds. */
import type { AnchorsOnChain } from 'vaults-core/midnight/account-anchors-read.js';
import type { RemovalOnChain } from 'vaults-core/midnight/account-rounds-read.js';
import { boundaryKeyOfEntry, MANIFEST_STORES, type ManifestStore } from 'vaults-core/midnight/record-manifest.js';
import type { HeldVersion } from 'vaults-core/midnight/records-held.js';
import type { DirectorySeat } from 'vaults-core/midnight/seat-directory.js';

import type { LeavingBoundaries } from './vault-page-doors.js';

type History = ReadonlyMap<string, readonly HeldVersion[]>;

/**
 * The last version of each record `filer` filed among `history`, by boundary key; given `held`, only versions anchored in
 * a batch it keeps.
 */
const lastVersionsFiledBy = (
  history: History,
  filer: string,
  held?: (batch: number) => boolean
): Record<string, number> => {
  const key = filer.toLowerCase();
  const out: Record<string, number> = {};
  const counted = (store: ManifestStore, kind: string, id: string, version: number): void => {
    if (store === 'directory') return;
    const at = boundaryKeyOfEntry({ store, kind, id, version, digest: '' });
    out[at] = Math.max(out[at] ?? 0, version);
  };
  for (const [recordKey, versions] of history) {
    const [named, kind] = recordKey.split(':', 2);
    const store = MANIFEST_STORES.find((x) => x === named);
    if (store === undefined || kind === undefined) continue;
    const id = recordKey.slice(store.length + kind.length + 2);
    for (const v of versions)
      if (v.filedBy.toLowerCase() === key && (held === undefined || held(v.batch))) counted(store, kind, id, v.version);
  }
  return out;
};

/** `filer`'s boundary at the batch `seq` whose anchor left its raise's head; empty where that head is not checked here. */
export const boundaryAt = (history: History, filer: string, seq: number | null): Record<string, number> =>
  seq === null ? {} : lastVersionsFiledBy(history, filer, (batch) => batch <= seq);

/** Leaving seats' boundaries by filing key, and the seats whose raise head this device could not reach, each with an empty one. */
export interface BoundariesAtTheRaise {
  readonly boundaries: LeavingBoundaries;
  readonly unchecked: ReadonlySet<string>;
}

/** What the chain shows of who it holds and which removals it carried. */
type ChainSeats = Pick<AnchorsOnChain, 'removals' | 'seatsNow'>;

/**
 * The removal a seat is bounded at: the last one the chain carried, for a seat retired in the directory or one the chain
 * no longer holds; the last, since the retirement mark the account holds is the one that removal wrote.
 */
const removalBounding = (seat: DirectorySeat, now: ChainSeats): RemovalOnChain | undefined => {
  const last = now.removals[seat.seat]?.at(-1);
  return seat.retired !== null || (last !== undefined && !now.seatsNow.includes(seat.seat)) ? last : undefined;
};

/** The head each retired or removed seat's last removal was raised over, where the chain carried one. */
export const raiseHeadsOf = (seats: readonly DirectorySeat[], now: ChainSeats): string[] =>
  seats.flatMap((seat) => {
    const last = removalBounding(seat, now);
    return last === undefined ? [] : [last.head];
  });

/**
 * Each retired or removed seat's boundary by filing key, worked out at the head of its last removal's raise; a seat whose
 * raise head this device has not checked is in `unchecked`, with an empty boundary, so nothing it filed is believed here.
 */
export const retiredBoundariesIn = (
  seats: readonly DirectorySeat[],
  now: ChainSeats,
  history: History,
  seqOfHead: (head: string) => number | null
): { readonly boundaries: Map<string, Record<string, number>>; readonly unchecked: Set<string> } => {
  const boundaries = new Map<string, Record<string, number>>();
  const unchecked = new Set<string>();
  for (const seat of seats) {
    const last = removalBounding(seat, now);
    if (seat.retired === null && last === undefined) continue;
    const filer = seat.signingKey.toLowerCase();
    const seq = last === undefined ? null : seqOfHead(last.head);
    if (seq === null) unchecked.add(filer);
    boundaries.set(filer, boundaryAt(history, filer, seq));
  }
  return { boundaries, unchecked };
};
