/** The keys this wallet derives for a site, a company's records key and a person's saved-keys key, and the page's
 * readers of each answer. */
import type { SignatureVerifyingKey } from '@midnightntwrk/ledger-v9';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import type { Identity } from '../keys/derivation.js';
import { Purposes } from '../keys/derivation.js';
import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';
import { isFields, isHex64, isRecord, wholeAtLeast } from './answer-reads.js';
import { readCommitteeKey } from './committee-key.js';
import type { AccountAddress, CompanyLabel } from './company-label.js';
import { readAccountAddress, readCompanyLabel } from './company-label.js';
import { copiesReadFrom, payKeysReadFrom } from './copies-opened-read.js';
import { heldAddressList, readHeldAddressList } from './held-address.js';
import { usableOrigin, whyNotUsable } from './origin.js';
import type { KeyringRequest, UnlockRequest } from './request.js';

export type { HeldScope } from './held-address.js';
export { HELD_ADDRESS_SLOTS, heldAddressDigest, listHolds } from './held-address.js';

/* The domain of the company key's expansion, apart from every earlier one. Changing it stops every company's records
 * opening, so it is a migration and never a patch. */
const UNLOCK_SALT = new TextEncoder().encode('midnight-identity/unlock/v3');

/** The only index this key is derived at. */
const UNLOCK_PARENT_INDEX = 0;

/** Base64url of 32 bytes, so a released key is 43 characters. */
const KEY_BYTES = 32;

/*
 * Released keys, money keys and authority keys are all 32 bytes. This brand makes passing one for another a type error,
 * and only this module can add it.
 */
declare const releasedBrand: unique symbol;

/** 32 bytes that open ONE company's records. Never a label, never an address, never on a chain. */
export type ReleasedKey = Uint8Array & { readonly [releasedBrand]: true };

export const RELEASE_SCHEMA = 'midnight-identity/unlock-release/v1';

export type UnlockFailure =
  /** The origin is not a plain ASCII `https://` serialisation. */
  | 'origin-not-usable'
  /** The company is not named by a label, or its account by an address. */
  | 'company-not-usable'
  /** The person a keyring ask names is not an identifier this wallet can use. */
  | 'person-not-usable'
  /** The address the page signed in as is not an address of any account this wallet holds. */
  | 'address-not-held';

export class UnlockError extends Error {
  readonly code: UnlockFailure;
  constructor(code: UnlockFailure, message: string) {
    super(message);
    this.name = 'UnlockError';
    this.code = code;
  }
}

/**
 * The ask's origin when it is a plain `https://` serialisation: it decides who is answered and is never part of a key.
 * @throws {UnlockError} `origin-not-usable`, for an ask built by hand that the request parser never saw.
 */
export const originOf = (ask: { readonly requester: { readonly origin: string } }): string => {
  const origin = ask.requester.origin;
  if (!usableOrigin(origin)) {
    throw new UnlockError('origin-not-usable', whyNotUsable(origin) + ' No key has been given.');
  }
  return origin;
};

/**
 * The company the ask names, by its label.
 * @throws {UnlockError} `company-not-usable`, rather than deriving a key nothing on any chain will match.
 */
export const companyOf = (ask: { readonly company: CompanyLabel }): CompanyLabel => {
  const label = readCompanyLabel(ask.company);
  if (label === null) {
    throw new UnlockError(
      'company-not-usable',
      'this asks for the key to a company this wallet cannot make sense of. A company is ' +
        'named by its label, and that is not one. Nothing has been given.'
    );
  }
  return label;
};

/** The account the ask says carries the label, or `null` for a company with no account yet. Echoed back so the
 * requester can check the answer, and never an ingredient. */
export const accountOf = (ask: { readonly account?: AccountAddress | null }): AccountAddress | null => {
  if (ask.account === undefined || ask.account === null) return null;
  const account = readAccountAddress(ask.account);
  if (account === null) {
    throw new UnlockError(
      'company-not-usable',
      "this names the company's account by something that is not an address. Nothing has been given."
    );
  }
  return account;
};

