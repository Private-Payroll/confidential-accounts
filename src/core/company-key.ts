/** The company key of each epoch, derived from that epoch's pay key, named by its check, and held by a device. */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { canonical, commit, fromHex, type Hex, HEX64, seal, type Sealed, toHex, unseal, utf8 } from './crypto.js';

const KEY_CHECK_DOMAIN = 'confidential-accounts/company-key-check/v1';
const PREVIOUS_DOMAIN = 'confidential-accounts/company-key-previous/v1';

const keyRefusal = (key: unknown, what: string): Hex => {
  if (typeof key !== 'string' || !HEX64.test(key.toLowerCase())) {
    throw new Error(`${what} is a 32-byte key, and this is not one. Nothing was made.`);
  }
  return key.toLowerCase() as Hex;
};

const DERIVED = utf8('confidential-accounts/pay-key-derived/v1');

const derivedFrom = (payKey: Hex, what: string): Hex =>
  toHex(hkdf(sha256, fromHex(keyRefusal(payKey, 'a pay key')), DERIVED, utf8(what), 32));

/** The company key an epoch's records are sealed under, derived from that epoch's pay key. */
export const companyKeyOfPayKey = (payKey: Hex): Hex => derivedFrom(payKey, 'company-key');

/** The payout seed an epoch's runs take their payee blindings from, derived from that epoch's pay key. */
export const payoutSeedOfPayKey = (payKey: Hex): Hex => derivedFrom(payKey, 'payout-seed');

/** What names a company key in the directory without showing it: a hash of the company, the epoch and the key. */
export const keyCheckOf = (company: string, epoch: number, key: Hex): Hex => {
  if (typeof company !== 'string' || company.length === 0)
    throw new Error('a key check names its company, and none was given. Nothing was made.');
  if (!Number.isSafeInteger(epoch) || epoch < 0)
    throw new Error(
      'a key check names the epoch of its key, a whole number from 0, and this is not one. Nothing was made.'
    );
  return commit(canonical({ company, epoch, key: keyRefusal(key, 'a company key') }), KEY_CHECK_DOMAIN);
};

/* The key replaced is sealed under a key made from the new one for this one use, never under the new key itself. */
const sealingKeyOf = (key: Hex): Hex => commit(keyRefusal(key, 'the key a value is sealed under'), PREVIOUS_DOMAIN);

/** **THE KEY BEING REPLACED, SEALED UNDER THE NEW ONE**: whoever holds the new key opens the old, and never the other way round. */
export const sealedPrevious = (newKey: Hex, previousKey: Hex): Sealed =>
  seal(keyRefusal(previousKey, 'the key being replaced'), sealingKeyOf(newKey));

/** The key a change of key replaced, opened with the new key, or null when it does not open with it. */
export const openedPrevious = (newKey: Hex, sealed: Sealed): Hex | null => {
  try {
    const value = unseal(sealed, sealingKeyOf(newKey)).toLowerCase();
    return HEX64.test(value) ? (value as Hex) : null;
  } catch {
    return null;
  }
};

/** The company's keys as one device holds them (`companyKeyHere`); `sealing` refuses while sealing is paused. */
export interface CompanyKeys {
  readonly epoch: number;
  readonly key: Hex;
  readonly newest: number;
  readonly keyAt: (epoch: number) => Hex;
  readonly sealing: () => { readonly key: Hex; readonly epoch: number };
  /** Every pay key the keys reach, by the commitment the chain holds for it. */
  readonly payKeys?: ReadonlyMap<Hex, Hex>;
  /**
   * The answers each believed change of the key found waiting, by the epoch of the key whose inbox they were sealed
   * to: an answer sealed to an older inbox is believed only when its digest is here (`answerOpenedWith`).
   */
  readonly answered?: ReadonlyMap<number, ReadonlySet<string>>;
}

/** What a reader or sealer is given: the company's keys, or one bare key used for every record whatever its epoch. */
export type KeysHeld = CompanyKeys | Hex | string;

const isBare = (keys: KeysHeld): keys is Hex | string => typeof keys === 'string';

/** The key a record sealed at `epoch` opens under. */
export const keyOf = (keys: KeysHeld, epoch: number | undefined): Hex =>
  isBare(keys) ? (keys as Hex) : keys.keyAt(typeof epoch === 'number' ? epoch : 0);

/** The key in force now: what opens an answer sealed to the company's inbox as it stands. */
export const keyInForce = (keys: KeysHeld): Hex => (isBare(keys) ? (keys as Hex) : keys.key);

/** The key and epoch a new record is sealed under: a bare key at the epoch its caller names, the company's keys at theirs. */
export const sealingWith = (keys: KeysHeld, epoch: number): { readonly key: Hex; readonly epoch: number } =>
  isBare(keys) ? { key: keys as Hex, epoch } : keys.sealing();

/** Every key held, newest first: what is tried on a record that does not name its epoch. */
export const keysHeld = (keys: KeysHeld): readonly Hex[] => {
  if (isBare(keys)) return [keys as Hex];
  const out: Hex[] = [];
  for (let e = keys.epoch; e >= 0; e -= 1) {
    try {
      out.push(keys.keyAt(e));
    } catch {
      /* an epoch this seat cannot reach opens nothing here */
    }
  }
  return out;
};

/** Every pay key the keys reach through the company's changes of its key; none for a bare key. */
export const payKeysHeld = (keys: KeysHeld): readonly Hex[] =>
  isBare(keys) ? [] : [...(keys.payKeys?.values() ?? [])];

/** `open` tried with every key held, newest first; the first that opens is the answer. */
export const openedWithAnyKey = <T>(keys: KeysHeld, open: (key: Hex) => T): T => {
  let last: unknown = new Error('this device holds no key of the company.');
  for (const k of keysHeld(keys)) {
    try {
      return open(k);
    } catch (e) {
      last = e;
    }
  }
  throw last;
};

/** The epoch a record names when nothing in it is sealed under the company's key: the epoch in force, never paused. */
export const epochInForce = (keys: KeysHeld, epoch: number): number => (isBare(keys) ? epoch : keys.epoch);
