/** The company's records as anchored, in the terms every read and anchor shares: a read, the head, a batch's signer, what is kept. */
import type { Hex } from 'vaults-core/core/crypto.js';
import {
  boundaryKeyOfEntry,
  type DirectoryAsAnchored,
  EMPTY_HEAD,
  filedKindOfEntry,
  type ManifestEntryBody,
  WITNESSED_AS
} from 'vaults-core/midnight/record-manifest.js';
import { type CheckedHead, type TransitionStop, transitionStopSaid } from 'vaults-core/midnight/record-tree.js';
import { mayFile, mayFileTheRecord } from 'vaults-core/midnight/seat-directory.js';

import type { AnchorLanded, AnchorsOnChain } from './governed-call-builder.js';
import { type CheckedHeads, RECENT_KEPT } from './tree-kept-here.js';
import type { DirectoryBelieved, HeldAsAnchored, RecordsHeldHere } from './vault-page-doors.js';

/** Thrown when this device anchored nothing; the reason, and what resolves it, are in the message. */
export class AnchorNotMade extends Error {
  constructor(why: string, options?: { cause?: unknown }) {
    super(`the company's records were not anchored: ${why}.`, options);
    this.name = 'AnchorNotMade';
  }
}

/** The company's records go on past a batch this device cannot read yet, for want of a key of the company its wallet does not hold. */
export class RecordsNotReadYet extends Error {
  constructor(stop: TransitionStop) {
    super(`${transitionStopSaid(stop)}. Nothing was changed.`);
    this.name = 'RecordsNotReadYet';
  }
}

/**
 * Which seat signed an anchored batch, or an entry in it, by the directory as anchored with that batch and who held the
 * account then (`held`); none for a seat retired there, whose retirement is filed only after all it may file is anchored.
 */
export const seatAsAnchoredHere = (
  here: DirectoryBelieved,
  asAnchored: DirectoryAsAnchored,
  publicKey: Hex,
  entry?: ManifestEntryBody,
  held?: HeldAsAnchored
): string | null => {
  const then = here.at(asAnchored.version, held);
  if (then === null) return null;
  for (const [version, digest] of asAnchored.digests) {
    if (version <= asAnchored.version && then.digests[version - 1] !== digest) return null;
  }
  const seat = then.dir.seats.find((x) => x.signingKey === publicKey.toLowerCase());
  if (seat === undefined) return null;
  const may = mayFile(seat);
  if (entry === undefined) return seat.retired === null && may.includes(WITNESSED_AS) ? seat.seat : null;
  if (!mayFileTheRecord(seat, filedKindOfEntry(entry), boundaryKeyOfEntry(entry))) return null;
  return seat.retired === null ? seat.seat : null;
};

/** What one read gave: every anchor call that landed and who holds the account now, and the company's records as the head the last of them left holds them. */
export interface ReadHere {
  readonly landed: readonly AnchorLanded[];
  readonly now: AnchorsOnChain;
  /** The directory this read believed, and who holds the account as the person's own wallet read it. */
  readonly here: DirectoryBelieved;
  readonly records: RecordsHeldHere;
  /** Every entry the service gave as not yet anchored at the root checked, well formed, by id. */
  readonly pending: ReadonlySet<Hex>;
}

/** The head the account holds, as its history read here holds it: the head the last anchor call left, or the empty head. */
export const headOn = (landed: readonly AnchorLanded[]): Hex =>
  landed.length === 0 ? EMPTY_HEAD : (landed[landed.length - 1]!.head.toLowerCase() as Hex);

/**
 * What this device keeps after checking a header. A head new to this device, at or below the sequence of its latest,
 * means a recovery moved the record back; the write then names the head it gave up (`gaveUp`).
 */
export const keptAfter = (kept: CheckedHeads | null, c: CheckedHead, fromZero: boolean): CheckedHeads => {
  const checkedBefore = kept?.heads.includes(c.head) ?? false;
  const gaveUp = kept !== null && !checkedBefore && c.seq <= kept.latest.seq ? kept.latest : undefined;
  /* Heads stay in seq order from `base` on the chain's line: a recovery's head takes the place of the heads it gave up. */
  const below =
    kept === null ? [] : gaveUp === undefined ? kept.heads : kept.heads.slice(0, Math.max(0, c.seq - (kept.base ?? 0)));
  const heads = kept !== null && checkedBefore ? kept.heads : [...below, c.head];
  /* The heads checked last, whole, oldest first: a recovery resuming from one before the latest gives up what came after it. */
  const recent = [...(kept?.recent ?? []).filter((r) => r.seq < c.seq), c].slice(-RECENT_KEPT);
  return {
    ...(kept?.base === undefined ? {} : { base: kept.base }),
    ...(kept?.from === undefined ? {} : { from: kept.from }),
    ...(kept?.before === undefined ? {} : { before: kept.before }),
    latest: kept !== null && kept.latest.seq > c.seq && checkedBefore ? kept.latest : c,
    fromZero: fromZero ? c : (kept?.fromZero ?? null),
    heads,
    recent,
    ...(gaveUp === undefined ? {} : { gaveUp })
  };
};
