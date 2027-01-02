/** Every record a company files, and the signed entry that names it in the company's record tree; pure, loaded by both ends. */
import { canonical, type Hex, HEX64, sign, signingPublicKeyOf, verify } from '../core/crypto.js';
import { PROPOSAL_ID, type ProposalFiling, proposalFilingMessage } from '../core/proposal-filing.js';
import { RUN_ID, runFilingMessage, type RunToFile } from '../core/run-filing.js';
import { accountPath } from './account-paths.js';
import {
  assertCompanyRecordKind,
  assertWireRecord,
  COMPANY_RECORD_KINDS,
  companyFilingMessage,
  digestOfBody,
  filingMessage,
  type SealedCompanyRecord,
  signCompanyFiling,
  WIRE_RECORDS,
  type WireRecord
} from './sealed-record-wire.js';
import { companyRecordKey, type DirectoryFiling, type FiledKind, vaultRecordKey } from './seat-directory.js';
import type { SealedPool } from './vault-pool.js';

const HEX128 = /^[0-9a-f]{128}$/u;
const COMPANY_RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/u;

/** The head the account holds before its first anchor: thirty-two zero bytes. */
export const EMPTY_HEAD: Hex = '00'.repeat(32);

/** The five stores a company's records are filed in. */
export const MANIFEST_STORES = ['company', 'vault', 'run', 'proposal', 'directory'] as const;
export type ManifestStore = (typeof MANIFEST_STORES)[number];

/** The one record a company's seat directory is, as its entries name it. */
export const DIRECTORY_RECORD = 'directory';

/** What one entry says: which record it names, which version, and the digest of what the record's filer signed. */
export interface ManifestEntryBody {
  readonly store: ManifestStore;
  /** The store's own kind: a company record's kind, a vault record's name, or the store's name for the other three. */
  readonly kind: string;
  /** The record's id: a company record's id, the vault for a vault record, a run's or a proposal's name, or `directory`. */
  readonly id: string;
  readonly version: number;
  /** SHA-256, lower-case hex, of the message the record's own signature covers in its store. */
  readonly digest: Hex;
}

/** A record an entry names, as its store keeps it: the digest of what its filer signed, and that filer's key. */
export interface FiledAs {
  readonly digest: Hex;
  readonly filedBy: Hex;
}

/** One entry as it is entered: signed by the seat that filed the record. */
export interface ManifestEntry extends ManifestEntryBody {
  readonly filedBy: { readonly publicKey: Hex; readonly signature: Hex };
}

/**
 * Who held the account when the anchoring seat judged its batch: the approvals needed, the signer tree's root
 * (big-endian hex), both checked by the `anchor` call, and each slot's leaf, believed only when they make that root.
 */
export interface BatchHolders {
  readonly approvals: number;
  readonly signerRoot: Hex;
  readonly signers: readonly Hex[];
}

/** The most slots the account's signer tree has: a tree of height ten. */
export const SIGNER_SLOTS = 1024;

/** Why `value` is not who held an account in the shape a header names it, or null. */
export const batchHoldersShapeRefusal = (value: unknown): string | null => {
  if (value === null || typeof value !== 'object') return 'it does not name who held the account as it was judged';
  const approvals = 'approvals' in value ? value.approvals : undefined;
  const signerRoot = 'signerRoot' in value ? value.signerRoot : undefined;
  const signers: unknown = 'signers' in value ? value.signers : undefined;
  if (typeof approvals !== 'number' || !Number.isSafeInteger(approvals) || approvals < 1)
    return 'it does not name the approvals the account required';
  if (typeof signerRoot !== 'string' || !HEX64.test(signerRoot))
    return "it does not name the root of the account's signers";
  if (
    !Array.isArray(signers) ||
    signers.length === 0 ||
    signers.length > SIGNER_SLOTS ||
    signers.some((x: unknown) => typeof x !== 'string' || !HEX64.test(x))
  )
    return "it does not name the leaf in each of the account's signer slots";
  return null;
};

/** The manifest's paths on the service, spelled once for both ends. */
export const manifestPaths = {
  /** POST entries to enter. */
  entries: (company: string) => accountPath(company, '/manifest/entries'),
  /** POST records, answered with the newest version entered for each. */
  newest: (company: string) => accountPath(company, '/manifest/newest'),
  /** GET every entry newer than its record's leaf at a root (`?root=`). */
  treePending: (company: string) => accountPath(company, '/manifest/tree/pending'),
  /** The tree's headers: GET a page after a seq (`?after=&limit=`), POST one to keep. */
  treeHeaders: (company: string) => accountPath(company, '/manifest/tree/headers'),
  /** One read's proofs against one root, in one request. */
  treeProofs: (company: string) => accountPath(company, '/manifest/tree/proofs')
};

/**
 * The most entries one request may carry. It is not the limit of a batch: a device with more to enter sends several
 * requests.
 */
