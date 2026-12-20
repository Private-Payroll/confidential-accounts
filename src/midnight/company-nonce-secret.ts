/**
 * A vault's nonce secret: random, one per epoch, sealed to every seat's own sealing key, so any one signer names every
 * coin the vault holds from their own recovery words. A leaver keeps the epochs they had and gets none made after.
 */
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { fieldShaped } from 'midnight-identity/profile/field-key';

import {
  canonical,
  fromHex,
  type Hex,
  HEX64 as HEX32,
  randomBytes,
  seal,
  toHex,
  unseal,
  utf8,
  type WrappingKeypair
} from '../core/crypto.js';
import { cellsOfCarried, copyCarried, type OwnCopyOpener, sealSecretCopy, type SecretReader } from './on-chain-seal.js';
import {
  type CarriedSeatCopy,
  type FiledPoolVersion,
  paddedToABucket,
  type PassedOverVersion,
  type SealedPool
} from './vault-pool.js';

const KEY_BYTES = 32;

/* The domains: changing either stops every copy wrapped or sealed under the old one opening, so it is a migration. */
const RECORDS_WRAPPING_SALT = utf8('confidential-accounts/company-records-wrapping/v1');
const SEAL_SALT = utf8('confidential-accounts/nonce-secret-seal/v1');

/** The record kind, as the store and the wire name it. */
export const NONCE_SECRET_RECORD = 'nonce-secret' as const;

/**
 * A signer's key for the company's records, expanded under its own domain from the key their wallet releases for the
 * company, so it is neither that key nor the payslip key made from the same bytes.
 */
export function recordsKeypairFrom(releasedCompanyKey: Uint8Array): WrappingKeypair {
  if (!(releasedCompanyKey instanceof Uint8Array) || releasedCompanyKey.length !== KEY_BYTES) {
    throw new Error(
      `a signer's records key is derived from the ${KEY_BYTES}-byte key their wallet releases for the ` +
        'company, and this is not one. Nothing is derived. Unlock the company with the wallet again.'
    );
  }
  if (releasedCompanyKey.every((b) => b === 0)) {
    throw new Error(
      'the key a records key would be derived from is all zeros, which is no secret. Nothing is derived.'
    );
  }
  const secret = hkdf(sha256, releasedCompanyKey, RECORDS_WRAPPING_SALT, new Uint8Array(0), KEY_BYTES);
  return { secret: toHex(secret), publicKey: toHex(x25519.getPublicKey(secret)) };
}

/** A seat as this record needs it: its leaf and the sealing key it published on the account. */
export type NonceSecretReader = SecretReader;

/** What a seat opens a record with: its leaf, and the opener of its own sealed copies, which only its wallet holds. */
export interface NonceSecretOpener {
  readonly seat: Hex;
  readonly open: OwnCopyOpener;
}

/** What a record opens to. */
export interface OpenedNonceSecrets {
  readonly vault: string;
  readonly version: number;
  /** The newest epoch this reader was given. */
  readonly epoch: number;
  /** One secret per epoch, oldest first; the last is the epoch deposits are made under now. */
  readonly secrets: readonly Hex[];
  /** The seats the opened version is sealed to, by leaf. */
  readonly readers: readonly Hex[];
  /** The account's removal count this version's newest secret is good for; 0 for a version filed without one. */
  readonly removals: number;
}

interface Body {
  readonly record: typeof NONCE_SECRET_RECORD;
  readonly vault: string;
  readonly version: number;
  readonly epoch: number;
  readonly secrets: readonly Hex[];
  readonly removals?: number;
}

/** Thrown for a record that does not open as what it says it is. Nothing is derived from it. */
export class NonceSecretUnreadable extends Error {
  constructor(why: string) {
    super(
      `this vault's nonce secret could not be opened: ${why}. No deposit is made and nothing is ` +
        'named from it. This is not a vault with no secret: a record that does not open is refused, ' +
        'never replaced.'
    );
    this.name = 'NonceSecretUnreadable';
  }
}

const vaultOf = (vault: string): string => {
  if (typeof vault !== 'string' || !HEX32.test(vault)) {
    throw new Error('a nonce secret belongs to a vault named as 64 lower-case hex characters, and this is not one.');
  }
  return vault;
};