const expanded = (parent: Uint8Array, salt: Uint8Array, text: string): Uint8Array =>
  hkdf(sha256, parent, salt, new TextEncoder().encode(text), KEY_BYTES);

const isReleasedKey = (bytes: Uint8Array): bytes is ReleasedKey => bytes.length === KEY_BYTES;

/** The key to one company's records: a pure function of the seed and the company's label. The origin gates and is
 * not an ingredient, so the same company reached from two hosts gets the same key. */
export function unlockKeyFor(identity: Identity, ask: UnlockRequest): ReleasedKey {
  originOf(ask);
  const company = companyOf(ask);
  const parent = identity.authority(Purposes.Unlock, UNLOCK_PARENT_INDEX);
  /* The label at full width: a selector cut shorter could be ground until two companies share a key. */
  const key = expanded(parent, UNLOCK_SALT, company);
  if (!isReleasedKey(key)) throw new RangeError(`a released key is ${KEY_BYTES} bytes.`);
  return key;
}

/** What a wallet answers an unlock with. `key` is a secret: posted to the observed origin only, and never stored,
 * logged or shown. */
export interface UnlockRelease {
  readonly schema: typeof RELEASE_SCHEMA;
  /** The page's origin as this wallet saw it: a convenience for the requester, never an authority. */
  readonly origin: string;
  /** The label of the company this key opens. Echoed back, and never read as authority. */
  readonly company: CompanyLabel;
  /** The account the ask named as carrying that label, or null. Echoed back, never an ingredient. */
  readonly account: AccountAddress | null;
  /** The nonce the requester chose, so it can tie this to its own request. */
  readonly nonce: string;
  /** The wallet's clock, in ms. */
  readonly at: number;
  /** Base64url of 32 bytes. **Do not log this. Do not store it.** */
  readonly key: string;
  /** Where this wallet reads the chain, so a requester reads a contract through it rather than its own service. */
  readonly indexer?: WalletIndexer;
  /** One digest of each shielded address this wallet offers, under this ask, padded and sorted (`held-address.ts`). */
  readonly held?: readonly string[];
}

/** The two addresses a wallet reads the chain through. */
export interface WalletIndexer {
  /** The indexer's HTTP address, which answers a read. */
  readonly indexerUri: string;
  /** Its websocket address, which answers a subscription. */
  readonly indexerWsUri: string;
}

/**
 * The message a person's press produces, and the only thing that builds one.
 * @param receiving every shielded address of every account this wallet offers; only their digests under this ask go
 *   into the message.
 */
export function releaseFor(
  identity: Identity,
  ask: UnlockRequest,
  at: number,
  indexer?: WalletIndexer,
  receiving?: readonly string[]
): UnlockRelease {
  return Object.freeze({
    schema: RELEASE_SCHEMA,
    origin: originOf(ask),
    company: companyOf(ask),
    account: accountOf(ask),
    nonce: ask.nonce,
    at,
    key: toBase64Url(unlockKeyFor(identity, ask)),
    ...(indexer === undefined
      ? {}
      : { indexer: Object.freeze({ indexerUri: indexer.indexerUri, indexerWsUri: indexer.indexerWsUri }) }),
    ...(receiving === undefined
      ? {}
      : {
          held: Object.freeze(
            heldAddressList({ nonce: ask.nonce, origin: originOf(ask), company: companyOf(ask) }, receiving)
          )
        })
  });
}

/** The longest indexer address read back. A URL, not a document. */
const MAX_INDEXER_ADDRESS = 512;

/** The wallet's indexer when it named one that reads as two addresses, or `null`: a release is still good without
 * it, and the requester then reads nothing rather than a guess. */
export const walletIndexerOf = (said: unknown): WalletIndexer | null => {
  if (!isRecord(said)) return null;
  const { indexerUri, indexerWsUri } = said;
  const usable = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_INDEXER_ADDRESS;
  return usable(indexerUri) && usable(indexerWsUri) ? { indexerUri, indexerWsUri } : null;
};

export type ReleaseFailure =
  'not-a-release' | 'origin-mismatch' | 'company-mismatch' | 'nonce-mismatch' | 'unusable-key';

