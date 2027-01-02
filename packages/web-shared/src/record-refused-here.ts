/** Why this device does not believe a record it read: the anchor's, the filer's, the boundary's and the key's reasons. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { ProposalFiling } from 'vaults-core/core/proposal-filing.js';
import type { RunToFile } from 'vaults-core/core/run-filing.js';
import {
  type ManifestEntryBody,
  proposalEntry,
  recordKeyOf,
  type RecordRead,
  runEntry
} from 'vaults-core/midnight/record-manifest.js';
import { type TransitionStop, transitionStopSaid } from 'vaults-core/midnight/record-tree.js';
import { heldStandingOf } from 'vaults-core/midnight/records-held.js';
import {
  type FiledKind,
  FILING_REFUSAL,
  filingRefusalOf,
  notOnTheChainNow
} from 'vaults-core/midnight/seat-directory.js';

import type { DirectoryBelieved, DirectoryHere, LeavingBoundaries } from './vault-page-doors.js';

/** Why a version is not believed: a fixed code a log can carry and a rule can be made on, and the sentence people read. */
export interface FilingRefusal {
  readonly code: string;
  readonly says: string;
}

/** A record that carries no signature a filer could have made. */
export const NO_SIGNATURE = 'it carries no valid signature for this record';
/** A record signed by a seat whose own wallet never attested the records key its entry names. */
const RECORDS_KEY_NOT_ATTESTED =
  'it is signed by a seat whose own wallet has not attested the records key its directory entry names';

/**
 * Whether `version` of the record under `recordKey`, filed by `filer`, is past `filer`'s boundary at its removal's raise
 * in `leaving`; false for a seat `leaving` does not name.
 */
export const pastTheRaisedBoundary = (
  leaving: LeavingBoundaries | undefined,
  filer: string,
  recordKey: string,
  version: number
): boolean => {
  const boundary = leaving?.get(filer.toLowerCase());
  return boundary !== undefined && version > (boundary[recordKey] ?? 0);
};

/** Said wherever a read meets a header it could not check: nothing past it is believed. */
export const pastAStop = (stop: TransitionStop): string =>
  `the company's records cannot be read past a batch this device cannot open: ${transitionStopSaid(stop)}`;

/**
 * Why this device does not believe a filing the anchor does not hold yet, judged by the directory as it is now; null
 * when it does. The next anchor judges the filing the same way.
 */
export const filingRefusalNow = (
  here: DirectoryBelieved,
  filer: Hex | null,
  kind: FiledKind,
  recordKey: string
): FilingRefusal | null => {
  if (filer === null) return { code: 'no-signature', says: NO_SIGNATURE };
  const seat = here.dir.seats.find((x) => x.signingKey === filer.toLowerCase());
  if (seat !== undefined && here.another.has(seat.seat)) {
    return { code: 'records-key-not-attested', says: RECORDS_KEY_NOT_ATTESTED };
  }
  const refused = filingRefusalOf(here.dir, here.holders, filer, kind, recordKey);
  return refused === null ? null : { code: refused, says: FILING_REFUSAL[refused] };
};

/** The code of a version filed past the last one its leaving seat keeps. */
export const PAST_ITS_BOUNDARY = 'past-its-boundary';

/** Why nothing a leaving or retired seat filed is believed on a device that has not checked its removal's raise head. */
export const RAISE_NOT_CHECKED =
  "it is signed by a seat that is leaving or has left, and this device has not checked the company's records as they " +
  "stood when that seat's removal was raised, so nothing that seat filed is believed here. Check the company's records " +
  'on this device from its first header, or read them on a device that has';

/**
 * Why a version filed by a leaving or retired seat is not believed, however it was anchored: it is past that seat's
 * boundary, set when its removal was raised, or this read did not work out a retired seat's boundary. Else null.
 */
export const pastItsBoundaryHere = (
  here: DirectoryHere,
  filer: Hex,
  recordKey: string,
  version: number
): FilingRefusal | null => {
  const key = filer.toLowerCase();
  if (here.records.leftUnchecked?.has(key) === true) return { code: 'raise-not-checked', says: RAISE_NOT_CHECKED };
  const seat = here.dir.seats.find((x) => x.signingKey === key);
  const unbounded = seat !== undefined && seat.retired !== null && here.records.leaving?.has(key) !== true;
  return unbounded || pastTheRaisedBoundary(here.records.leaving, filer, recordKey, version)
    ? { code: PAST_ITS_BOUNDARY, says: FILING_REFUSAL[PAST_ITS_BOUNDARY] }
    : null;
};

/** Whether `filer`'s seat has left: retired in the directory, or off the chain with its boundary worked out by this read. */
export const leftHere = (here: Pick<DirectoryHere, 'dir' | 'holders' | 'records'>, filer: string): boolean => {
  const key = filer.toLowerCase();
  const seat = here.dir.seats.find((x) => x.signingKey === key);
  if (seat === undefined) return false;
  return (
    seat.retired !== null || (notOnTheChainNow(seat, here.holders) !== null && here.records.leaving?.has(key) === true)
  );
};

