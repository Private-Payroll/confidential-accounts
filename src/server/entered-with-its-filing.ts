/** What every filing route asks of the signed entries sent with a filing, and what it answers when one is refused. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { entryOfAFilingRefusal } from 'vaults-core/midnight/carried-entry.js';
import { type ManifestEntry, type ManifestEntryBody, supersededSaid } from 'vaults-core/midnight/record-manifest.js';

import type { ManifestRefusal } from '../db/company-store/manifest.js';

/** Said of a filing sent with no entry: only a page or wallet loaded before the two went together sends one. */
export const NO_ENTRY_WITH_IT =
  "it came without its entry in the company's records, which an older copy of the page or wallet does not send. Reload the page and do it again";

/** Each filing with its filer, as the entry sent with it must name it: one entry each, in the order filed. */
export type EntryOwed = (entry: ManifestEntry) => { readonly own: ManifestEntryBody; readonly filer: Hex | null };

/** The entries a request carries for the filings `owed`, one for each in order, or why they are not theirs. */
export const entriesSentWith = (
  company: string,
  given: unknown,
  owed: readonly EntryOwed[]
): { readonly entries: readonly ManifestEntry[] } | { readonly why: string } => {
  if (!Array.isArray(given) || given.length === 0) return { why: NO_ENTRY_WITH_IT };
  if (given.length !== owed.length)
    return { why: "it does not carry exactly one entry in the company's records for each thing filed" };
  for (const [i, of] of owed.entries()) {
    const entry: unknown = given[i];
    if (entry === null || typeof entry !== 'object') return { why: NO_ENTRY_WITH_IT };
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only its version is read before it is checked
    const { own, filer } = of(entry as ManifestEntry);
    const why = entryOfAFilingRefusal(company, own, filer, entry);
    if (why !== null) return { why };
  }

  return { entries: given as readonly ManifestEntry[] };
};

/** Why the store would not enter an entry, as a code and in words that say what to do; `nothing` says what was not done. */
export const notEnteredSaid = (
  { entry, why, newest }: ManifestRefusal,
  nothing: string
): { readonly refused: string; readonly error: string } => {
  const of = `the entry for version ${entry.version} of ${entry.store} record ${entry.id}`;
  switch (why) {
    case 'superseded':
      return { refused: 'superseded', error: `${supersededSaid(entry, newest)}. ${nothing}` };
    case 'rolled-back':
      return {
        refused: 'rolled-back',
        error:
          `${of} names the bytes an earlier version of it already names, and a record never goes back to older bytes. ` +
          `File it as it is now, then enter that. ${nothing}`
      };
    case 'not-newer':
      return {
        refused: 'not-a-newer-version',
        error:
          `${of} is not newer than every version the company's records name. Reload the page and file it again. ` +
          nothing
      };
  }
};