export type ReleaseRead =
  | {
      readonly ok: true;
      readonly key: Uint8Array;
      readonly at: number;
      /** Where the wallet reads the chain, or `null` when it did not say. */
      readonly indexer: WalletIndexer | null;
      /** The wallet's held-address digests under this ask, or `null` when unsaid or not of the fixed length. */
      readonly held: readonly string[] | null;
    }
  | { readonly ok: false; readonly code: ReleaseFailure; readonly says: string };

type Refusal = Extract<ReleaseRead, { readonly ok: false }>;

const notARelease = (): Refusal => ({ ok: false, code: 'not-a-release', says: 'that is not a released key.' });

const originRefused = (origin: unknown, atOrigin: string): Refusal | null =>
  origin === atOrigin
    ? null
    : {
        ok: false,
        code: 'origin-mismatch',
        says: `this key was released for ${String(origin)} and was received at ${atOrigin}. It is refused.`
      };

const nonceRefused = (nonce: unknown, expectingNonce: string): Refusal | null =>
  nonce === expectingNonce
    ? null
    : { ok: false, code: 'nonce-mismatch', says: 'this answers a different request from the one that was sent.' };

const bytesOf = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'string') return null;
  try {
    return fromBase64Url(value);
  } catch {
    return null;
  }
};

/** The requester's side: compared with the page's own origin, nonce, company and account, never with a value read
 * out of the message, since a value that agrees with itself is what a forged one looks like. */
export function readRelease(
  message: unknown,
  expecting: {
    readonly atOrigin: string;
    readonly expectingNonce: string;
    readonly forCompany: CompanyLabel;
    /** The account it named as carrying that label, or null when it named none. */
    readonly forAccount: AccountAddress | null;
  }
): ReleaseRead {
  if (!isRecord(message) || message.schema !== RELEASE_SCHEMA) return notARelease();
  const body = message;
  const wrongOrigin = originRefused(body.origin, expecting.atOrigin);
  if (wrongOrigin !== null) return wrongOrigin;
  /* A label has one spelling, so it is compared exactly. A key for the right label said to be about another account
   * is still refused: the person approved the pair. */
  const account = body.account === undefined || body.account === null ? null : readAccountAddress(body.account);
  if (readCompanyLabel(body.company) !== expecting.forCompany || account !== expecting.forAccount) {
    return {
      ok: false,
      code: 'company-mismatch',
      says:
        'this key opens a different company from the one that was asked about. It is ' +
        'refused rather than used, because a key used against the wrong company seals ' +
        'records nobody can open again.'
    };
  }
  const wrongNonce = nonceRefused(body.nonce, expecting.expectingNonce);
  if (wrongNonce !== null) return wrongNonce;
  const key = bytesOf(body.key);
  if (key === null) return { ok: false, code: 'unusable-key', says: 'the key is not readable.' };
  if (key.length !== KEY_BYTES) {
    return {
      ok: false,
      code: 'unusable-key',
      says: `a released key is ${KEY_BYTES} bytes and that one is ${key.length}.`
    };
  }
  if (typeof body.at !== 'number' || !Number.isSafeInteger(body.at)) return notARelease();
  return {
    ok: true,
    key,
    at: body.at,
    indexer: walletIndexerOf(body.indexer),
    held: readHeldAddressList(body.held)
  };
}

/* The saved-keys key's domain, apart from the company key's. Changing it stops every person's saved keys at every
 * site opening, so it is a migration and never a patch. */
const KEYRING_SALT = new TextEncoder().encode('midnight-identity/keyring/v1');

/** The only index this key is derived at. */
const KEYRING_PARENT_INDEX = 0;

/** The site's identifier for a person, checked again here for an ask built by hand. */
const PERSON = /^[A-Za-z0-9_-]{1,64}$/u;

declare const keyringBrand: unique symbol;

/** 32 bytes that open ONE person's saved keys at one site. Never a company's key, never an address. */
export type KeyringKey = Uint8Array & { readonly [keyringBrand]: true };

