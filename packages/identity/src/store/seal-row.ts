/** How one private row is sealed and opened, and the two keys a wallet's own rows are sealed under. */
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import { type Identity, Purposes } from '../keys/derivation.js';
import { StorageError } from './database.js';

declare const recordsBrand: unique symbol;
declare const savedStateBrand: unique symbol;

/** Seals a wallet's records, and names their rows. */
export type RecordsKey = Uint8Array & { readonly [recordsBrand]: true };
/** Seals a wallet's saved states and opens nothing else, so it can be handed to code that is given nothing more. */
export type SavedStateKey = Uint8Array & { readonly [savedStateBrand]: true };

const KEY_BYTES = 32;
export const IV_BYTES = 12;

/* Changing a label leaves every row sealed under it unopenable. */
const RECORDS = 'midnight-identity/store/records/v1';
const SAVED_STATE = 'midnight-identity/store/saved-state/v1';
const SAVED_FILE = 'midnight-identity/store/saved-file/v1';
const ROW_NAMES = 'midnight-identity/store/row-names/v1';

const labelled = (parent: Uint8Array, label: string): Uint8Array =>
  hkdf(sha256, parent, undefined, utf8ToBytes(label), KEY_BYTES);

/** The key this wallet's records are sealed under, made from its root and never stored. */
export const recordsKeyOf = (identity: Identity): RecordsKey =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the brand exists only in the types, and this is where it is given
  labelled(identity.authority(Purposes.Profile, 0), RECORDS) as RecordsKey;

/** The key this wallet's saved states are sealed under, made from its root and never stored. */
export const savedStateKeyOf = (identity: Identity): SavedStateKey =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the brand exists only in the types, and this is where it is given
  labelled(identity.authority(Purposes.Profile, 0), SAVED_STATE) as SavedStateKey;

/** The key a file of this wallet's records is sealed under, made from its root and never stored. */
export const savedFileKeyOf = (identity: Identity): Uint8Array =>
  labelled(identity.authority(Purposes.Profile, 0), SAVED_FILE);

/**
 * The name a sealed row is kept under: one digest for each part, made from that part and all the parts before it. Rows
 * that begin alike can still be found together, and nothing is named in the clear.
 */
export function sealedName(key: RecordsKey, kind: string, parts: readonly string[]): readonly string[] {
  const names = labelled(key, ROW_NAMES);
  return parts.map((_part, i) =>
    bytesToHex(hmac(sha256, names, utf8ToBytes(JSON.stringify([kind, ...parts.slice(0, i + 1)]))))
  );
}

/** A value as it is kept once sealed. */
export interface SealedRow {
  readonly iv: Uint8Array;
  readonly body: Uint8Array;
}

/** Whether a value is bytes. A copy read back can be of another realm than this code, where `instanceof` says no. */
export const isBytes = (x: unknown): x is Uint8Array<ArrayBuffer> =>
  ArrayBuffer.isView(x) && Object.prototype.toString.call(x) === '[object Uint8Array]';

const isSealedRow = (x: unknown): x is SealedRow =>
  typeof x === 'object' && x !== null && 'iv' in x && 'body' in x && isBytes(x.iv) && isBytes(x.body);

/** Seals bytes, which open only under the same key and where `bound` is the same. */
export function sealBytes(key: Uint8Array, bound: string, bytes: Uint8Array): SealedRow {
  const iv = randomBytes(IV_BYTES);
  return { iv, body: gcm(key, iv, utf8ToBytes(bound)).encrypt(bytes) };
}

/** Opens what `sealBytes` sealed. @throws StorageError `unopenable` under another key or `bound`, and for altered bytes. */
export function openBytes(key: Uint8Array, bound: string, { iv, body }: SealedRow): Uint8Array {
  try {
    return gcm(key, iv, utf8ToBytes(bound)).decrypt(body);
  } catch (cause) {
    throw new StorageError('unopenable', 'A record kept in this browser does not open with this wallet.', { cause });
  }
}

/**
 * Seals a value that JSON can write.
 *
 * @param bound everything outside the seal that names the row: it opens only where this is the same.
 */
export function sealRow(key: Uint8Array, bound: string, value: unknown): SealedRow {
  const text: string | undefined = JSON.stringify(value);
  if (text === undefined) throw new TypeError('a row with no value cannot be sealed');
  return sealBytes(key, bound, utf8ToBytes(text));
}

/**
 * Opens what `sealRow` sealed, under the same key and `bound`.
 *
 * @throws StorageError `damaged` when it is no sealed row, `unopenable` when it does not open.
 */
export function openRow(key: Uint8Array, bound: string, sealed: unknown): unknown {
  if (!isSealedRow(sealed)) throw new StorageError('damaged', 'A record kept in this browser cannot be read.');
  const value: unknown = JSON.parse(new TextDecoder().decode(openBytes(key, bound, sealed)));
  return value;
}
