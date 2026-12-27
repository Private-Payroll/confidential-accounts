/**
 * A filing its store kept and the company's records never named, its entry lost between the two: whose it is, and
 * whether the seat that filed it may enter it again.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { recordKeyOf, type RecordRead } from 'vaults-core/midnight/record-manifest.js';
import { heldStandingOf, type RecordsHeld } from 'vaults-core/midnight/records-held.js';
import type { FiledKind } from 'vaults-core/midnight/seat-directory.js';

import { enteredOnThisPage } from './record-entered-here.js';
import { filingRefusalNow, pastItsBoundaryHere } from './record-refused-here.js';
import type { RecordsKeyAttested } from './records-keys-attested.js';
import type { DirectoryHere } from './vault-page-doors.js';

/** Whether no entry names this version and the records, read to the chain's head, name none as new. */
const namedNowhere = (held: RecordsHeld, read: RecordRead, filer: Hex): boolean => {
  const s = heldStandingOf(held, read, filer);
  return s.standing === 'not-entered' && read.version !== undefined && s.newest < read.version;
};

/**
 * Whether a version is this seat's own filing the company's records never named; `filer` is the key its signature
 * verifies under. False too where this page entered that version or a newer one, which the service is then hiding.
 */
export const ownFilingNeverEntered = (
  held: RecordsHeld,
  company: string,
  read: RecordRead,
  filer: Hex | null,
  own: string | null
): boolean => {
  if (filer === null || own === null || filer.toLowerCase() !== own.toLowerCase()) return false;
  const key = recordKeyOf(read);
  const enteredHere = enteredOnThisPage(company).some(
    (e) =>
      recordKeyOf(e) === key &&
      (e.version > (read.version ?? 0) || (e.version === read.version && e.digest !== read.digest))
  );
  return !enteredHere && namedNowhere(held, read, filer);
};

/** Why the seat that signed a version may no longer file it: past its boundary, retired, or its role not filing it; null when it may. */
export const mayNoLongerFile = (
  here: DirectoryHere,
  filer: Hex,
  kind: FiledKind,
  recordKey: string,
  version: number
): string | null =>
  (pastItsBoundaryHere(here, filer, recordKey, version) ?? filingRefusalNow(here, filer, kind, recordKey))?.says ??
  null;

/** The signer who files with `filer`, as people are told of them: `name`, or by the seat the directory holds, or `otherwise`. */
export const signerSaid = (
  here: DirectoryHere,
  filer: Hex,
  name: string | null | undefined,
  otherwise: string
): string => {
  const seat = here.dir.seats.find((x) => x.signingKey.toLowerCase() === filer.toLowerCase())?.seat;
  return name ?? (seat === undefined ? otherwise : `the signer whose seat ends in ${seat.slice(-6)}`);
};

/**
 * `ownFilingNeverEntered` for a seat that may still file the record. Never before the company's first anchor, which
 * holds the records it was founded with.
 */
export const mayEnterItsOwnHere = (
  here: DirectoryHere,
  own: Hex,
  filer: Hex | null,
  kind: FiledKind,
  recordKey: string,
  read: RecordRead
): boolean =>
  filer !== null &&
  here.records.reached.seq >= 0 &&
  mayNoLongerFile(here, filer, kind, recordKey, read.version ?? 1) === null &&
  ownFilingNeverEntered(here.records, here.dir.company, read, filer, own);

/** For a version no entry names, which signer filed it and what they do to enter it; null for any other version. */
export const unenteredSaidIn =
  (here: DirectoryHere, attested: () => Promise<readonly RecordsKeyAttested[]>) =>
  async (filer: Hex | null, kind: FiledKind, recordKey: string, read: RecordRead): Promise<string | null> => {
    if (filer === null || !namedNowhere(here.records, read, filer)) return null;
    if (mayNoLongerFile(here, filer, kind, recordKey, read.version ?? 1) !== null) return null;
    const key = filer.toLowerCase();
    const name = (await attested()).find((a) => a.signer?.signingPublicKey.toLowerCase() === key)?.signer?.name;
    const who = signerSaid(here, filer, name, 'the signer who filed it');
    return (
      `${who} filed it and its entry in the company's records was never kept. It is entered the next time ${who} acts ` +
      'for the company in their own wallet, and nobody else can enter it'
    );
  };