export const KEYRING_RELEASE_SCHEMA = 'midnight-identity/keyring-release/v1';

export const personOf = (ask: { readonly person: string }): string => {
  const person = ask.person;
  if (typeof person !== 'string' || !PERSON.test(person)) {
    throw new UnlockError(
      'person-not-usable',
      'this asks to read your saved keys at a site, and does not name ' +
        'you in a way this wallet can use. Nothing has been given.'
    );
  }
  return person;
};

/** A person's saved keys as a page hands them in and this wallet hands them back, sealed, in hex. Which copy they
 * are is read from the counter sealed inside, never from the service. */
export interface SealedKeyring {
  readonly iv: string;
  readonly tag: string;
  readonly body: string;
}

export interface KeyringHandedIn {
  /** Null when the service holds no saved keys for this person yet. */
  readonly sealed: SealedKeyring | null;
  /** The service's version of what it holds, for the page's write over it. Never evidence of which copy this is. */
  readonly version: number;
}

/** The largest sealed keyring this wallet reads or hands back, in hex characters of its body. */
export const MOST_SEALED_KEYRING = 16_000_000;

const HEX_TEXT = /^(?:[0-9a-f]{2})*$/u;

/** Sealed saved keys in the shape they are kept in, or null: a 12-byte nonce, and a body no larger than this wallet reads. */
export function readSealedKeyring(value: unknown): SealedKeyring | null {
  if (!isFields(value)) return null;
  if (Object.keys(value).some((k) => k !== 'iv' && k !== 'tag' && k !== 'body')) return null;
  const { iv, tag, body } = value;
  if (typeof iv !== 'string' || iv.length !== 24 || !HEX_TEXT.test(iv)) return null;
  if (typeof tag !== 'string' || tag.length > 32 || !HEX_TEXT.test(tag)) return null;
  if (typeof body !== 'string' || body.length < 32 || body.length > MOST_SEALED_KEYRING || !HEX_TEXT.test(body))
    return null;
  return Object.freeze({ iv, tag, body });
}

/** Saved keys a page hands in, sealed or none, with the service's version as a whole number from 0; or null. */
export function readKeyringHandedIn(value: unknown): KeyringHandedIn | null {
  if (!isFields(value)) return null;
  if (Object.keys(value).some((k) => k !== 'sealed' && k !== 'version')) return null;
  const { version } = value;
  if (!wholeAtLeast(version, 0)) return null;
  if (value.sealed === null) return Object.freeze({ sealed: null, version });
  const sealed = readSealedKeyring(value.sealed);
  return sealed === null ? null : Object.freeze({ sealed, version });
}

const isKeyringKey = (bytes: Uint8Array): bytes is KeyringKey => bytes.length === KEY_BYTES;

/**
 * The key saved keys were sealed under by earlier versions, made from the seed and the site's id for the person. Used
 * only by the wallet, to check an ask and to open an older copy.
 */
export function keyringKeyFor<A extends Pick<KeyringRequest, 'requester' | 'person'>>(
  identity: Identity,
  ask: A
): KeyringKey {
  originOf(ask);
  const person = personOf(ask);
  const parent = identity.authority(Purposes.Keyring, KEYRING_PARENT_INDEX);
  const key = expanded(parent, KEYRING_SALT, person);
  if (!isKeyringKey(key)) throw new RangeError(`a keyring key is ${KEY_BYTES} bytes.`);
  return key;
}

/**
 * What a wallet answers a keyring ask with. It never carries a key that opens the saved keys. `companyKey`, and the
 * keys inside `read`, are secrets: they go to the observed origin only and are never stored, logged or shown.
 */
