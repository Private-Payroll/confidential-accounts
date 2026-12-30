/** What becomes of a filing of this page's own when the records take another in its place, and what the person is told of it. */
import { entryIdOf, type ManifestEntry, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import { newestAnchored } from 'vaults-core/midnight/records-held.js';

import { enteredHereByNumber, enteredOnThisPage, letGoOfEntered, numberOf } from './record-entered-here.js';
import type { ReadHere } from './records-as-anchored.js';

/* Per company, by record, each newest filing of this page's own that did not come to stand, until the person is told. */
const displaced = new Map<string, Map<string, ManifestEntry>>();

const displacedOf = (company: string): Map<string, ManifestEntry> =>
  displaced.get(company) ?? displaced.set(company, new Map()).get(company)!;

/** The filings of this page's own that another took the place of since this was last asked: each is given once. */
export const displacedToTell = (company: string): readonly ManifestEntry[] => {
  const all = [...(displaced.get(company)?.values() ?? [])];
  displaced.delete(company);
  return all;
};

/**
 * Whether a version above `e`, this page's newest of its record, is by the same seat's key: one made on another device, or
 * an older one brought out now. A directory entry is signed by whoever witnesses it, so it says nothing of who filed it.
 */
const ownStandsOver = ({ records }: ReadHere, e: ManifestEntry): boolean => {
  const key = recordKeyOf(e);
  const above = [
    ...(records.history.get(key) ?? []),
    ...records.notYetAnchored
      .filter((x) => recordKeyOf(x) === key)
      .map((x) => ({ version: x.version, filedBy: x.filedBy.publicKey }))
  ];
  const mine = e.filedBy.publicKey.toLowerCase();
  return e.store !== 'directory' && above.some((x) => x.version > e.version && x.filedBy.toLowerCase() === mine);
};

/**
 * Settles every filing of this page's own against a read made to anchor: what the records hold is let go of, and the newest
 * of a record that never will be is noted for the person. `behind`: those the service says a newer version superseded.
 */
export const ownFilingsSettled = (company: string, read: ReadHere, behind: readonly ManifestEntry[]): void => {
  const { records, pending } = read;
  const superseded = new Set(behind.map(entryIdOf));
  const waiting = new Set(records.notYetAnchored.map(entryIdOf));
  const reached = (e: ManifestEntry) => newestAnchored(records, e) >= e.version;
  /* Listed and not taken: its seat may no longer file it. Not listed: only one superseded is given up here. */
  const gone = (e: ManifestEntry) =>
    !waiting.has(entryIdOf(e)) && (pending.has(entryIdOf(e)) || superseded.has(entryIdOf(e)));
  const newest = new Map<string, ManifestEntry>();
  for (const e of enteredOnThisPage(company))
    if (e.version >= (newest.get(recordKeyOf(e))?.version ?? 0)) newest.set(recordKeyOf(e), e);
  for (const [key, e] of newest) {
    const stands = (records.history.get(key) ?? []).some((v) => v.version === e.version && v.digest === e.digest);
    if ((reached(e) ? !stands : gone(e)) || ownStandsOver(read, e)) displacedOf(company).set(key, e);
    else displaced.get(company)?.delete(key);
  }
  letGoOfEntered(company, (e) => reached(e) || gone(e));
};

const LOOK_AGAIN =
  'Nothing was sent. Do not count on that change: look at what is recorded now, then make it again if you still want it';

/** The filings of this page's own that a read made to anchor does not list, though no version so new is recorded. */
export const ownLeftOut = (company: string, read: ReadHere): readonly ManifestEntry[] =>
  enteredOnThisPage(company).filter(
    (e) => !read.pending.has(entryIdOf(e)) && newestAnchored(read.records, e) < e.version
  );

/** Notes each filing in `left` for the person, and gives what is said where the service leaves them out. */
export const ownLeftOutNoted = (company: string, left: readonly ManifestEntry[], how: string): string => {
  for (const e of left) displacedOf(company).set(recordKeyOf(e), e);
  return `${how}. ${LOOK_AGAIN}`;
};

/**
 * Why this device does not anchor while other bytes wait at a number this page filed itself, noting for the person what was
 * left out; null when none do. A later filing of the page's own clears it, and two devices may honestly sign a run's number.
 */
export const ownNumberTakenNoted = (company: string, read: ReadHere): string | null => {
  const own = enteredHereByNumber(company);
  const toCome = read.records.notYetAnchored;
  const filedOver = (e: ManifestEntry) =>
    toCome.some(
      (x) => recordKeyOf(x) === recordKeyOf(e) && x.version > e.version && own.get(numberOf(x))?.digest === x.digest
    );
  const taken = toCome.find((e) => {
    const mine = own.get(numberOf(e));
    return mine !== undefined && mine.digest !== e.digest && e.store !== 'run' && !filedOver(e);
  });
  if (taken === undefined) return null;
  return ownLeftOutNoted(
    company,
    /* The one whose number is taken is among them: this page's own is never passed over for another while it is listed. */
    ownLeftOut(company, read),
    `the service gives other bytes at version ${taken.version} of ${taken.store} record ${taken.id}, which this device filed ` +
      'itself, and leaves the one this device filed out'
  );
};