/** Why a record read is not what the head on chain holds, in words a person can act on. */
export const ANCHOR_REFUSAL = Object.freeze({
  'older-than-anchored':
    "it is an older version than the one the company's records anchor on chain, so the service served a " +
    'stale one. Reload the page; if it happens again, the service is withholding the newest',
  'not-the-anchored-bytes':
    "it is not the bytes the company's records anchor on chain for that version, so it is not what its " +
    "seat filed. Reload the page; if it happens again, the service is changing the company's records",
  'not-the-filers-entry':
    "the company's records name it under another seat than the one whose signature it carries, so it is " +
    "not believed. Tell the company's other seats",
  'not-entered':
    "no entry in the company's records names it, so it was never filed as this company's record or its entry " +
    'was never kept. Whoever filed it files it again from their own device',
  'never-entered':
    "the company's records passed over this version: its entry was never entered, and a later version of it is " +
    'anchored on chain, so it is not believed. Read the record again for the version that stands',
  'newer-withheld':
    "a newer version of it is in the company's records and the service did not give it, so it is not the " +
    'newest. Reload the page; if it happens again, the service is withholding the newest',
  'not-asked':
    'this read did not have it proven against the anchor on chain, so it is not believed. Reload the page; if it ' +
    'happens again, this page does not read that record yet'
} as const);

export const anchorRefusal = (code: keyof typeof ANCHOR_REFUSAL): FilingRefusal => ({
  code,
  says: ANCHOR_REFUSAL[code]
});
export const stoppedRefusal = (stop: TransitionStop): FilingRefusal => ({ code: 'past-a-stop', says: pastAStop(stop) });

/**
 * The company key epoch in force when a batch was anchored: that of the newest key change anchored in an earlier batch.
 * For a record not anchored yet (`batch` null), that of the newest key change anchored at all.
 */
const epochInForceAtBatch = (here: Pick<DirectoryHere, 'dir' | 'records'>, batch: number | null): number => {
  let epoch = 0;
  for (const r of here.dir.rotations ?? []) {
    const held = here.records.directory.get(r.version) as { readonly batch?: number } | undefined;
    if (held === undefined) continue;
    if (batch === null || (typeof held.batch === 'number' && held.batch < batch)) epoch = Math.max(epoch, r.epoch);
  }
  return epoch;
};

/**
 * Why a record sealed under a company key older than the one in force at its batch is refused: a signer who left holds
 * the older keys. `sealedAt` is given only for kinds sealed under the company's key.
 */
const sealedUnderAnOlderKey = (
  here: Pick<DirectoryHere, 'dir' | 'records'>,
  read: Pick<RecordRead, 'store' | 'kind' | 'id'>,
  version: number,
  sealedAt: number | undefined
): FilingRefusal | null => {
  if (typeof sealedAt !== 'number') return null;
  const anchored = (here.records.history.get(recordKeyOf(read)) ?? []).find((x) => x.version === version);
  const inForce = epochInForceAtBatch(here, anchored === undefined ? null : anchored.batch);
  return sealedAt < inForce
    ? {
        code: 'sealed-under-an-older-key',
        says:
          'it is sealed under a key of the company older than the one in force when it was entered, so a signer who ' +
          'has left could read it and it is not believed. ' +
          (read.store === 'proposal'
            ? 'A proposal is written down once only: whoever raised it raises it again from their own device, under the key in force'
            : 'Whoever filed it reads the company again and files it under the key in force')
      }
    : null;
};

/**
 * Why `version` is not the newest: `otherwise` while a version above it is believed; other words when this device
 * cannot judge one filed by a leaving seat; null when every version above was filed past its seat's boundary.
 */
const aboveRefusal = (
  here: DirectoryHere,
  recordKey: string,
  read: RecordRead,
  version: number,
  otherwise: FilingRefusal
): FilingRefusal | null => {
  const key = recordKeyOf(read);
  const above = [
    ...(here.records.history.get(key) ?? [])
      .filter((v) => v.version > version)
      .map((v) => ({ filer: v.filedBy, version: v.version })),
    ...here.records.notYetAnchored
      .filter((e) => recordKeyOf(e) === key && e.version > version)
      .map((e) => ({ filer: e.filedBy.publicKey, version: e.version }))
  ];
  const why = above.map((v) => pastItsBoundaryHere(here, v.filer.toLowerCase() as Hex, recordKey, v.version));
  if (why.includes(null)) return otherwise;
  return why.find((w) => w?.code !== PAST_ITS_BOUNDARY) ?? null;
};

/**
 * The one rule for believing a record read on this device: asked for, within its seat's boundary, sealed under the key
 * in force, then as the anchor holds it, with nothing newer entered or past an unchecked header. Null when believed.
 */