export interface KeyringRelease {
  readonly schema: typeof KEYRING_RELEASE_SCHEMA;
  /** The page's origin as this wallet saw it: a convenience for the requester, never an authority. */
  readonly origin: string;
  /** Echoed back, never read as authority. */
  readonly person: string;
  readonly signedInAs: string | null;
  /** The company these keys are for, or null; for an ask to start one, the label this wallet drew. */
  readonly company: CompanyLabel | null;
  /** The account the ask named as carrying that label, or null. Echoed back, never an ingredient. */
  readonly account: AccountAddress | null;
  readonly nonce: string;
  readonly at: number;
  /** Base64url of the 32-byte key for `company`, or null when no company was asked about. */
  readonly companyKey: string | null;
  /** Public: this person's vault committee key for `company`, or null. Its secret half never leaves the wallet. */
  readonly committeeKey: SignatureVerifyingKey | null;
  /** For an ask that started a company: what this wallet founded it with, none of it secret. The seat's own keys stay
   * in the wallet. */
  readonly founded?: unknown;
  /** When the ask started a company: the person's saved keys with the new seat in them, sealed again by this wallet. */
  readonly sealed?: SealedKeyring;
  /** The service's version of the saved keys `sealed` is written over. */
  readonly ifVersion?: number;
  /**
   * What this wallet read for the page from the saved keys handed in. It carries keys that open the company's records
   * (`KeysRead`), so treat it as secret. Always present with a founding.
   */
  readonly read?: KeysRead;
}

/** A seat's public halves and scope, as the wallet reads them from the saved keys: nothing here signs, opens or proves. */
export interface SeatShown {
  readonly signerId: string;
  readonly signingPublicKey: string;
  readonly wrappingPublicKey: string;
  readonly scope: string;
}

/**
 * What the wallet read from the saved keys for the page. `viewing`, `copies` and `payKeys` hold keys that open the
 * company's records and are secret. No seat's signing or wrapping secret is in it.
 */
export interface KeysRead {
  readonly seats: Readonly<Record<string, SeatShown>>;
  readonly viewing: Readonly<Record<string, string>>;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly holder: string;
  readonly resealed: { readonly sealed: SealedKeyring; readonly ifVersion: number } | null;
  readonly unread: readonly UnreadName[];
  readonly readOnly: boolean;
  /** Each vault's secret, opened from the seat's own sealed copy the ask handed in; present only when copies were asked. */
  readonly copies?: Readonly<Record<string, string>>;
  /** Each pay key, by the sealed copy of it the ask handed in, opened by the seat; present only when such copies were asked. */
  readonly payKeys?: Readonly<Record<string, string>>;
  /** Where the wallet reads the chain; absent when it did not say. */
  readonly indexer?: WalletIndexer;
}

/** One part of the saved keys that did not read, by its part and, for an entry, its name. */
export interface UnreadName {
  readonly part: string;
  readonly name: string | null;
}

const AN_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const MOST_SEATS_READ = 256;

const seatShownFrom = (value: unknown): SeatShown | null => {
  if (!isFields(value)) return null;
  if (Object.keys(value).some((k) => !['signerId', 'signingPublicKey', 'wrappingPublicKey', 'scope'].includes(k)))
    return null;
  const { signerId, signingPublicKey, wrappingPublicKey, scope } = value;
  if (typeof signerId !== 'string' || !AN_ID.test(signerId)) return null;
  if (!isHex64(signingPublicKey) || !isHex64(wrappingPublicKey) || !isHex64(scope)) return null;
  return Object.freeze({ signerId, signingPublicKey, wrappingPublicKey, scope });
};

const KEYS_READ_FIELDS = [
  'seats',
  'viewing',
  'metadata',
  'holder',
  'resealed',
  'unread',
  'readOnly',
  'copies',
  'payKeys',
  'indexer'
];
const SAVED_KEYS_PART = /^[A-Za-z]{1,64}$/u;
const OTHER_PART = 'other';

/** Most unread names a read carries; the wallet sends no more. */
export const MOST_UNREAD_NAMED = MOST_SEATS_READ;

/** An unread part as a read carries it: a part or name not of the shape a read takes is named `other`, or not named. */
export const unreadNameFor = (part: string, name: string | null): UnreadName =>
  Object.freeze({
    part: SAVED_KEYS_PART.test(part) ? part : OTHER_PART,
    name: name !== null && AN_ID.test(name) ? name : null
  });

