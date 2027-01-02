/** The row a wallet is: its root sealed under a key kept beside it, and the public part of each passkey that opens it. */
import { identityFromSecret, type Secret } from '../keys/derivation.js';
import { sameBytes, toBase64Url } from '../passkey/bytes.js';
import type { Passkey } from '../passkey/verify.js';
import { fingerprintOf } from '../recovery/pieces.js';
import { isFields, isRealNumber } from '../value-checks.js';
import { StorageError } from './database.js';
import { isBytes, type RecordsKey, recordsKeyOf, savedFileKeyOf } from './seal-row.js';

/** The version a wallet's own row is written with. A record has the version of its kind. */
export const ROW_VERSION = 1;

/** How a wallet came to this browser. */
export type Arrived = 'made' | 'paired' | 'recovered';

/** The public part of a passkey: what no sign-in changes. */
export type PasskeyKept = Omit<Passkey, 'signCount' | 'provenBySignIn' | 'backedUpNow'>;
/** What each sign-in changes, kept as a record of its own. */
export type PasskeyUse = Pick<Passkey, 'signCount' | 'provenBySignIn' | 'backedUpNow'>;

/** A wallet as its row is written. */
export interface WalletRow {
  readonly v: number;
  readonly addedAt: number;
  readonly arrived: Arrived;
  readonly root: { readonly iv: Uint8Array<ArrayBuffer>; readonly sealed: Uint8Array<ArrayBuffer> };
  readonly key: CryptoKey;
  /** Entries as they were written: one that cannot be read is left as it is, and stops nothing. */
  readonly passkeys: readonly unknown[];
  readonly replacedBy?: string;
}

/** A wallet as screens list it, with nothing that opens it. */
export interface ListedWallet {
  readonly id: string;
  /** `newer` was written by a later version of the wallet; `damaged` has a root that cannot be read. */
  readonly state: 'whole' | 'damaged' | 'newer';
  readonly addedAt: number | null;
  readonly arrived: Arrived | null;
  readonly passkeys: readonly PasskeyKept[];
  /** How many of its passkey entries cannot be read. */
  readonly passkeysDamaged: number;
  readonly replacedBy: string | null;
}

const isArrived = (x: unknown): x is Arrived => x === 'made' || x === 'paired' || x === 'recovered';

/** Whether a row was written by a later version than the one known here, which nothing here may write over. */
export const isNewer = (row: unknown, known: number): boolean =>
  isFields(row) && typeof row.v === 'number' && row.v > known;

/** The refusal for a row a newer version wrote. */
export const newerRow = (): StorageError =>
  new StorageError('newer', 'A newer version of this wallet wrote this record. Update this wallet.');

/** The refusal for a wallet no longer in this browser. */
export const noWallet = (): StorageError => new StorageError('gone', 'This wallet is no longer in this browser.');

/** A wallet's id: the fingerprint of its root, in its one spelling. */
export const walletIdOf = (root: Secret): string => toBase64Url(fingerprintOf(root));

/** The key a wallet's records are sealed under, from its root. */
export const recordsKeyFrom = (root: Secret): RecordsKey => recordsKeyOf(identityFromSecret(root));

/** The key a file of a wallet's records is sealed under, from its root. */
export const savedFileKeyFrom = (root: Secret): Uint8Array => savedFileKeyOf(identityFromSecret(root));

const boundTo = (id: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(`midnight-wallet/root/${id}`);

/** Seals a root under a new key the browser will not give back. The only place such a key is made. */
export async function newlySealed(root: Secret, id: string): Promise<Pick<WalletRow, 'root' | 'key'>> {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = Uint8Array.from(root);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: boundTo(id) }, key, plain);
  return { root: { iv, sealed: new Uint8Array(sealed) }, key };
}

/** The sealed bytes of a row's root, or null when they are not there to read. */
export const sealedRootIn = (row: unknown): WalletRow['root'] | null => {
  if (!isFields(row) || !isFields(row.root)) return null;
  const { iv, sealed } = row.root;
  return isBytes(iv) && isBytes(sealed) ? { iv, sealed } : null;
};

/** Whether two rows hold one and the same sealed root. */
export function sameSealedRoot(a: unknown, b: unknown): boolean {
  const [one, other] = [sealedRootIn(a), sealedRootIn(b)];
  if (one === null || other === null) return one === other;
  return sameBytes(one.iv, other.iv) && sameBytes(one.sealed, other.sealed);
}

/**
 * Opens the root of a wallet's row, and makes nothing.
 *
 * @throws StorageError `newer`, `damaged`, or `unopenable` when the key is missing or does not open it.
 */
