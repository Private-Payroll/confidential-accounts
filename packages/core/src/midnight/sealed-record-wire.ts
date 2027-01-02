/* How a vault's and a company's sealed records cross between the page and the store: which record, which version, the
 * exact bytes and their digest, and who filed it, each checked by whichever end reads it; nothing here opens a record. */
import { sha256 } from '@noble/hashes/sha2.js';

import { HEX64, HEX64 as VAULT, type Sealed } from '../core/crypto.js';
import { canonical, type Hex, sign, signingPublicKeyOf, toHex, utf8, verify } from '../core/crypto.js';
import { RefusedBecause } from '../core/refused-because.js';
import type { Purpose } from '../core/sealed-records.js';
import { accountPath } from './account-paths.js';
import type { ManifestEntry } from './record-manifest.js';
import {
  type FiledPoolVersion,
  type PassedOverVersion,
  type SealedPool,
  type SealedPoolStore,
  type SealedRecordKind,
  whyThisIsNotASealedPool,
  type WrappedPoolKey
} from './vault-pool.js';

export type WireRecord = SealedRecordKind;
export const WIRE_RECORDS: readonly WireRecord[] = ['pool', 'deposit-journal', 'payment-journal', 'nonce-secret'];

/* A company's own records: policy is its ceilings, spending-policy one vault's for one currency, vault-info a vault's name,
 * transfer a one-off payment, vendor a vendor-list entry (never a person), grants its read grants. */
export const COMPANY_RECORD_KINDS = [
  'state',
  'roster',
  'policy',
  'person',
  'run',
  'proposal',
  'offer',
  'spending-policy',
  'vault-info',
  'transfer',
  'vendor',
  'grants'
] as const;
export type CompanyRecordKind = (typeof COMPANY_RECORD_KINDS)[number];

/* The kinds sealed under one of the company's own keys, and which one (`state`: its epoch's company key), with no key
 * for each reader. Every other kind has a fresh key wrapped to each reader. */
export const PURPOSE_OF_KIND = Object.freeze({
  person: 'people',
  roster: 'roster',
  'vault-info': 'vaults',
  transfer: 'one-offs',
  vendor: 'vendors'
} as const satisfies Partial<Record<CompanyRecordKind, Purpose>>);
export const SEALED_UNDER_PURPOSE: Readonly<Partial<Record<CompanyRecordKind, Purpose | 'viewing'>>> = Object.freeze({
  ...PURPOSE_OF_KIND,
  state: 'viewing'
});

/** Where a person on a company's payroll stands. */
export const PERSON_STANDINGS = ['active', 'pending', 'leaver'] as const;
export type PersonStanding = (typeof PERSON_STANDINGS)[number];

/*
 * The one thing a person record says in plain text beside its seal, covered by the filer's signature: where the person
 * stands. Their payslip key stays inside the seal, because with it the service could tell whose each payslip is.
 */
export interface PersonFacts {
  readonly status: PersonStanding;
}

/** One filed version, as it crosses the wire. */
export interface WireVersion {
  readonly record: WireRecord;
  readonly version: number;
  /** SHA-256 of `body`, lower-case hex. */
  readonly digest: string;
  /** The sealed record, exactly as `JSON.stringify` wrote it. */
  readonly body: string;
}

/** Thrown for any message that is not what it says it is. The reason is in the message. */
export class SealedRecordWireRefused extends RefusedBecause {
  constructor(readonly why: string) {
    super(`a sealed record on the wire was refused: ${why}.`, 'Nothing was filed or read from it.');
    this.name = 'SealedRecordWireRefused';
  }
}

export const digestOfBody = (body: string): string => toHex(sha256(utf8(body)));

export const assertWireRecord = (record: unknown): WireRecord => {
  const known = WIRE_RECORDS.find((r) => r === record);
  if (known === undefined) {
    throw new SealedRecordWireRefused(`${JSON.stringify(record)} is not a record a vault keeps`);
  }
  return known;
};

export const assertWireVault = (vault: unknown): string => {
  if (typeof vault !== 'string' || !VAULT.test(vault)) {
    throw new SealedRecordWireRefused(
      'the vault is not named as 64 lower-case hex characters (the address is not repeated here)'
    );
  }
  return vault;
};

