/** A seat's own directory entry filed again, once the seat that kept it from being believed is retired in the directory. */
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';

import type { EntryView } from './directory-filed-here.js';
import type { DirectoryHere } from './vault-page-doors.js';

/** This seat's own entry to file again, or null: the chain holds the seat, no device believes the entry, and another seat was
 * retired after it was filed. A new entry is refused while the directory holds its person's former seat, and stays refused. */
export const ownEntryToFileAgain = (
  here: Pick<DirectoryHere, 'dir' | 'holders'>,
  filings: readonly DirectoryFiling[],
  signingPublicKey: string
): DirectoryFiling | null => {
  const mine = signingPublicKey.toLowerCase();
  if (here.dir.seats.some((x) => x.signingKey === mine)) return null;
  const last = filings
    .filter((f) => f?.change?.kind === 'claim' && f.change.entry?.statement?.signingKey?.toLowerCase() === mine)
    .at(-1);
  if (last?.change.kind !== 'claim' || !here.holders.seats.includes(last.change.entry.statement.seat)) return null;
  return here.dir.seats.some((x) => x.retired !== null && (x.retiredAt ?? 0) > last.version)
    ? { company: last.company, version: filings.length + 1, change: last.change }
    : null;
};

/** Files this seat's own entry again where it is owed (`ownEntryToFileAgain`), as its wallet signed it; whether one was filed. */
export const ownEntryFiledAgain = async (
  view: EntryView,
  here: Pick<DirectoryHere, 'dir' | 'holders'>,
  signingPublicKey: string
): Promise<boolean> => {
  const filing = ownEntryToFileAgain(here, await view.current().filings(), signingPublicKey);
  if (filing === null) return false;
  await view.current().write([{ to: 'directory', filing }]);
  return true;
};