export const ENTRIES_AT_ONCE = 64;

/** A company record's entry: the digest of what `signCompanyFiling` signs. */
export const companyRecordEntry = (rec: SealedCompanyRecord): ManifestEntryBody => ({
  store: 'company',
  kind: rec.kind,
  id: rec.id,
  version: rec.version,
  digest: digestOfBody(companyFilingMessage(rec))
});

/** A vault record's entry: the digest of what `signFiling` signs. */
export const vaultRecordEntry = (record: WireRecord, rec: SealedPool): ManifestEntryBody => ({
  store: 'vault',
  kind: record,
  id: rec.vault,
  version: rec.version,
  digest: digestOfBody(filingMessage(record, rec))
});

/**
 * A run's entry: the digest of what `signRunFiling` signs. A run is changed in place, so its version is the number of
 * its entries; the filer uses one more than the newest it has seen.
 */
export const runEntry = (company: string, run: RunToFile, version: number): ManifestEntryBody => ({
  store: 'run',
  kind: 'run',
  id: run.id,
  version,
  digest: digestOfBody(runFilingMessage(company, run))
});

/** A proposal's entry: the digest of what `signProposalFiling` signs. A proposal is filed once. */
export const proposalEntry = (company: string, f: ProposalFiling): ManifestEntryBody => ({
  store: 'proposal',
  kind: 'proposal',
  id: f.id,
  version: 1,
  digest: digestOfBody(proposalFilingMessage(company, f))
});

const DIRECTORY_DOMAIN = 'confidential-accounts/directory-filing/v1';

/**
 * A directory version's entry: the digest of the whole filing, including the signatures inside it, because none of
 * those is a signature of the kind a record filing has.
 */
export const directoryEntry = (filing: DirectoryFiling): ManifestEntryBody => ({
  store: 'directory',
  kind: DIRECTORY_RECORD,
  id: DIRECTORY_RECORD,
  version: filing.version,
  digest: digestOfBody(canonical({ domain: DIRECTORY_DOMAIN, filing }))
});

/**
 * The kind of record a seat's role must be allowed to file before it may anchor a batch or witness a directory version.
 * Neither of those files a record, so a proposal stands in for both: every role but a viewer's may file one.
 */
export const WITNESSED_AS: FiledKind = 'proposal';

/**
 * What a seat's role must let it file for it to enter this entry: the record's own kind, or `WITNESSED_AS`.
 * @throws SealedRecordWireRefused when the entry names a kind its store does not keep.
 */
export const filedKindOfEntry = (e: ManifestEntryBody): FiledKind =>
  e.store === 'company'
    ? assertCompanyRecordKind(e.kind)
    : e.store === 'vault'
      ? assertWireRecord(e.kind)
      : e.store === 'directory'
        ? WITNESSED_AS
        : e.store;

/**
 * Where a retired seat's last version of this record is counted, as the directory's retirement record names it.
 * @throws SealedRecordWireRefused when the entry names a kind its store does not keep.
 */
export const boundaryKeyOfEntry = (e: ManifestEntryBody): string =>
  e.store === 'vault'
    ? vaultRecordKey(e.id, assertWireRecord(e.kind))
    : e.store === 'directory'
      ? DIRECTORY_RECORD
      : companyRecordKey(e.store === 'company' ? assertCompanyRecordKind(e.kind) : e.store, e.id);

/** One record, across all five stores: what an entry's versions are counted under. */
export const recordKeyOf = (e: Pick<ManifestEntryBody, 'store' | 'kind' | 'id'>): string =>
  `${e.store}:${e.kind}:${e.id}`;

const ENTRY_DOMAIN = 'confidential-accounts/record-entry/v1';

const bodyOf = (e: ManifestEntryBody): ManifestEntryBody => ({
  store: e.store,
  kind: e.kind,
  id: e.id,
  version: e.version,
  digest: e.digest
});

/** The exact text the filer signs for an entry: the company, then the entry. */
export const manifestEntryMessage = (company: string, e: ManifestEntryBody): string =>
  canonical({ domain: ENTRY_DOMAIN, company, ...bodyOf(e) });

/** The entry, signed by the seat that filed its record. The signing secret stays on the device. */
export const signManifestEntry = (company: string, e: ManifestEntryBody, signingSecret: Hex): ManifestEntry => ({
  ...bodyOf(e),
  filedBy: {
    publicKey: signingPublicKeyOf(signingSecret),
    signature: sign(manifestEntryMessage(company, e), signingSecret)
  }
});

/** A company record signed by the seat filing it, carrying its signed entry for this version, so any seat's device can
 * enter it should the entry never reach the company's records (`carriedEntryRefusal`). */
export const signedWithItsEntry = (
  rec: SealedCompanyRecord,
  signingSecret: Hex
): SealedCompanyRecord & { readonly entry: ManifestEntry } => {
  const signed = signCompanyFiling(rec, signingSecret);
  return { ...signed, entry: signManifestEntry(signed.company, companyRecordEntry(signed), signingSecret) };
};