export const refusalHere = (
  here: DirectoryHere,
  filer: Hex | null,
  kind: FiledKind,
  recordKey: string,
  read: RecordRead,
  newest: boolean,
  sealedAt?: number
): FilingRefusal | null => {
  if (filer === null) return { code: 'no-signature', says: NO_SIGNATURE };
  const s = heldStandingOf(here.records, read, filer);
  if (s.standing === 'not-asked') return anchorRefusal('not-asked');
  const past = pastItsBoundaryHere(here, filer, recordKey, s.version ?? read.version ?? 1);
  if (past !== null) return past;
  const stale = sealedUnderAnOlderKey(here, read, s.version ?? read.version ?? 1, sealedAt);
  if (stale !== null) return stale;
  /* A seat that left has its anchored version judged by its boundary above, never by the directory now. */
  if (s.standing !== 'anchored' && !(leftHere(here, filer) && s.standing === 'older-than-anchored')) {
    const why = filingRefusalNow(here, filer, kind, recordKey);
    if (why !== null) return why;
  }
  switch (s.standing) {
    case 'anchored':
      /* Read as the newest past a header this device could not check: a newer version may be in it. */
      if (newest && here.records.stopped !== null) return stoppedRefusal(here.records.stopped);
      break;
    case 'not-yet-anchored':
      break;
    case 'past-a-stop':
      return stoppedRefusal(here.records.stopped!);
    case 'older-than-anchored':
      if (s.version === null) return anchorRefusal('older-than-anchored');
      if (newest) {
        const above = aboveRefusal(here, recordKey, read, s.version, anchorRefusal('older-than-anchored'));
        if (above !== null) return above;
      }
      if (newest && here.records.stopped !== null) return stoppedRefusal(here.records.stopped);
      break;
    default:
      return anchorRefusal(s.standing);
  }
  return newest && s.newest > s.version!
    ? aboveRefusal(here, recordKey, read, s.version!, anchorRefusal('newer-withheld'))
    : null;
};

/**
 * Why a record the service did not give is not read as absent: a version of it is anchored or entered, or an unchecked
 * header may hold one; null only when its position is proven empty.
 */
export const withheldRefusal = (
  here: DirectoryHere,
  read: Pick<RecordRead, 'store' | 'kind' | 'id'>
): string | null => {
  const s = heldStandingOf(here.records, { ...read, digest: '' as Hex });
  if (s.standing === 'not-asked') return ANCHOR_REFUSAL['not-asked'];
  if (s.newest > 0) {
    return (
      `the company's records name version ${s.newest} of it and the service did not give it. Reload the page; if it ` +
      'happens again, the service is withholding it'
    );
  }
  return here.records.stopped === null ? null : pastAStop(here.records.stopped);
};

/** How a listed record's entry is made, by its store, so a run and a proposal are never read as each other. */
const ENTRY_OF: { readonly [S in ListedStore]: (company: string, x: ListedOf[S]) => ManifestEntryBody } = {
  run: (company, x) => runEntry(company, x, 1),
  proposal: (company, x) => proposalEntry(company, x)
};

/**
 * Why a listed record the company's records name is not served as the bytes its newest entry names, or null; whether
 * its filer is believed is its reader's to judge.
 */
export const otherBytesRefusal = <S extends ListedStore>(
  here: DirectoryHere,
  store: S,
  x: ListedOf[S]
): string | null => {
  const filer = typeof x.filedBy?.publicKey === 'string' ? (x.filedBy.publicKey.toLowerCase() as Hex) : null;
  if (filer === null) return NO_SIGNATURE;
  const entry = ENTRY_OF[store](here.dir.company, x);
  const s = heldStandingOf(
    here.records,
    { store, kind: store, id: x.id, digest: entry.digest, ...(store === 'proposal' ? { version: 1 } : {}) },
    filer
  );
  switch (s.standing) {
    case 'anchored':
    case 'not-yet-anchored':
      return s.newest > s.version! ? ANCHOR_REFUSAL['newer-withheld'] : null;
    case 'past-a-stop':
      return null;
    default:
      return ANCHOR_REFUSAL[s.standing];
  }
};

/** The one refusal a listed record is left out for alone: its named bytes sealed under an older company key. */
export const olderKeyRefusal = <S extends ListedStore>(
  here: DirectoryHere,
  store: S,
  x: ListedOf[S]
): string | null => {
  const filer = typeof x.filedBy?.publicKey === 'string' ? (x.filedBy.publicKey.toLowerCase() as Hex) : null;
  const entry = ENTRY_OF[store](here.dir.company, x);
  const s = heldStandingOf(
    here.records,
    { store, kind: store, id: x.id, digest: entry.digest, ...(store === 'proposal' ? { version: 1 } : {}) },
    filer ?? undefined
  );
  return sealedUnderAnOlderKey(here, { store, kind: store, id: x.id }, s.version ?? 1, x.keyEpoch)?.says ?? null;
};

/** A run or a proposal as the service lists it: its id, and the key its filer signed it with. */
interface ListedRecord {
  readonly id: string;
  readonly filedBy?: { readonly publicKey: string };
  readonly keyEpoch?: number;
}

/** A listed record of the kind its store names, as its entry is made from it. */
export interface ListedOf {
  readonly run: RunToFile & ListedRecord;
  readonly proposal: ProposalFiling & ListedRecord;
}
export type ListedStore = keyof ListedOf;
