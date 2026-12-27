/**
 * The signed entry a filing travels with: whether it is the filing's own, checked on the filing's bytes and signatures
 * and never on the service's word, so the service keeps both or neither and any seat's device can enter a company record.
 */
import type { Hex } from '../core/crypto.js';
import { companyRecordEntry, type ManifestEntryBody, manifestEntryRefusal } from './record-manifest.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from './sealed-record-wire.js';

/**
 * Why `entry` is not the one `filer` signed for the filing `own` names, in the words after "it" or "this record", or
 * null when it is that seat's signature, for this company, over exactly that version and those bytes.
 */
export const entryOfAFilingRefusal = (
  company: string,
  own: ManifestEntryBody,
  filer: Hex | null,
  entry: unknown
): string | null => {
  if (entry === undefined || entry === null) return "it carries no entry in the company's records";
  const why = manifestEntryRefusal(company, entry);
  if (why !== null) return `the entry it carries is not one: ${why}`;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- `manifestEntryRefusal` found nothing
  const e = entry as ManifestEntryBody & { readonly filedBy: { readonly publicKey: Hex } };
  if (
    e.store !== own.store ||
    e.kind !== own.kind ||
    e.id !== own.id ||
    e.version !== own.version ||
    e.digest !== own.digest
  )
    return 'the entry it carries names another record, another version or other bytes';
  return filer === null || e.filedBy.publicKey.toLowerCase() !== filer.toLowerCase()
    ? 'the entry it carries is not signed by the seat that filed it'
    : null;
};

/** `entryOfAFilingRefusal` for a company record, which carries its entry inside it, outside what its signature covers. */
export const carriedEntryRefusal = (rec: SealedCompanyRecord): string | null =>
  entryOfAFilingRefusal(rec.company, companyRecordEntry(rec), verifiedCompanyFiler(rec), rec.entry);