/**
 * Words that appear in every refusal of an entry whose record already has a later version entered. Such an entry is
 * never anchored.
 */
export const SUPERSEDED = 'was superseded';

/** Why an entry below a version already entered is never entered: superseded, in words that say what stands. */
export const supersededSaid = (e: Pick<ManifestEntryBody, 'store' | 'id' | 'version'>, newest: number): string =>
  `version ${e.version} of ${e.store} record ${e.id} ${SUPERSEDED}: version ${newest} of it is already in the company's records, ` +
  'so this version will never be anchored. Read the record again for the version that stands';

/** An entry's id: the SHA-256 of the entry and its signature, which is what a batch names. */
export const entryIdOf = (e: ManifestEntry): Hex =>
  digestOfBody(
    canonical({ ...bodyOf(e), filedBy: { publicKey: e.filedBy.publicKey, signature: e.filedBy.signature } })
  );

/** Whether `store` keeps a record of `kind` named `id`. */
const namesARecord = (store: ManifestStore, kind: string, id: string): boolean =>
  store === 'company'
    ? (COMPANY_RECORD_KINDS as readonly string[]).includes(kind) && COMPANY_RECORD_ID.test(id)
    : store === 'vault'
      ? (WIRE_RECORDS as readonly string[]).includes(kind) && HEX64.test(id)
      : store === 'run'
        ? kind === 'run' && RUN_ID.test(id)
        : store === 'proposal'
          ? kind === 'proposal' && PROPOSAL_ID.test(id)
          : kind === DIRECTORY_RECORD && id === DIRECTORY_RECORD;

/**
 * Why this is not an entry of `company`'s manifest signed by its filer, or null when it is. The caller checks in the
 * directory whose key signed it.
 */
export const manifestEntryRefusal = (company: string, value: unknown): string | null => {
  if (value === null || typeof value !== 'object') return 'it is not an entry';
  const store = MANIFEST_STORES.find((x) => 'store' in value && x === value.store);
  if (store === undefined) return 'it names no store a company files in';
  const kind = 'kind' in value ? value.kind : undefined;
  const id = 'id' in value ? value.id : undefined;
  if (typeof kind !== 'string' || typeof id !== 'string') return 'it does not name a record';
  if (!namesARecord(store, kind, id)) return `it does not name a record its store keeps`;
  const version = 'version' in value ? value.version : undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
    return 'its version is not a whole number from one';
  if (store === 'proposal' && version !== 1) return 'a proposal is filed once, so its only version is one';
  const digest = 'digest' in value ? value.digest : undefined;
  if (typeof digest !== 'string' || !HEX64.test(digest)) return 'its digest is not thirty-two bytes of lower-case hex';
  const by: unknown = 'filedBy' in value ? value.filedBy : undefined;
  const publicKey = typeof by === 'object' && by !== null && 'publicKey' in by ? by.publicKey : undefined;
  const signature = typeof by === 'object' && by !== null && 'signature' in by ? by.signature : undefined;
  if (
    typeof publicKey !== 'string' ||
    !HEX64.test(publicKey) ||
    typeof signature !== 'string' ||
    !HEX128.test(signature)
  ) {
    return 'it is not signed';
  }
  return verify(manifestEntryMessage(company, { store, kind, id, version, digest }), signature, publicKey)
    ? null
    : 'its signature does not cover exactly this entry for this company';
};

/** The company's directory as the anchor held it when a batch was anchored: the newest version anchored through that
 * batch (0 when none is), and the digest anchored for each of its versions. */
export interface DirectoryAsAnchored {
  readonly version: number;
  readonly digests: ReadonlyMap<number, Hex>;
}

/**
 * What a device may say about one version of a record it read, compared with what it holds of the record tree.
 * `never-entered` is a version the anchor passed over; `past-a-stop` is one after the point where the read stopped.
 */
export type RecordStanding =
  | 'anchored'
  | 'older-than-anchored'
  | 'not-the-anchored-bytes'
  | 'not-the-filers-entry'
  | 'not-yet-anchored'
  | 'not-entered'
  | 'past-a-stop'
  | 'never-entered';

/**
 * One version of a record as a device read it: which record, and the digest of what its filer signed. A run carries no
 * version number, so its version is that of the entry that names those bytes.
 */
export interface RecordRead {
  readonly store: ManifestStore;
  readonly kind: string;
  readonly id: string;
  readonly digest: Hex;
  readonly version?: number;
}

/** What a read holds of a record read: its standing, the version whose entry names it, and the newest version entered. */
export interface RecordStandingRead {
  readonly standing: RecordStanding;
  /** The version whose entry names the bytes read, anchored or not yet; null when none does. */
  readonly version: number | null;
  /** The newest version of the record any entry names, anchored or not yet anchored; 0 when none does. */
  readonly newest: number;
}