export const assertWireVersionNumber = (version: unknown): number => {
  const n = typeof version === 'string' && /^[1-9][0-9]{0,15}$/u.test(version) ? Number(version) : version;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) {
    throw new SealedRecordWireRefused(`${JSON.stringify(version)} is not a version`);
  }
  return n;
};

/** A filed record, made ready to cross. */
export const toWire = (record: WireRecord, sealed: SealedPool): WireVersion => {
  const body = JSON.stringify(sealed);
  return { record, version: sealed.version, digest: digestOfBody(body), body };
};

/**
 * The body a message carries, its digest and the record in it. Refused unless the digest matches the body and the body
 * is JSON in the one form a record is written in.
 */
function carried(message: object): { readonly body: string; readonly digest: string; readonly parsed: unknown } {
  const body = 'body' in message ? message.body : undefined;
  if (typeof body !== 'string') throw new SealedRecordWireRefused('it carries no body');
  const digest = 'digest' in message ? message.digest : undefined;
  if (typeof digest !== 'string' || digest !== digestOfBody(body)) {
    throw new SealedRecordWireRefused('its body does not match the digest it carries');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new SealedRecordWireRefused('its body is not JSON');
  }
  if (JSON.stringify(parsed) !== body) {
    throw new SealedRecordWireRefused(
      'its body is not written the one way a record is written, so its digest is not the digest of what would be filed'
    );
  }
  return { body, digest, parsed };
}

/** Refused unless `parsed` has the shape a store files as this vault's pool (`whyThisIsNotASealedPool`). */
function assertSealedPool(parsed: unknown, vault: string): asserts parsed is SealedPool {
  const why = whyThisIsNotASealedPool(parsed, vault);
  if (why !== null) throw new SealedRecordWireRefused(why);
}

/* Checks a version that arrived against what the receiver expects, and gives the sealed record inside it.
 * `expect.version` is the one the path names or the receiver asked for, left out only where any version will do. */
export const fromWire = (
  message: unknown,
  expect: { readonly vault: string; readonly record: WireRecord; readonly version?: number }
): { readonly wire: WireVersion; readonly sealed: SealedPool } => {
  if (message === null || typeof message !== 'object')
    throw new SealedRecordWireRefused('the message is not an object');
  const record = assertWireRecord('record' in message ? message.record : undefined);
  if (record !== expect.record) {
    throw new SealedRecordWireRefused(`it says it is the ${record}, and the ${expect.record} was expected`);
  }
  const version = assertWireVersionNumber('version' in message ? message.version : undefined);
  if (expect.version !== undefined && version !== expect.version) {
    throw new SealedRecordWireRefused(`it says it is version ${version}, and version ${expect.version} was expected`);
  }
  const { body, digest, parsed } = carried(message);
  assertSealedPool(parsed, expect.vault);
  if (parsed.version !== version) {
    throw new SealedRecordWireRefused(
      `it says it is version ${version} and the record inside it says ${JSON.stringify(parsed.version)}`
    );
  }
  return { wire: { record, version, digest, body }, sealed: parsed };
};

/** The paths, spelled once. */
export const wirePaths = {
  newest: (company: string, vault: string, record: WireRecord) =>
    accountPath(company, `/vaults/${vault}/records/${record}`),
  versions: (company: string, vault: string, record: WireRecord) =>
    accountPath(company, `/vaults/${vault}/records/${record}/versions`),
  one: (company: string, vault: string, record: WireRecord, version: number) =>
    accountPath(company, `/vaults/${vault}/records/${record}/${version}`)
};

/** What a store refused a filing for, in words both ends share. */
export type WireRefusal =
  | { readonly refused: 'version-already-filed'; readonly record: WireRecord; readonly version: number }
  | {
      readonly refused: 'not-the-next-version';
      readonly record: WireRecord;
      readonly version: number;
      readonly why: string;
    }
  | { readonly refused: 'not-filed'; readonly record: WireRecord; readonly version: number; readonly why: string };

/** What the store says once a version is filed. */
export interface WireFiled {
  readonly filed: true;
  readonly record: WireRecord;
  readonly version: number;
  readonly digest: string;
}

/* Who filed a record. */

const FILING_DOMAIN = 'confidential-accounts/sealed-filing/v1';