const unreadNamesFrom = (value: unknown): readonly UnreadName[] | null => {
  if (!Array.isArray(value) || value.length > MOST_UNREAD_NAMED) return null;
  const names: UnreadName[] = [];
  const items: readonly unknown[] = value;
  for (const item of items) {
    if (!isFields(item)) return null;
    const { part, name, ...rest } = item;
    if (Object.keys(rest).length > 0 || typeof part !== 'string' || !SAVED_KEYS_PART.test(part)) return null;
    const named = name === null ? null : typeof name === 'string' && AN_ID.test(name) ? name : undefined;
    if (named === undefined) return null;
    names.push(Object.freeze({ part, name: named }));
  }
  return Object.freeze(names);
};

/**
 * What the wallet read from the saved keys, checked whole, or null for anything else. A seat's own secret has no field
 * here, so an answer carrying one is refused.
 */
export function readKeysRead(value: unknown): KeysRead | null {
  if (!isFields(value)) return null;
  if (Object.keys(value).some((k) => !KEYS_READ_FIELDS.includes(k))) return null;
  const { seats, viewing, metadata, holder, resealed, readOnly } = value;
  if (!isHex64(holder)) return null;
  if (typeof readOnly !== 'boolean') return null;
  const unread = unreadNamesFrom(value.unread);
  const copies = copiesReadFrom(value.copies);
  const payKeys = payKeysReadFrom(value.payKeys);
  const indexer = value.indexer === undefined ? undefined : walletIndexerOf(value.indexer);
  if (unread === null || copies === null || payKeys === null || indexer === null) return null;
  if (!isFields(metadata) || !isFields(seats) || !isFields(viewing)) return null;
  const seatsRead: Record<string, SeatShown> = {};
  const seatIds = Object.keys(seats);
  if (seatIds.length > MOST_SEATS_READ) return null;
  for (const id of seatIds) {
    const shown = AN_ID.test(id) ? seatShownFrom(seats[id]) : null;
    if (shown === null) return null;
    seatsRead[id] = shown;
  }
  const viewingRead: Record<string, string> = {};
  for (const [id, key] of Object.entries(viewing)) {
    if (!Object.prototype.hasOwnProperty.call(seatsRead, id) || !isHex64(key)) return null;
    viewingRead[id] = key;
  }
  let again: KeysRead['resealed'] = null;
  if (resealed !== null && resealed !== undefined) {
    if (!isFields(resealed)) return null;
    const sealed = readSealedKeyring(resealed.sealed);
    const { ifVersion } = resealed;
    if (
      sealed === null ||
      !wholeAtLeast(ifVersion, 0) ||
      Object.keys(resealed).some((k) => k !== 'sealed' && k !== 'ifVersion')
    )
      return null;
    again = Object.freeze({ sealed, ifVersion });
  }
  return Object.freeze({
    seats: Object.freeze(seatsRead),
    viewing: Object.freeze(viewingRead),
    metadata,
    holder,
    resealed: again,
    unread,
    readOnly,
    ...(copies === undefined ? {} : { copies }),
    ...(payKeys === undefined ? {} : { payKeys }),
    ...(indexer === undefined ? {} : { indexer })
  });
}

const KEYRING_HOLDER_SALT = new TextEncoder().encode('midnight-identity/keyring-holder/v1');

/** A public name for this wallet and person, so a page can tell a second answer came from the wallet that gave the
 * first: from the keyring's parent under its own salt, so it opens nothing. */
export function keyringHolderFor<A extends Pick<KeyringRequest, 'requester' | 'person'>>(
  identity: Identity,
  ask: A
): string {
  originOf(ask);
  const person = personOf(ask);
  const parent = identity.authority(Purposes.Keyring, KEYRING_PARENT_INDEX);
  const named = expanded(parent, KEYRING_HOLDER_SALT, person);
  return bytesToHex(named);
}

