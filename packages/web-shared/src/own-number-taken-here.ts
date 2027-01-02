/**
 * Notes when the company's records take another filing in place of one this page made, so that the person can be told.
 */
import { entryIdOf, type ManifestEntry, recordKeyOf } from 'vaults-core/midnight/record-manifest.js';
import { newestAnchored } from 'vaults-core/midnight/records-held.js';

import { enteredHereByNumber, enteredOnThisPage, letGoOfEntered, numberOf } from './record-entered-here.js';
import type { ReadHere } from './records-as-anchored.js';

/*
 * For each company and record, the newest filing of this page that was not the one recorded, kept until the person is
 * told.
 */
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
 * Whether the same seat also signed a version above `e`, this page's newest of its record: on another device, or an old
 * one brought out now. Directory entries do not count, as whoever witnesses one signs it, not its filer.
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
 * Settles this page's filings against what was read for the anchor: drops one the records hold, and notes the newest of
 * a record that will never be recorded. `behind`: those the service says were replaced.
 */
export const ownFilingsSettled = (company: string, read: ReadHere, behind: readonly ManifestEntry[]): void => {
  const { records, pending } = read;
  const superseded = new Set(behind.map(entryIdOf));
  const waiting = new Set(records.notYetAnchored.map(entryIdOf));
  const reached = (e: ManifestEntry) => newestAnchored(records, e) >= e.version;
  /*
   * A filing the service lists and this read did not accept: its seat may no longer file it. A filing not listed is
   * given up here only when the service said it was replaced.
   */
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
 * Why this device does not anchor: the service gives other bytes at a number this page filed, or null. What was left
 * out is noted until this page files later. Not for runs, where two devices may honestly sign one number.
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
    /*
     * The filing whose number was taken is always in this list, because a read never passes over this page's own filing
     * while the service lists it.
     */
    ownLeftOut(company, read),
    `the service gives other bytes at version ${taken.version} of ${taken.store} record ${taken.id}, which this device filed ` +
      'itself, and leaves the one this device filed out'
  );
};