/** The exact text a filer signs: the record without its signature, and what it is filed as. */
export const filingMessage = (record: WireRecord, rec: SealedPool): string =>
  canonical({
    domain: FILING_DOMAIN,
    record,
    vault: rec.vault,
    version: rec.version,
    sealed: rec.sealed,
    wrapped: rec.wrapped
  });

/** The record, signed by the signer filing it: the record carries the public half and the signature, never the secret. */
export const signFiling = (record: WireRecord, rec: SealedPool, signingSecret: Hex): SealedPool => {
  const { filedBy: _replaced, ...unsigned } = rec;
  return {
    ...unsigned,
    filedBy: {
      publicKey: signingPublicKeyOf(signingSecret),
      signature: sign(filingMessage(record, unsigned), signingSecret)
    }
  };
};

/**
 * The signing key that filed this record as this kind. Null when nobody signed it, or when the signature does not cover
 * exactly this record, kind, vault and version.
 */
export const verifiedFiler = (record: WireRecord, rec: SealedPool): Hex | null => {
  const f = rec.filedBy;
  if (!f || typeof f.publicKey !== 'string' || typeof f.signature !== 'string') return null;
  const { filedBy: _signature, ...unsigned } = rec;
  return verify(filingMessage(record, unsigned), f.signature, f.publicKey) ? f.publicKey : null;
};

/* A company's own records. */

/** One version of one of a company's own records, as filed: sealed on the device as a vault's records are, and signed
 * by its seat over the company, kind, id, version, key epoch and bytes; the server reads only those labels. */
export interface SealedCompanyRecord {
  company: string;
  kind: CompanyRecordKind;
  id: string;
  version: number;
  /** The company key's epoch the record is sealed under. */
  keyEpoch: number;
  sealed: Sealed;
  /** One wrap per reader; none for a kind sealed under a purpose key (`SEALED_UNDER_PURPOSE`). */
  wrapped: WrappedPoolKey[];
  /** A person record's plain facts (`PersonFacts`); absent on every other kind. */
  facts?: PersonFacts;
  filedBy?: { publicKey: Hex; signature: Hex };
  /**
   * The filer's own signed entry for this version. The record's signature does not cover it. It is carried so that any
   * seat's device can enter a version whose entry never reached the records (`carriedEntryRefusal`).
   */
  entry?: ManifestEntry;
}

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export const assertCompanyRecordKind = (kind: unknown): CompanyRecordKind => {
  const known = COMPANY_RECORD_KINDS.find((k) => k === kind);
  if (known === undefined) {
    throw new SealedRecordWireRefused(`${JSON.stringify(kind)} is not a record a company keeps`);
  }
  return known;
};

export const assertCompanyRecordId = (id: unknown): string => {
  if (typeof id !== 'string' || !RECORD_ID.test(id)) {
    throw new SealedRecordWireRefused('the record is not named as 1 to 64 letters, digits, - or _');
  }
  return id;
};