export type KeyringRead =
  | {
      readonly ok: true;
      readonly companyKey: Uint8Array | null;
      /** Public, and present exactly when a company key is. */
      readonly committeeKey: SignatureVerifyingKey | null;
      /** The company the keys are for: the one asked about, or the one the wallet drew. */
      readonly company: CompanyLabel | null;
      readonly at: number;
      /** Present exactly when the ask started a company: what the wallet founded it with, and the saved keys it
       * sealed again with the new seat in them, over the service's version given. */
      readonly founding: FoundingRead | null;
      /** What the wallet read from the saved keys the ask handed in; null when it handed none. */
      readonly read: KeysRead | null;
    }
  | { readonly ok: false; readonly code: ReleaseFailure | 'person-mismatch'; readonly says: string };

/** What a founding answer carries: read for its shape here, and again by the page that sends it on. */
interface FoundingRead {
  readonly founded: Readonly<Record<string, unknown>>;
  readonly sealed: SealedKeyring;
  readonly ifVersion: number;
}

type KeyringRefusal = Extract<KeyringRead, { readonly ok: false }>;
type Step<T> = { readonly ok: true; readonly value: T } | KeyringRefusal;

const readKeyBytes = (value: unknown): Uint8Array | null => {
  const bytes = bytesOf(value);
  return bytes !== null && bytes.length === KEY_BYTES ? bytes : null;
};

/** What the page asked a keyring ask for, to read the answer against. */
export interface KeyringExpected {
  readonly atOrigin: string;
  readonly expectingNonce: string;
  readonly person: string;
  readonly signedInAs: string | null;
  /** The company asked about, or null for none, or `'drawn'` when the wallet was asked to start one: then any label
   * is taken and the read says which one it drew. */
  readonly forCompany: CompanyLabel | null | 'drawn';
  /** The account the page named as carrying that label, or null. */
  readonly forAccount: AccountAddress | null;
  /** Whether the ask handed the person's saved keys in: then the answer must say what the wallet read from them. */
  readonly handedIn?: boolean;
  /**
   * Whether the company was named beside opening the saved keys: then an answer for no company at all is the
   * wallet saying its read of the chain did not confirm it, and is taken as the saved keys opened alone.
   */
  readonly companyIfOnChain?: boolean;
}

const askedFor = (body: Readonly<Record<string, unknown>>, expecting: KeyringExpected): Step<CompanyLabel | null> => {
  const wrongOrigin = originRefused(body.origin, expecting.atOrigin);
  if (wrongOrigin !== null) return wrongOrigin;
  if (body.person !== expecting.person || (body.signedInAs ?? null) !== expecting.signedInAs) {
    return {
      ok: false,
      code: 'person-mismatch',
      says:
        'this key was released for a different person, or for a different signed-in address, ' +
        'from the one that was asked about. It is refused rather than used.'
    };
  }
  const given = body.company === null || body.company === undefined ? null : readCompanyLabel(body.company);
  const givenAccount = body.account === null || body.account === undefined ? null : readAccountAddress(body.account);
  const withheld =
    expecting.companyIfOnChain === true &&
    expecting.forCompany !== 'drawn' &&
    (body.company === null || body.company === undefined) &&
    (body.account === null || body.account === undefined);
  const wanted = expecting.forCompany === 'drawn' ? given : withheld ? null : expecting.forCompany;
  if (
    given !== wanted ||
    (expecting.forCompany === 'drawn' && given === null) ||
    (body.company !== null && body.company !== undefined && given === null) ||
    givenAccount !== (expecting.forCompany === 'drawn' || withheld ? null : expecting.forAccount)
  ) {
    return {
      ok: false,
      code: 'company-mismatch',
      says:
        'this answer carries a key for a different company from the one that was asked about, ' +
        'or for none. It is refused rather than used, because a key used against the wrong ' +
        'company seals records nobody can open again.'
    };
  }
  const wrongNonce = nonceRefused(body.nonce, expecting.expectingNonce);
  if (wrongNonce !== null) return wrongNonce;
  /* A key the saved keys open with is never taken: an answer carrying one is refused, whoever sent it. */
  if (body.key !== undefined) {
    return {
      ok: false,
      code: 'unusable-key',
      says: 'this answer carries a key for your saved keys, which a wallet never gives a page. It is refused rather than used.'
    };
  }
  return { ok: true, value: wanted };
};