const seatOf = (seat: string): Hex => String(seat).toLowerCase() as Hex;

const wrapsFor = (vault: string, secret: Hex, readers: readonly NonceSecretReader[]): CarriedSeatCopy[] =>
  readers.map((r) => {
    const reader = seatOf(r?.seat);
    if (!HEX32.test(reader) || !(r.sealingKey instanceof Uint8Array)) {
      throw new Error(
        'a seat is given a copy of the nonce secret by its leaf and its sealing key, and this is not one.'
      );
    }
    const parts = sealSecretCopy({ vault: vault as Hex, secret, reader, sealingKey: r.sealingKey });
    return { signerId: reader, wrapped: copyCarried(parts) };
  });

const oncePerSeat = (wraps: Readonly<SealedPool['wrapped']>): SealedPool['wrapped'] => [
  ...new Map(wraps.map((w) => [w.signerId, w] as const)).values()
];

const sealKeyOf = (secret: Hex): Hex => toHex(hkdf(sha256, fromHex(secret), SEAL_SALT, new Uint8Array(0), KEY_BYTES));

/** A new secret, random and one field element: the only shape the vault takes, so a later secret can carry it sealed. */
export const newNonceSecret = (): Hex => toHex(fieldShaped(randomBytes(KEY_BYTES)));

const countOf = (removals: number): number => {
  if (!Number.isSafeInteger(removals) || removals < 0) {
    throw new Error(
      'the count of removals a nonce secret is good for is a whole number, never below zero, and this is not one. Nothing is written.'
    );
  }
  return removals;
};

const build = (body: Body, wraps: Readonly<SealedPool['wrapped']>): SealedPool => {
  countOf(body.removals ?? 0);
  if (wraps.length === 0) {
    throw new Error(
      'a nonce secret wrapped to nobody is a secret no device anywhere can open, and every deposit ' +
        'made under it would be nameable by no one. Nothing is written.'
    );
  }
  const current = body.secrets[body.secrets.length - 1]!;
  return {
    vault: body.vault,
    version: body.version,
    /* Padded, so its length does not say how many epochs there have been. */
    sealed: seal(paddedToABucket(canonical(body)), sealKeyOf(current)),
    wrapped: oncePerSeat(wraps)
  };
};

/** The first record of a vault's nonce secret: epoch 1, version 1, wrapped to every signer given, good for `removals`. */
export const startNonceSecret = (vault: string, readers: readonly NonceSecretReader[], removals = 0): SealedPool => {
  const secret = newNonceSecret();
  return build(
    { record: NONCE_SECRET_RECORD, vault: vaultOf(vault), version: 1, epoch: 1, secrets: [secret], removals },
    wrapsFor(vault, secret, readers)
  );
};

/**
 * A fresh first secret filed as the next version, for a vault the chain never took a secret for and no open run commits
 * to; nothing of the record before is opened or carried, as nothing on the chain vouches for it.
 */
export const startNonceSecretAgain = (
  filed: SealedPool,
  vault: string,
  readers: readonly NonceSecretReader[],
  removals = 0
): SealedPool => {
  const expected = vaultOf(vault);
  if (filed?.vault !== expected || !Number.isSafeInteger(filed.version) || filed.version < 1) {
    throw new Error('the record a fresh secret would follow is not this vault\x27s, so nothing is written.');
  }
  const secret = newNonceSecret();
  return build(
    { record: NONCE_SECRET_RECORD, vault: expected, version: filed.version + 1, epoch: 1, secrets: [secret], removals },
    wrapsFor(expected, secret, readers)
  );
};

const isSecret = (s: unknown): s is Hex => typeof s === 'string' && HEX32.test(s);

const removalsOf = (removals: unknown): Pick<Body, 'removals'> => {
  if (removals === undefined) return {};
  if (typeof removals !== 'number' || !Number.isSafeInteger(removals) || removals < 0) {
    throw new NonceSecretUnreadable('the count of removals sealed inside is not a whole number');
  }
  return { removals };
};