/** Why `parsed` is not a sealed company record for this company, kind and id, or null when it is one. */
export const whyThisIsNotACompanyRecord = (
  parsed: unknown,
  expect: { readonly company: string; readonly kind: CompanyRecordKind; readonly id: string }
): string | null => {
  if (parsed === null || typeof parsed !== 'object') return 'it is not a record';
  if (
    !('company' in parsed) ||
    parsed.company !== expect.company ||
    !('kind' in parsed) ||
    parsed.kind !== expect.kind ||
    !('id' in parsed) ||
    parsed.id !== expect.id
  ) {
    return 'it is a record for another company, kind or id than the one it is filed as';
  }
  const version = 'version' in parsed ? parsed.version : undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
    return 'its version is not a whole number';
  const keyEpoch = 'keyEpoch' in parsed ? parsed.keyEpoch : undefined;
  if (typeof keyEpoch !== 'number' || !Number.isSafeInteger(keyEpoch) || keyEpoch < 0) return 'it names no key epoch';
  const wrapped = 'wrapped' in parsed ? parsed.wrapped : undefined;
  if (SEALED_UNDER_PURPOSE[expect.kind] !== undefined) {
    if (!Array.isArray(wrapped) || wrapped.length !== 0) {
      return `a ${expect.kind} record is sealed under the company's ${SEALED_UNDER_PURPOSE[expect.kind]} key and carries no wrapped keys`;
    }
  } else if (!Array.isArray(wrapped) || wrapped.length === 0)
    return 'it carries no wrapped keys, so nobody could open it';
  const sealed = 'sealed' in parsed ? parsed.sealed : undefined;
  if (sealed === null || typeof sealed !== 'object') return 'it carries no sealed payload';
  const facts = 'facts' in parsed ? parsed.facts : undefined;
  if (expect.kind === 'person') {
    if (
      facts === null ||
      typeof facts !== 'object' ||
      Object.keys(facts).join(',') !== 'status' ||
      !('status' in facts) ||
      !(PERSON_STANDINGS as readonly unknown[]).includes(facts.status)
    ) {
      return 'a person record says where the person stands and nothing else beside its seal, and this one does not say exactly that';
    }
  } else if (facts !== undefined) return `a ${expect.kind} record carries no plain facts`;
  const filedBy = 'filedBy' in parsed ? parsed.filedBy : undefined;
  if (filedBy !== undefined) {
    if (
      filedBy === null ||
      typeof filedBy !== 'object' ||
      !('publicKey' in filedBy) ||
      typeof filedBy.publicKey !== 'string' ||
      !HEX64.test(filedBy.publicKey) ||
      !('signature' in filedBy) ||
      typeof filedBy.signature !== 'string' ||
      !/^[0-9a-f]{128}$/u.test(filedBy.signature)
    ) {
      return 'it says who filed it in a form that is not a signing key and a signature';
    }
  }
  const entry = 'entry' in parsed ? parsed.entry : undefined;
  if (entry !== undefined && (entry === null || typeof entry !== 'object'))
    return "it carries an entry in the company's records that is not one";
  return null;
};

/** Refused unless `parsed` is a sealed company record for this company, kind and id (`whyThisIsNotACompanyRecord`). */
function assertCompanyRecord(
  parsed: unknown,
  expect: { readonly company: string; readonly kind: CompanyRecordKind; readonly id: string }
): asserts parsed is SealedCompanyRecord {
  const why = whyThisIsNotACompanyRecord(parsed, expect);
  if (why !== null) throw new SealedRecordWireRefused(why);
}

/**
 * Gives `parsed` as a sealed company record for this company, kind and id, or says why it is not one. The check runs
 * once.
 */
export const companyRecordOr = (
  parsed: unknown,
  expect: { readonly company: string; readonly kind: CompanyRecordKind; readonly id: string }
): { readonly record: SealedCompanyRecord } | { readonly why: string } => {
  try {
    assertCompanyRecord(parsed, expect);
    return { record: parsed };
  } catch (e) {
    if (e instanceof SealedRecordWireRefused) return { why: e.why };
    throw e;
  }
};

const COMPANY_FILING_DOMAIN = 'confidential-accounts/company-filing/v1';

/** The exact text a filer signs for a company record: everything but the signature and the entry it carries. */
export const companyFilingMessage = (rec: SealedCompanyRecord): string => {
  const { filedBy: _signature, entry: _carried, ...unsigned } = rec;
  return canonical({ domain: COMPANY_FILING_DOMAIN, ...unsigned });
};

/**
 * The record, signed by the seat that files it, with no entry. An entry left from an earlier version is removed,
 * because it names other bytes. The signing secret stays on the device.
 */
export const signCompanyFiling = (rec: SealedCompanyRecord, signingSecret: Hex): SealedCompanyRecord => {
  const { filedBy: _replaced, entry: _earlier, ...unsigned } = rec;
  return {
    ...unsigned,
    filedBy: {
      publicKey: signingPublicKeyOf(signingSecret),
      signature: sign(companyFilingMessage(unsigned), signingSecret)
    }
  };
};

/** The signing key that filed this company record, or `null` for none or one that does not cover exactly it. */
export const verifiedCompanyFiler = (rec: SealedCompanyRecord): Hex | null => {
  const f = rec.filedBy;
  if (!f || typeof f.publicKey !== 'string' || typeof f.signature !== 'string') return null;
  return verify(companyFilingMessage(rec), f.signature, f.publicKey) ? f.publicKey : null;
};

/** One filed company record version, as it crosses the wire. */
export interface CompanyWireVersion {
  readonly kind: CompanyRecordKind;
  readonly id: string;
  readonly version: number;
  readonly digest: string;
  readonly body: string;
}

