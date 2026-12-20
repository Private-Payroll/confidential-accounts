/** A company record sealed to each seat and once to the company key, opened with either copy as no other record. */
import {
  canonical,
  fromHex,
  type Hex,
  newSymmetricKey,
  parseCanonical,
  seal,
  unseal,
  unwrapKey,
  wrapKey
} from '../core/crypto.js';
import { keyForThePurpose, type Purpose, type RecordsKey } from '../core/sealed-records.js';
import { recordsKeypairFrom } from './company-nonce-secret.js';
import type { SealedCompanyRecord } from './sealed-record-wire.js';
import { paddedToABucket, type PoolSigner, type WrappedPoolKey } from './vault-pool.js';

/**
 * The id the copy of a version's key for the company's key is kept under, beside each seat's copy. No seat is named by
 * it: seat ids are their leaves, written in hex, and sealing and opening both refuse a seat that uses it.
 */
export const COMPANY_WRAP_ID = '$company';

/** The seat a version is opened for and how its copies of the version's key open; the secrets stay with the caller. */
export interface ServiceOpener {
  readonly signerId: string;
  readonly keyOf: (wrapped: WrappedPoolKey['wrapped']) => Hex;
  readonly companyCopy: (epoch: number, wrapped: WrappedPoolKey['wrapped']) => Hex;
}

/** Which record a version is, as filed outside its seal and written again inside it. */
export interface SealedAs {
  readonly company: string;
  readonly kind: 'policy';
  readonly id: string;
  readonly version: number;
}

/* The pair the company's copy is wrapped to: derived from the company's key for one purpose, so it opens no other record. */
const companyWrapping = (key: RecordsKey, company: string, purpose: Purpose) =>
  recordsKeypairFrom(fromHex(keyForThePurpose(key, company, purpose)));

const LABEL = '$label';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

/**
 * Opens the company's copy of a version's key for records of `purpose`, with the company's key at `epoch` as `keyAt`
 * gives it (it throws for a key not held).
 */
export const companyCopyOpenedFor =
  (purpose: Purpose) =>
  (company: string, keyAt: (epoch: number) => Hex): ServiceOpener['companyCopy'] =>
  (epoch, wrapped) =>
    unwrapKey(wrapped, companyWrapping(keyAt(epoch), company, purpose).secret) as Hex;

/**
 * `body` sealed under a key made for this version and wrapped to each seat and once to the company's key, with the
 * record's label inside so it opens as no other; the caller refuses a seat named `COMPANY_WRAP_ID` first.
 */
export const sealedToTheSeats = (
  as: SealedAs,
  body: object,
  to: {
    readonly purpose: Purpose;
    readonly sealing: { readonly key: RecordsKey; readonly epoch: number };
    readonly seats: readonly PoolSigner[];
  }
): SealedCompanyRecord => {
  const key = newSymmetricKey();
  const label = { record: as.kind, id: as.id, company: as.company, version: as.version };
  return {
    company: as.company,
    kind: as.kind,
    id: as.id,
    version: as.version,
    keyEpoch: to.sealing.epoch,
    sealed: seal(paddedToABucket(canonical({ ...body, [LABEL]: label })), key),
    wrapped: [
      ...to.seats.map((s) => ({ signerId: s.id, wrapped: wrapKey(key, s.wrappingPublicKey) })),
      {
        signerId: COMPANY_WRAP_ID,
        wrapped: wrapKey(key, companyWrapping(to.sealing.key, as.company, to.purpose).publicKey)
      }
    ]
  };
};

/** Why a version did not open for a seat: no copy for it, no copy that opens, or a body labelled as another record. */
export type NotOpened = 'not-sealed-to-this-seat' | 'does-not-open' | 'another-record';

/**
 * The body one version holds, opened with the seat's own copy or else the company's (only when the version carries
 * exactly one), its label checked against the record and taken off; or why it did not open, with the last failure.
 */
export const openedFromTheSeats = (
  rec: SealedCompanyRecord,
  me: ServiceOpener
): { readonly body: Record<string, unknown> } | { readonly refused: NotOpened; readonly cause?: unknown } => {
  const mine = rec.wrapped.find((w) => w.signerId === me.signerId);
  const companys = rec.wrapped.filter((w) => w.signerId === COMPANY_WRAP_ID);
  const copies: (() => Hex)[] = [
    ...(mine === undefined ? [] : [() => me.keyOf(mine.wrapped)]),
    ...(companys.length !== 1 ? [] : [() => me.companyCopy(rec.keyEpoch, companys[0]!.wrapped)])
  ];
  if (copies.length === 0) return { refused: 'not-sealed-to-this-seat' };
  let failed: unknown;
  for (const copy of copies) {
    let body: unknown;
    try {
      body = parseCanonical<unknown>(unseal(rec.sealed, copy()));
    } catch (e) {
      failed = e;
      continue;
    }
    const label = isRecord(body) && isRecord(body[LABEL]) ? body[LABEL] : {};
    if (
      !isRecord(body) ||
      label['record'] !== rec.kind ||
      label['id'] !== rec.id ||
      label['company'] !== rec.company ||
      label['version'] !== rec.version
    )
      return { refused: 'another-record' };
    const { [LABEL]: _label, ...rest } = body;
    return { body: rest };
  }
  return { refused: 'does-not-open', cause: failed };
};