const companyKeysOf = (
  body: Readonly<Record<string, unknown>>,
  wanted: CompanyLabel | null
): Step<{ readonly companyKey: Uint8Array | null; readonly committeeKey: SignatureVerifyingKey | null }> => {
  if (wanted !== null) {
    const committeeKey = readCommitteeKey(body.committeeKey);
    if (committeeKey === null) {
      return {
        ok: false,
        code: 'unusable-key',
        says:
          'this answer gives a company key without the committee key that belongs beside it, ' +
          'or with one that is not a committee key. It is refused rather than used.'
      };
    }
    const companyKey = readKeyBytes(body.companyKey);
    if (companyKey === null) {
      return {
        ok: false,
        code: 'unusable-key',
        says: `a released company key is ${KEY_BYTES} bytes and that one is not.`
      };
    }
    return { ok: true, value: { companyKey, committeeKey } };
  }
  if (
    (body.companyKey !== null && body.companyKey !== undefined) ||
    (body.committeeKey !== null && body.committeeKey !== undefined)
  ) {
    return {
      ok: false,
      code: 'company-mismatch',
      says: 'this answer carries a company key nobody asked for. It is refused rather than used.'
    };
  }
  return { ok: true, value: { companyKey: null, committeeKey: null } };
};

const foundingOf = (
  body: Readonly<Record<string, unknown>>,
  forCompany: KeyringExpected['forCompany']
): Step<FoundingRead | null> => {
  if (forCompany === 'drawn') {
    const { founded, ifVersion } = body;
    const sealed = readSealedKeyring(body.sealed);
    if (!isFields(founded) || sealed === null || !wholeAtLeast(ifVersion, 0)) {
      return {
        ok: false,
        code: 'unusable-key',
        says:
          'your wallet drew a label for the new company and did not hand back what it founded the company with, ' +
          "so nothing was created. Close the wallet's window, reload this page and start the company again."
      };
    }
    return { ok: true, value: { founded, sealed, ifVersion } };
  }
  if (body.seat !== undefined || body.founded !== undefined || body.sealed !== undefined) {
    return {
      ok: false,
      code: 'company-mismatch',
      says: 'this answer carries a seat or a founding nobody asked for, so it is refused and nothing was kept. Start again from the page.'
    };
  }
  return { ok: true, value: null };
};

const keysReadOf = (body: Readonly<Record<string, unknown>>, expecting: KeyringExpected): Step<KeysRead | null> => {
  if (expecting.handedIn === true || expecting.forCompany === 'drawn') {
    const read = readKeysRead(body.read);
    if (read === null) {
      return {
        ok: false,
        code: 'unusable-key',
        says:
          'your wallet did not say what your saved keys hold in a form this page reads, so nothing from it was used. ' +
          "Close the wallet's window, reload this page and try again."
      };
    }
    return { ok: true, value: read };
  }
  if (body.read !== undefined) {
    return {
      ok: false,
      code: 'company-mismatch',
      says: 'this answer reads saved keys nobody handed in. It is refused rather than used.'
    };
  }
  return { ok: true, value: null };
};

/** The requester's side of a keyring answer, read against what the page itself asked. It catches an answer to another
 * question; it does not prove the wallet holds the signed-in address, which only that wallet's own check does. */
export function readKeyringRelease(message: unknown, expecting: KeyringExpected): KeyringRead {
  if (!isRecord(message) || message.schema !== KEYRING_RELEASE_SCHEMA) return notARelease();
  const body = message;
  const asked = askedFor(body, expecting);
  if (asked.ok === false) return asked;
  const keys = companyKeysOf(body, asked.value);
  if (keys.ok === false) return keys;
  const founding = foundingOf(body, expecting.forCompany);
  if (founding.ok === false) return founding;
  if (typeof body.at !== 'number' || !Number.isSafeInteger(body.at)) return notARelease();
  const read = keysReadOf(body, expecting);
  if (read.ok === false) return read;
  return { ok: true, ...keys.value, company: asked.value, at: body.at, founding: founding.value, read: read.value };
}