export const toCompanyWire = (rec: SealedCompanyRecord): CompanyWireVersion => {
  const body = JSON.stringify(rec);
  return { kind: rec.kind, id: rec.id, version: rec.version, digest: digestOfBody(body), body };
};

/** A company record version that arrived, checked against what the receiver expects. */
export const fromCompanyWire = (
  message: unknown,
  expect: { readonly company: string; readonly kind: CompanyRecordKind; readonly id: string; readonly version?: number }
): { readonly wire: CompanyWireVersion; readonly sealed: SealedCompanyRecord } => {
  if (message === null || typeof message !== 'object')
    throw new SealedRecordWireRefused('the message is not an object');
  if (
    assertCompanyRecordKind('kind' in message ? message.kind : undefined) !== expect.kind ||
    assertCompanyRecordId('id' in message ? message.id : undefined) !== expect.id
  ) {
    throw new SealedRecordWireRefused('it says it is another record than the one expected');
  }
  const version = assertWireVersionNumber('version' in message ? message.version : undefined);
  if (expect.version !== undefined && version !== expect.version) {
    throw new SealedRecordWireRefused(`it says it is version ${version}, and version ${expect.version} was expected`);
  }
  const { body, digest, parsed } = carried(message);
  assertCompanyRecord(parsed, expect);
  if (parsed.version !== version) {
    throw new SealedRecordWireRefused('the version it says and the version inside it are not the same');
  }
  return { wire: { kind: expect.kind, id: expect.id, version, digest, body }, sealed: parsed };
};

/** The company record paths, spelled once. */
export const companyWirePaths = {
  newest: (company: string, kind: CompanyRecordKind, id: string) => accountPath(company, `/records/${kind}/${id}`),
  versions: (company: string, kind: CompanyRecordKind, id: string) =>
    accountPath(company, `/records/${kind}/${id}/versions`),
  one: (company: string, kind: CompanyRecordKind, id: string, version: number) =>
    accountPath(company, `/records/${kind}/${id}/${version}`)
};

/** One record a list read names: its kind, its id, and whether every version is asked for or only the newest. */
export interface CompanyRecordAsked {
  readonly kind: CompanyRecordKind;
  readonly id: string;
  readonly every: boolean;
}

/** One vault record a list read names: the vault, the record, and whether every version is asked for or only the newest. */
export interface VaultRecordAsked {
  readonly vault: string;
  readonly record: WireRecord;
  readonly every: boolean;
}

/** The versions of one vault record a read answers, each filed or passed over. */
export type FiledVaultVersions = readonly (FiledPoolVersion | PassedOverVersion)[];

/** One company's vault records: each record's store, and many records read in one read of the company. */
export interface VaultRecordsUnder {
  of(record: WireRecord): SealedPoolStore;
  /**
   * Files the next version and its filer's entries in one write, or keeps neither. Filing the newest version again
   * unchanged is answered as filed.
   */
  file(record: WireRecord, vault: string, rec: SealedPool, entries: readonly ManifestEntry[]): Promise<void>;
  /** Each record asked, in order, from one read of the company: its newest version alone (none if never filed), or every version. */
  readEach(asked: readonly VaultRecordAsked[]): Promise<readonly FiledVaultVersions[]>;
}

/** One company's records, as the check that scoped them allows: every read and filing is in that company alone. */
export interface CompanyRecordsUnder {
  get(kind: CompanyRecordKind, id: string): Promise<SealedCompanyRecord | null>;
  versions(kind: CompanyRecordKind, id: string): Promise<readonly SealedCompanyRecord[]>;
  /** Each record asked, in order, from one read of the company: its newest version alone (none if never filed), or every version. */
  readEach(asked: readonly CompanyRecordAsked[]): Promise<readonly (readonly SealedCompanyRecord[])[]>;
  at(kind: CompanyRecordKind, id: string, version: number): Promise<SealedCompanyRecord | null>;
  /** The newest version of every person the company holds. */
  peopleOf(): Promise<readonly SealedCompanyRecord[]>;
  /** Files the next version, or throws `VaultPoolVersionAlreadyFiled` for a taken one and refuses a gap. */
  put(rec: SealedCompanyRecord): Promise<void>;
}