export async function openedRoot(row: unknown, id: string): Promise<Secret> {
  if (isNewer(row, ROW_VERSION)) throw newerRow();
  const root = sealedRootIn(row);
  if (root === null || !isFields(row))
    throw new StorageError('damaged', 'The wallet kept in this browser is damaged and cannot be read.');
  const unopenable = (cause?: unknown) =>
    new StorageError(
      'unopenable',
      'A wallet is kept in this browser, and the key that opens it is missing or is not its own.',
      { cause }
    );
  if (!(row.key instanceof CryptoKey)) throw unopenable();
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: root.iv, additionalData: boundTo(id) },
      row.key,
      root.sealed
    );
  } catch (cause) {
    throw unopenable(cause);
  }
  return new Uint8Array(plain);
}

const passkeyIn = (entry: unknown): PasskeyKept | null => {
  if (!isFields(entry)) return null;
  const { credentialId, personHandle, publicKeySpki, algorithm, rpId, syncsToACloud, transports } = entry;
  if (
    typeof credentialId !== 'string' ||
    typeof personHandle !== 'string' ||
    !isBytes(publicKeySpki) ||
    typeof algorithm !== 'number' ||
    typeof rpId !== 'string'
  )
    return null;
  return Object.freeze({
    credentialId,
    personHandle,
    publicKeySpki,
    algorithm,
    rpId,
    syncsToACloud: syncsToACloud === true,
    transports: Object.freeze(Array.isArray(transports) ? transports.filter((t) => typeof t === 'string') : [])
  });
};

/** A row as screens list it. The root and each passkey are judged apart, so one bad entry hides nothing else. */
export function listed(id: string, row: unknown): ListedWallet {
  const fields = isFields(row) ? row : {};
  const entries: readonly unknown[] = Array.isArray(fields.passkeys) ? fields.passkeys : [];
  const passkeys = entries.map(passkeyIn).filter((p) => p !== null);
  return Object.freeze({
    id,
    state: isNewer(row, ROW_VERSION) ? 'newer' : sealedRootIn(row) === null ? 'damaged' : 'whole',
    addedAt: isRealNumber(fields.addedAt) ? fields.addedAt : null,
    arrived: isArrived(fields.arrived) ? fields.arrived : null,
    passkeys: Object.freeze(passkeys),
    passkeysDamaged: Array.isArray(fields.passkeys) ? entries.length - passkeys.length : 1,
    replacedBy: typeof fields.replacedBy === 'string' ? fields.replacedBy : null
  });
}

/** Whether a row still says every passkey it was written with. None at all is damage too: no wallet is kept without one. */
export const namesItsPasskeys = ({ state, passkeys, passkeysDamaged }: ListedWallet): boolean =>
  state === 'whole' && passkeysDamaged === 0 && passkeys.length > 0;

/**
 * A wallet open in this tab, updated from its row. What the row can no longer say is kept as the tab held it, since
 * this may be the last place that knows the wallet's passkeys.
 */
export function heldStill(was: ListedWallet, now: ListedWallet): ListedWallet {
  if (now.state !== 'whole') return was;
  if (namesItsPasskeys(now)) return now;
  const known = (id: string) => now.passkeys.some(({ credentialId }) => credentialId === id);
  return Object.freeze({
    ...now,
    passkeys: Object.freeze([...now.passkeys, ...was.passkeys.filter(({ credentialId }) => !known(credentialId))])
  });
}

/** A passkey parted into what its wallet's row keeps and what a record beside it keeps. */
export function passkeyParted(passkey: Passkey): { readonly kept: PasskeyKept; readonly use: PasskeyUse } {
  const { signCount, provenBySignIn, backedUpNow, ...kept } = passkey;
  return { kept: { ...kept, transports: [...kept.transports] }, use: { signCount, provenBySignIn, backedUpNow } };
}

/** A passkey whole again. With no readable record of its use it counts from 0, unproven and not known to be copied. */
export function passkeyWhole(kept: PasskeyKept, use: unknown): Passkey {
  const { signCount, provenBySignIn, backedUpNow } = isFields(use) ? use : {};
  return Object.freeze({
    ...kept,
    signCount: typeof signCount === 'number' && Number.isSafeInteger(signCount) && signCount >= 0 ? signCount : 0,
    provenBySignIn: provenBySignIn === true,
    backedUpNow: backedUpNow === true
  });
}

/**
 * The entries with this passkey in the place of its older entry, or added at the end. Every other entry is left as it
 * was.
 */
export function withPasskey(entries: unknown, passkey: PasskeyKept): readonly unknown[] {
  const there: readonly unknown[] = Array.isArray(entries) ? entries : [];
  const isIt = (entry: unknown) => isFields(entry) && entry.credentialId === passkey.credentialId;
  return there.some(isIt) ? there.map((entry) => (isIt(entry) ? passkey : entry)) : [...there, passkey];
}