/* What a record's sealed body holds, refused field by field as the record it is filed as. */
const bodyOf = (
  sealed: unknown,
  filed: { readonly vault: string; readonly version: number; readonly current: string }
): Body => {
  if (typeof sealed !== 'object' || sealed === null)
    throw new NonceSecretUnreadable('what is sealed inside is not a nonce secret');
  const at = (field: keyof Body): unknown => Reflect.get(sealed, field);
  const [record, vault, version, epoch, secrets, removals] = [
    at('record'),
    at('vault'),
    at('version'),
    at('epoch'),
    at('secrets'),
    at('removals')
  ];
  if (record !== NONCE_SECRET_RECORD) throw new NonceSecretUnreadable('what is sealed inside is not a nonce secret');
  if (vault !== filed.vault) throw new NonceSecretUnreadable('what is sealed inside names a different vault');
  if (version !== filed.version) {
    throw new NonceSecretUnreadable(
      `it is filed as version ${filed.version} and what is sealed inside says ${JSON.stringify(version)}`
    );
  }
  if (
    typeof epoch !== 'number' ||
    !Number.isInteger(epoch) ||
    epoch < 1 ||
    !Array.isArray(secrets) ||
    secrets.length !== epoch ||
    !secrets.every(isSecret)
  ) {
    throw new NonceSecretUnreadable('what is sealed inside is not one secret per epoch');
  }
  if (secrets[secrets.length - 1] !== filed.current) {
    throw new NonceSecretUnreadable('the copy carried a secret that is not the one this record is sealed under');
  }
  return { record, vault: filed.vault, version: filed.version, epoch, secrets, ...removalsOf(removals) };
};

/**
 * Opens a record with one seat's own copy, checked to be what it is filed as: the vault asked for, its version, one
 * secret per epoch, the newest the one the copy carried. @throws NonceSecretUnreadable for anything else.
 */
export const openNonceSecrets = (rec: SealedPool, vault: string, me: NonceSecretOpener): OpenedNonceSecrets => {
  const expected = vaultOf(vault);
  if (rec?.vault !== expected)
    throw new NonceSecretUnreadable('it is filed for a different vault than the one asked for');
  const mine = seatOf(me?.seat);
  const copy = rec.wrapped.find((w) => w.signerId === mine);
  if (!copy) {
    throw new NonceSecretUnreadable(
      'no copy is sealed to this signer\x27s seat. They were added after this version was ' +
        'written, or they left before it; any signer who can open it can give them a copy'
    );
  }
  const current = me.open(expected as Hex, 'format' in copy.wrapped ? cellsOfCarried(copy.wrapped) : []);
  if (current === null || !HEX32.test(current)) {
    throw new NonceSecretUnreadable('this signer\x27s copy would not open with their seat\x27s own key');
  }
  let sealed: unknown;
  try {
    sealed = JSON.parse(unseal(rec.sealed, sealKeyOf(current)));
  } catch {
    throw new NonceSecretUnreadable('the copy opened but the record it belongs to did not');
  }
  const body = bodyOf(sealed, { vault: expected, version: rec.version, current });
  return {
    vault: body.vault,
    version: body.version,
    epoch: body.epoch,
    secrets: [...body.secrets],
    readers: rec.wrapped.map((w) => w.signerId),
    removals: body.removals ?? 0
  };
};

/**
 * What `rec` holds sealed again as the later `version`, so the records' newest version is the one the chain names; only
 * the version changes, and the count of removals when `removals` is given.
 */
export const refileNonceSecret = (
  rec: SealedPool,
  vault: string,
  by: NonceSecretOpener,
  version: number,
  removals?: number
): SealedPool => {
  const opened = openNonceSecrets(rec, vault, by);
  if (!Number.isSafeInteger(version) || version <= opened.version) {
    throw new Error('a version is filed again only as a later one. Nothing is written.');
  }
  return build(
    {
      record: NONCE_SECRET_RECORD,
      vault: opened.vault,
      version,
      epoch: opened.epoch,
      secrets: opened.secrets,
      removals: removals === undefined ? opened.removals : countOf(removals)
    },
    rec.wrapped
  );
};

/** Gives signers a copy of the current epoch as the next version; the secret and every earlier copy stay as they were. */
export const admitToNonceSecret = (
  rec: SealedPool,
  vault: string,
  by: NonceSecretOpener,
  added: readonly NonceSecretReader[]
): SealedPool => {
  const opened = openNonceSecrets(rec, vault, by);
  return build(
    {
      record: NONCE_SECRET_RECORD,
      vault: opened.vault,
      version: opened.version + 1,
      epoch: opened.epoch,
      secrets: opened.secrets,
      removals: opened.removals
    },
    [...rec.wrapped, ...wrapsFor(opened.vault, opened.secrets[opened.secrets.length - 1]!, added)]
  );
};

