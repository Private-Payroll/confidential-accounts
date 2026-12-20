/** The reach a sealed store reads and files through, and the judge it believes each version it reads by. */
import type { Hex } from '../../../src/core/crypto.js';
import type { RecordRead } from '../../../src/midnight/record-manifest.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import type { FiledKind } from '../../../src/midnight/seat-directory.js';
import { type CompanyView } from './company-view.js';
import { manifestFollowing, type ManifestService } from './record-entered-here.js';
import type { CompanyRecordAsked, RecordWrite, VaultRecordAsked } from './records-source.js';
import type { VaultRecordsHeld } from './vault-records-filed-together.js';

/**
 * Whether one version is believed.
 * @param filer the key whose signature over exactly this version verifies, or null
 * @param read the record as its entry in the company's records names it
 * @param newest that it is read as the record's newest version
 * @param sealedAt the company key epoch a record sealed under the company's key names
 * @returns null when it is believed, or the reason it is not
 */
export type FilingJudge = ((
  filer: Hex | null,
  kind: FiledKind,
  recordKey: string,
  read: RecordRead,
  newest?: boolean,
  sealedAt?: number
) => string | null) & {
  /** Why a record the service did not give at all is not read as absent; null when the company's records name none. */
  readonly withheld?: (read: Pick<RecordRead, 'store' | 'kind' | 'id'>) => string | null;
  /** Whether the company's records passed over this version, filed but never entered, so it is listed and never opened. */
  readonly neverEntered?: (read: Pick<RecordRead, 'store' | 'kind' | 'id'> & { readonly version: number }) => boolean;
  /**
   * Whether this version is past the last one its leaving seat keeps, so it is passed over and the version below it is
   * read as the newest.
   */
  readonly pastItsBoundary?: (filer: Hex | null, recordKey: string, version: number) => boolean;
  /** Whether a held read made again could answer `why` otherwise; a judge that says nothing never has its read made again. */
  readonly heldBehind?: (why: string) => boolean;
};

/**
 * A judge made for one read, over the directory, the chain as the person's wallet reads it and the records `asked`;
 * a record the read did not ask for is refused, never believed.
 */
export type FreshJudge = (asked?: RecordsAsked) => Promise<FilingJudge>;

/**
 * A store's reads and filings through the company's view: reads joined with the company's others, and each filing
 * sent through the view's one write, after its check that nothing moved, and entered through the view's manifest.
 */
export interface ThroughTheView {
  readonly vaultRecord: (asked: VaultRecordAsked) => Promise<unknown>;
  readonly companyRecord: (asked: CompanyRecordAsked) => Promise<unknown>;
  readonly file: (w: RecordWrite) => Promise<unknown>;
  /** The view's manifest and company, which a filing is entered through, and why this seat files nothing more. */
  readonly manifest: ManifestService;
  readonly company: string;
  readonly stops?: () => Promise<string | null>;
  /** The view's `heldAgain`: a version refused as newer than the held answer is judged once more over a fresh one. */
  readonly heldAgain?: () => Promise<boolean>;
  /** Where a step's vault filings wait to be sent as one checked batch; absent, each filing is sent when it is made. */
  readonly held?: VaultRecordsHeld;
}

/** A store's reads through a view, with no way to file through it: all a store that only reads is given. */
export type ReadsThroughTheView = Pick<ThroughTheView, 'vaultRecord' | 'companyRecord' | 'company' | 'heldAgain'>;

/** Whether `reach` can file, as well as read. */
export const filesThrough = (reach: ThroughTheView | ReadsThroughTheView): reach is ThroughTheView =>
  typeof (reach as Partial<ThroughTheView>).file === 'function';

/**
 * A store's reads and filings through whichever view `held` holds at the time, so a version told taken is read back
 * and entered through a live view; `stops` says why this seat files nothing more.
 */
export const readsJoinedIn = (
  held: {
    current(): Pick<CompanyView<unknown>, 'company' | 'records' | 'vaultRecords' | 'write' | 'manifest' | 'heldAgain'>;
  },
  stops?: () => Promise<string | null>
): ThroughTheView =>
  Object.freeze({
    vaultRecord: async (asked: VaultRecordAsked) => (await held.current().vaultRecords([asked]))[0],
    companyRecord: async (asked: CompanyRecordAsked) => (await held.current().records([asked]))[0],
    file: async (w: RecordWrite) => (await held.current().write([w]))[0],
    manifest: manifestFollowing(held),
    company: held.current().company,
    heldAgain: () => held.current().heldAgain(),
    ...(stops === undefined ? {} : { stops })
  });