/**
 * Starts a new epoch with the secret the chain now holds, wrapped to those remaining; every signer of the current version
 * must be named remaining or leaving, so nobody is dropped unasked. @throws for a signer named neither, or a bad secret.
 */
export const rotateNonceSecret = (
  rec: SealedPool,
  vault: string,
  by: NonceSecretOpener,
  who: {
    readonly remaining: readonly NonceSecretReader[];
    readonly leaving: readonly Pick<NonceSecretReader, 'seat'>[];
  },
  secret: Hex,
  removals: number
): SealedPool => {
  const opened = openNonceSecrets(rec, vault, by);
  const remaining = new Set(who.remaining.map((r) => seatOf(r.seat)));
  const leaving = new Set(who.leaving.map((r) => seatOf(r.seat)));
  for (const pk of leaving) {
    if (remaining.has(pk)) throw new Error('a signer cannot be both leaving and remaining. Nothing is written.');
  }
  const unnamed = opened.readers.filter((pk) => !remaining.has(pk) && !leaving.has(pk));
  if (unnamed.length > 0) {
    throw new Error(
      `${unnamed.length} signer(s) can open the current epoch and are named neither as remaining nor as ` +
        'leaving. A new epoch wrapped without them would take their access away without anybody ' +
        'deciding it. Nothing is written. Name every signer.'
    );
  }
  const next = typeof secret === 'string' ? (secret.toLowerCase() as Hex) : secret;
  if (typeof next !== 'string' || !HEX32.test(next) || !next.endsWith('00') || /^0+$/u.test(next)) {
    throw new Error('a vault\x27s secret is thirty-one bytes and a zero, and this is not one. Nothing is written.');
  }
  if (opened.secrets.some((s) => s.toLowerCase() === next)) {
    throw new Error(
      'that secret is already one of this vault\x27s epochs, so it starts no new one. Nothing is written.'
    );
  }
  return build(
    {
      record: NONCE_SECRET_RECORD,
      vault: opened.vault,
      version: opened.version + 1,
      epoch: opened.epoch + 1,
      secrets: [...opened.secrets, next],
      removals: countOf(removals)
    },
    wrapsFor(opened.vault, next, who.remaining)
  );
};

/** Whether the account counted a removal the newest secret is not good for: no private deposit is made under it then. */
export const secretBehindTheChain = (opened: Pick<OpenedNonceSecrets, 'removals'>, chainRemovals: number): boolean =>
  opened.removals < chainRemovals;

/**
 * Whether filing `candidate` over `newest` keeps every epoch: as many secrets at least, each of `newest` but its newest
 * in its place, as only a fresh first secret the chain never held may be replaced.
 */
export const keepsEveryEpochOf = (
  candidate: Pick<OpenedNonceSecrets, 'secrets'>,
  newest: Pick<OpenedNonceSecrets, 'secrets'>
): boolean =>
  candidate.secrets.length >= newest.secrets.length &&
  newest.secrets.slice(0, -1).every((s, i) => s.toLowerCase() === candidate.secrets[i]?.toLowerCase());

/**
 * The newest version this signer has a copy in, opened; one passed over is skipped, and one with their copy that does not
 * open is refused, never guessed past. @throws NonceSecretUnreadable when no version has a copy for them.
 */
export const openNewestNonceSecrets = (
  versions: readonly (FiledPoolVersion | PassedOverVersion)[],
  vault: string,
  me: NonceSecretOpener
): OpenedNonceSecrets => {
  const mine = seatOf(me.seat);
  for (let i = versions.length - 1; i >= 0; i -= 1) {
    const v = versions[i]!;
    /* A version the company's records passed over carries no bytes and holds nothing they hold. */
    if (v.neverEntered === true) continue;
    if (!v.sealed.wrapped.some((w) => w.signerId === mine)) continue;
    return openNonceSecrets(v.sealed, vault, me);
  }
  throw new NonceSecretUnreadable('no version filed for this vault has a copy for this signer');
};
