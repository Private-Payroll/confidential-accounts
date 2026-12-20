import { x25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

import type { Identity } from '../keys/derivation.js';
import {
  type AccountSeats,
  frozenKeys,
  isHex64,
  isRecord,
  readSeats,
  RecordsKeyRefused,
  wholeAtLeast
} from './answer-reads.js';
import { committeeKeyFor, committeeSigningKeyFor, readCommitteeKey } from './committee-key.js';
import type { AccountAddress, CompanyLabel } from './company-label.js';
import { readAccountAddress, readCompanyLabel } from './company-label.js';
import { usableOrigin } from './origin.js';
import type { RecordsKeyRequest } from './request.js';
import { seatBarOf } from './seat-bar.js';
import { unlockKeyFor } from './unlock.js';

/* The one rule for the approvals a change of who is seated needs, reached here by every reader that loads no ledger. */
export { seatBarOf };
export { type AccountSeats, RecordsKeyRefused } from './answer-reads.js';
export {
  type AccountGovernance,
  type AccountHolders,
  type AccountHoldersRead,
  type AccountPaymentFacts,
  type AccountRoleEntry,
  HOLDERS_ANSWER_SCHEMA,
  type HoldersAnswer,
  holdersAnswerFor,
  type HoldersRead,
  readHoldersAnswer
} from './holders-answer.js';

/**
 * A signer's records key for one company and seat, signed by this wallet with the committee key the account lists, so any
 * device can check whose key a vault's sealed copy is for; its own tag keeps it from ever reading as a contract change.
 */

/** The domain a records key is expanded in. It is the records' own: changing it re-keys every company's records. */
const RECORDS_WRAPPING_SALT = new TextEncoder().encode('confidential-accounts/company-records-wrapping/v1');

/** The tag every statement begins with and nothing else this wallet signs does; its version names the account. */
export const RECORDS_KEY_STATEMENT_TAG = 'midnight-identity:records-key-statement:v2';

/** The answer this wallet gives a records-key ask. */
export const RECORDS_KEY_ANSWER_SCHEMA = 'midnight-identity/records-key-answer/v1';

const KEY_BYTES = 32;
const HEX64 = /^[0-9a-f]{64}$/u;
const HEX128 = /^[0-9a-f]{128}$/u;

/** What a signer's wallet signs: their records key and seat on the account, and its signature; the account is the checker's. */
export interface RecordsKeyStatement {
  /** The public half of the signer's records key, 64 lower-case hex characters. */
  readonly recordsKey: string;
  /** The seat the signer holds on the company's account, 64 lower-case hex characters. */
  readonly seat: string;
  /** The BIP-340 signature by the signer's committee key over the statement, 128 lower-case hex characters. */
  readonly signature: string;
}

/**
 * Who holds one of the company's vaults as a wallet read it off the chain: its committee's keys, their threshold and
 * the account it is pinned to, checked before a page approves that vault's secret.
 */
export interface VaultHolders {
  /** The vault read, 64 lower-case hex characters. */
  readonly vault: string;
  /** The account the vault is pinned to, 64 lower-case hex characters. */
  readonly account: string;
  readonly committee: readonly { readonly tag: string; readonly value: string }[];
  readonly threshold: number;
}

/** The public half of the records key a company key opens, as the company's records are sealed to it. */
export function recordsPublicKeyOf(companyKey: Uint8Array): string {
  if (!(companyKey instanceof Uint8Array) || companyKey.length !== KEY_BYTES || companyKey.every((b) => b === 0)) {
    throw new Error(
      `a records key is derived from a ${KEY_BYTES}-byte company key, and this is not one. Nothing was derived.`
    );
  }
  const secret = hkdf(sha256, companyKey, RECORDS_WRAPPING_SALT, new Uint8Array(0), KEY_BYTES);
  const publicKey = x25519.getPublicKey(secret);
  secret.fill(0);
  return bytesToHex(publicKey);
}

/** A statement's bytes: the tag, a zero byte, the label as written, a zero byte, then each part's thirty-two bytes. */
const taggedBytes = (tagText: string, label: string, parts: readonly Uint8Array[]): Uint8Array => {
  const enc = new TextEncoder();
  const tag = enc.encode(tagText);
  const name = enc.encode(label);
  const out = new Uint8Array(tag.length + 1 + name.length + 1 + KEY_BYTES * parts.length);
  out.set(tag, 0);
  out.set(name, tag.length + 1);
  parts.forEach((part, i) => out.set(part, tag.length + 1 + name.length + 1 + KEY_BYTES * i));
  return out;
};

/**
 * The bytes signed, or `null` when the label, account, key or seat is not one: the tag, a zero byte, the label, a zero
 * byte, then the account's, the records key's and the seat's thirty-two bytes.
 */
export function recordsKeyStatementBytes(
  company: CompanyLabel,
  account: AccountAddress,
  recordsKey: string,
  seat: string
): Uint8Array | null {
  const label = readCompanyLabel(company);
  const where = readAccountAddress(account);
  if (
    label === null ||
    where === null ||
    typeof recordsKey !== 'string' ||
    !HEX64.test(recordsKey) ||
    typeof seat !== 'string' ||
    !HEX64.test(seat)
  )
    return null;
  return taggedBytes(RECORDS_KEY_STATEMENT_TAG, label, [hexToBytes(where), hexToBytes(recordsKey), hexToBytes(seat)]);
}

/** The statement signed, inside the wallet only, at the press that shows the person what is being signed. */
export function signRecordsKey(
  identity: Identity,
  company: CompanyLabel,
  account: AccountAddress,
  companyKey: Uint8Array,
  seat: string
): RecordsKeyStatement {
  const recordsKey = recordsPublicKeyOf(companyKey);
  const message = recordsKeyStatementBytes(company, account, recordsKey, seat);
  if (message === null)
    throw new Error("that is not a company's label, its account and a seat on it, so no records key was signed.");
  const secret = hexToBytes(committeeSigningKeyFor(identity, company).value);
  try {
    return Object.freeze({ recordsKey, seat, signature: bytesToHex(schnorr.sign(message, secret)) });
  } finally {
    secret.fill(0);
  }
}

/**
 * Whether a records key was signed for the account the caller holds by this committee key. Never throws: anything that
 * is not a statement, a schnorr key, a label or an account is `false`.
 */
export function recordsKeySignedBy(
  company: CompanyLabel,
  account: AccountAddress,
  committeeKey: { readonly tag: string; readonly value: string },
  statement: RecordsKeyStatement
): boolean {
  if (
    typeof committeeKey !== 'object' ||
    committeeKey === null ||
    committeeKey.tag !== 'schnorr' ||
    typeof committeeKey.value !== 'string' ||
    !HEX64.test(committeeKey.value)
  )
    return false;
  if (
    typeof statement !== 'object' ||
    statement === null ||
    typeof statement.signature !== 'string' ||
    !HEX128.test(statement.signature)
  )
    return false;
  const message = recordsKeyStatementBytes(company, account, statement.recordsKey, statement.seat);
  if (message === null) return false;
  try {
    return schnorr.verify(hexToBytes(statement.signature), message, hexToBytes(committeeKey.value));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------ the directory entry */

/**
 * A signer's seat-directory entry, signed with the same committee key for the same seat, so a device believes the
 * service's table of filing keys only as the signer's own wallet signed it; it carries its own tag.
 */
export const DIRECTORY_ENTRY_STATEMENT_TAG = 'midnight-identity:directory-entry-statement:v2';

/** What a signer's wallet signs for their directory entry, naming the account, and the signature. */
export interface DirectoryEntryStatement {
  /** The company's account the seat is on, 64 lower-case hex characters. */
  readonly account: string;
  /** The signer's filing key: the ed25519 public key their filings are signed with, 64 lower-case hex characters. */
  readonly signingKey: string;
  /** The key copies are sealed to: their records key, 64 lower-case hex characters. */
  readonly wrappingKey: string;
  /** The seat the signer holds on the company's account, 64 lower-case hex characters. */
  readonly seat: string;
  /** The BIP-340 signature by the signer's committee key over the entry, 128 lower-case hex characters. */
  readonly signature: string;
}

/** The bytes signed for an entry, or `null` when any part is not one: tag, zero, label, zero, then four 32-byte parts. */
export function directoryEntryStatementBytes(
  company: CompanyLabel,
  account: AccountAddress,
  signingKey: string,
  wrappingKey: string,
  seat: string
): Uint8Array | null {
  const label = readCompanyLabel(company);
  const where = readAccountAddress(account);
  if (
    label === null ||
    where === null ||
    [signingKey, wrappingKey, seat].some((k) => typeof k !== 'string' || !HEX64.test(k))
  )
    return null;
  return taggedBytes(DIRECTORY_ENTRY_STATEMENT_TAG, label, [
    hexToBytes(where),
    hexToBytes(signingKey),
    hexToBytes(wrappingKey),
    hexToBytes(seat)
  ]);
}

/** **THE ENTRY, SIGNED. Used inside the wallet only**, at the press that signs the records key. */
export function signDirectoryEntry(
  identity: Identity,
  company: CompanyLabel,
  account: AccountAddress,
  companyKey: Uint8Array,
  signingKey: string,
  seat: string
): DirectoryEntryStatement {
  const wrappingKey = recordsPublicKeyOf(companyKey);
  const message = directoryEntryStatementBytes(company, account, signingKey, wrappingKey, seat);
  if (message === null)
    throw new Error(
      "that is not a company's label, its account, a filing key and a seat on it, so no entry was signed."
    );
  const secret = hexToBytes(committeeSigningKeyFor(identity, company).value);
  try {
    return Object.freeze({
      account: readAccountAddress(account)!,
      signingKey,
      wrappingKey,
      seat,
      signature: bytesToHex(schnorr.sign(message, secret))
    });
  } finally {
    secret.fill(0);
  }
}

/**
 * Whether a directory entry was signed for the account the caller holds by this committee key; an entry naming any
 * other account is `false`. Never throws.
 */
export function directoryEntrySignedBy(
  company: CompanyLabel,
  account: AccountAddress,
  committeeKey: { readonly tag: string; readonly value: string },
  entry: DirectoryEntryStatement
): boolean {
  if (
    typeof committeeKey !== 'object' ||
    committeeKey === null ||
    committeeKey.tag !== 'schnorr' ||
    typeof committeeKey.value !== 'string' ||
    !HEX64.test(committeeKey.value)
  )
    return false;
  if (
    typeof entry !== 'object' ||
    entry === null ||
    typeof entry.signature !== 'string' ||
    !HEX128.test(entry.signature)
  )
    return false;
  const message = directoryEntryStatementBytes(company, account, entry.signingKey, entry.wrappingKey, entry.seat);
  if (message === null) return false;
  try {
    return schnorr.verify(hexToBytes(entry.signature), message, hexToBytes(committeeKey.value));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------ the seat's opening */

/**
 * The domain a seat's blinding is hashed in. Changing it changes the blinding
 * every new seat is made with, so no opening made before would prove its key.
 */
export const SEAT_BLINDING_DOMAIN = 'confidential-accounts/seat-blinding/v1';

/** A person's wallet key for one company, as the company's account lists such keys: a schnorr key's 32 bytes. */
export interface WalletKey {
  readonly tag: string;
  readonly value: string;
}

/**
 * A seat's opening of its own leaf, `signerLeaf(publicKey, blinding, scope)` with `seatBlinding(walletKey, salt)`, so the
 * leaf commits to the holder's wallet key and the opening shows it to the members given it. All lower-case hex.
 */
export interface SeatOpening {
  readonly publicKey: string;
  readonly scope: string;
  readonly blinding: string;
  readonly walletKey: WalletKey;
  readonly salt: string;
}

/** The leaf the account's own `signerLeaf` makes of an opening, as lower-case hex, or null where it was not worked out. */
export type LeafOf = (opening: SeatOpening) => string | null;

const schnorrKey = (k: unknown): k is WalletKey => isRecord(k) && k.tag === 'schnorr' && isHex64(k.value);

/**
 * A seat's blinding: the hash of its wallet key under a fresh 32-byte salt, which keeps the leaf hiding.
 * @throws on a key that is not a schnorr key or a salt that is not 32 bytes of lower-case hex.
 */
export function seatBlinding(walletKey: WalletKey, salt: string): string {
  if (!schnorrKey(walletKey) || typeof salt !== 'string' || !HEX64.test(salt)) {
    throw new Error(
      "a seat's blinding is made from a schnorr wallet key and a 32-byte salt, and this is not both. Nothing was made."
    );
  }
  const enc = new TextEncoder();
  const domain = enc.encode(SEAT_BLINDING_DOMAIN);
  const tag = enc.encode(walletKey.tag);
  const out = new Uint8Array(domain.length + 1 + tag.length + 1 + KEY_BYTES * 2);
  out.set(domain, 0);
  out.set(tag, domain.length + 1);
  out.set(hexToBytes(walletKey.value), domain.length + 1 + tag.length + 1);
  out.set(hexToBytes(salt), domain.length + 1 + tag.length + 1 + KEY_BYTES);
  return bytesToHex(sha256(out));
}

/**
 * The wallet key a seat's opening proves for that seat, or null: believed only where its blinding and the account's own
 * `signerLeaf` over it make `seat`. Whether the account holds the seat now is the caller's question. Never throws.
 */
export function walletKeyProvedBy(opening: unknown, seat: string, leafOf: LeafOf | null | undefined): WalletKey | null {
  const o = opening;
  if (typeof leafOf !== 'function' || typeof seat !== 'string' || !isRecord(o)) return null;
  if (
    !isHex64(o.publicKey) ||
    !isHex64(o.scope) ||
    !isHex64(o.blinding) ||
    !isHex64(o.salt) ||
    !schnorrKey(o.walletKey)
  )
    return null;
  const opened: SeatOpening = {
    publicKey: o.publicKey,
    scope: o.scope,
    blinding: o.blinding,
    salt: o.salt,
    walletKey: { tag: 'schnorr', value: o.walletKey.value }
  };
  try {
    if (seatBlinding(opened.walletKey, opened.salt) !== opened.blinding) return null;
    const leaf = leafOf(opened);
    return typeof leaf === 'string' && leaf.toLowerCase() === seat.toLowerCase()
      ? Object.freeze({ tag: 'schnorr', value: opened.walletKey.value })
      : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ the ask */

/** What this wallet hands back for a records-key ask. Everything in it is public. */
export interface RecordsKeyAnswer {
  readonly schema: typeof RECORDS_KEY_ANSWER_SCHEMA;
  /** OBSERVED. A convenience for the requester, never an authority. */
  readonly origin: string;
  /** Echoed back, never read as authority. */
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  readonly nonce: string;
  readonly at: number;
  /** This person's committee key for the company: the key the statement verifies against. */
  readonly committeeKey: { readonly tag: string; readonly value: string };
  readonly statement: RecordsKeyStatement;
  /** Who holds the account, as this wallet read it off the chain in the read that showed the label. */
  readonly seats: AccountSeats;
  /** Who holds the vault the ask named, as this wallet read it off the chain. Present exactly when the ask named one. */
  readonly vault?: VaultHolders;
  /** This signer's directory entry, signed in the same press. Present exactly when the ask named a filing key. */
  readonly entry?: DirectoryEntryStatement;
}

/** The records key this wallet signs for `request`, shown before the press; the company key is wiped before it returns. */
export function recordsKeyFor(identity: Identity, request: RecordsKeyRequest): string {
  const companyKey = unlockKeyFor(identity, { ...request, kind: 'unlock' });
  try {
    return recordsPublicKeyOf(companyKey);
  } finally {
    companyKey.fill(0);
  }
}

/** Refuses an ask before anything is signed: an unknown asker, another or no kept account, a vault not read, a seat not held. */
function refuseARecordsKeyAsk(
  request: RecordsKeyRequest,
  seats: AccountSeats,
  vault: VaultHolders | undefined,
  pinned: AccountAddress | null
): void {
  if (!usableOrigin(request.requester.origin)) {
    throw new RecordsKeyRefused('This wallet could not tell who asked, so nothing has been signed.');
  }
  if (pinned !== null && pinned !== request.account) {
    throw new RecordsKeyRefused(
      'The page names an account for this company other than the one this wallet kept as its account, ' +
        'so nothing has been signed.'
    );
  }
  // A wallet that has kept no account for the company signs nothing; the account is pinned only at creation, at taking a
  // seat, or from the person's own registry entry.
  if (pinned === null) {
    throw new RecordsKeyRefused(
      'This wallet has not kept an account for this company, so nothing has been signed. Open the company from the ' +
        'page and take or give your vault keys there.'
    );
  }
  if (request.vault !== undefined && (vault === undefined || vault.vault !== request.vault)) {
    throw new RecordsKeyRefused(
      'This wallet has not read the vault the page names from the network, so nothing has been signed. Open this again in a minute.'
    );
  }
  if (request.vault !== undefined && vault !== undefined && vault.account !== request.account) {
    throw new RecordsKeyRefused(
      'The vault the page names belongs to a different company account from this one, as this wallet read it from the ' +
        'network. Nothing has been signed.'
    );
  }
  if (!seats.seats.includes(request.seat)) {
    throw new RecordsKeyRefused(
      "The seat the page names is not one this company's account holds now, as this wallet read it from the network. " +
        'Nothing has been signed. If you have just been seated, wait a minute and try again.'
    );
  }
}

/**
 * The answer the person's press produces: a seat or vault this wallet did not read off the chain as asked is refused
 * before anything is signed, so it never signs a seat for somebody who has left.
 */
export function recordsKeyAnswerFor(
  identity: Identity,
  request: RecordsKeyRequest,
  seats: AccountSeats,
  at: number,
  vault?: VaultHolders,
  /** The account this wallet's saved keys pin for the company, or null when none is pinned or none can be read. */
  pinned: AccountAddress | null = null
): RecordsKeyAnswer {
  refuseARecordsKeyAsk(request, seats, vault, pinned);
  const companyKey = unlockKeyFor(identity, { ...request, kind: 'unlock' });
  let statement: RecordsKeyStatement;
  let entry: DirectoryEntryStatement | undefined;
  try {
    statement = signRecordsKey(identity, request.company, request.account, companyKey, request.seat);
    if (request.signingKey !== undefined) {
      entry = signDirectoryEntry(
        identity,
        request.company,
        request.account,
        companyKey,
        request.signingKey,
        request.seat
      );
    }
  } finally {
    companyKey.fill(0);
  }
  return Object.freeze({
    schema: RECORDS_KEY_ANSWER_SCHEMA,
    origin: request.requester.origin,
    company: request.company,
    account: request.account,
    nonce: request.nonce,
    at,
    committeeKey: committeeKeyFor(identity, request.company) as { tag: string; value: string },
    statement,
    seats: Object.freeze({
      committee: frozenKeys(seats.committee),
      threshold: seats.threshold,
      seats: Object.freeze([...seats.seats])
    }),
    ...(request.vault === undefined || vault === undefined
      ? {}
      : {
          vault: Object.freeze({
            vault: vault.vault,
            account: vault.account,
            committee: frozenKeys(vault.committee),
            threshold: vault.threshold
          })
        }),
    ...(entry === undefined ? {} : { entry })
  });
}

export type RecordsKeyRead =
  | {
      readonly ok: true;
      readonly committeeKey: { readonly tag: string; readonly value: string };
      readonly statement: RecordsKeyStatement;
      readonly seats: AccountSeats;
      /** Who holds the vault the ask named, as the wallet read it; null when the ask named none. */
      readonly vault: VaultHolders | null;
      /** This signer's directory entry, signed in the same press; null when the ask named no filing key. */
      readonly entry: DirectoryEntryStatement | null;
      readonly at: number;
    }
  | {
      readonly ok: false;
      readonly code: 'not-an-answer' | 'origin-mismatch' | 'nonce-mismatch' | 'other-company' | 'not-signed';
      readonly says: string;
    };

/** Whether a value read off an answer carries a records-key statement's three parts as text. */
const isRecordsKeyStatement = (v: unknown): v is RecordsKeyStatement =>
  isRecord(v) && typeof v.recordsKey === 'string' && typeof v.seat === 'string' && typeof v.signature === 'string';

/** Whether a value read off an answer carries a directory entry's five parts as text. */
const isDirectoryEntry = (v: unknown): v is DirectoryEntryStatement =>
  isRecord(v) &&
  typeof v.account === 'string' &&
  typeof v.signingKey === 'string' &&
  typeof v.wrappingKey === 'string' &&
  typeof v.seat === 'string' &&
  typeof v.signature === 'string';

/** Who holds a vault, as an answer carries it, or null for a shape no wallet writes. */
const readVaultHolders = (value: unknown): VaultHolders | null => {
  const v = value;
  if (
    !isRecord(v) ||
    !isHex64(v.vault) ||
    !isHex64(v.account) ||
    !Array.isArray(v.committee) ||
    !wholeAtLeast(v.threshold, 0)
  )
    return null;
  const committee: { tag: string; value: string }[] = [];
  for (const k of v.committee) {
    const key = readCommitteeKey(k);
    if (key === null) return null;
    committee.push({ tag: key.tag, value: key.value });
  }
  return Object.freeze({
    vault: v.vault,
    account: v.account,
    committee: Object.freeze(committee),
    threshold: v.threshold
  });
};

/** The answer, refused unless it is a records-key answer to this request, from this origin, for this company. */
function addressedHere(
  message: unknown,
  expecting: Parameters<typeof readRecordsKeyAnswer>[1]
): { readonly body: Readonly<Record<string, unknown>> } | RecordsKeyRead {
  const body = message;
  if (!isRecord(body) || body.schema !== RECORDS_KEY_ANSWER_SCHEMA) {
    return { ok: false, code: 'not-an-answer', says: 'that is not a signed records key.' };
  }
  if (body.origin !== expecting.atOrigin) {
    return {
      ok: false,
      code: 'origin-mismatch',
      says: `this was signed for ${String(body.origin)} and arrived at ${expecting.atOrigin}. It is refused.`
    };
  }
  if (body.nonce !== expecting.expectingNonce) {
    return { ok: false, code: 'nonce-mismatch', says: 'this answers a different request from the one that was sent.' };
  }
  if (readCompanyLabel(body.company) !== expecting.company || readAccountAddress(body.account) !== expecting.account) {
    return {
      ok: false,
      code: 'other-company',
      says: 'this signs a records key for a different company from the one asked about. It is refused.'
    };
  }
  return { body };
}

/** This signer's directory entry when the ask named a filing key, refused unless signed for this company, key and seat. */
function entryReadHere(
  body: Readonly<Record<string, unknown>>,
  expecting: Parameters<typeof readRecordsKeyAnswer>[1],
  committeeKey: NonNullable<ReturnType<typeof readCommitteeKey>>,
  statement: RecordsKeyStatement
): { readonly entry: DirectoryEntryStatement | null } | RecordsKeyRead {
  let entry: DirectoryEntryStatement | null = null;
  if (expecting.signingKey !== undefined) {
    const e = body.entry;
    if (
      !isDirectoryEntry(e) ||
      e.signingKey !== expecting.signingKey ||
      e.seat !== expecting.seat ||
      e.wrappingKey !== statement.recordsKey ||
      !directoryEntrySignedBy(expecting.company, expecting.account, committeeKey, e)
    ) {
      return {
        ok: false,
        code: 'not-signed',
        says: 'this answer does not carry your directory entry signed by your wallet for this company, your filing key and your seat. It is refused.'
      };
    }
    entry = Object.freeze({
      account: e.account,
      signingKey: e.signingKey,
      wrappingKey: e.wrappingKey,
      seat: e.seat,
      signature: e.signature
    });
  }
  return { entry };
}

/**
 * Reads a records-key answer on the page against the page's own expectations; what the seats and committee key are
 * worth is decided by whoever checks a secret's readers against them.
 */
export function readRecordsKeyAnswer(
  message: unknown,
  expecting: {
    readonly atOrigin: string;
    readonly expectingNonce: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly seat: string;
    /** The vault the ask named, when it named one: the answer must carry who holds exactly that vault. */
    readonly vault?: string;
    /** The filing key the ask named, when it named one: the answer must carry the entry signed for exactly it. */
    readonly signingKey?: string;
  }
): RecordsKeyRead {
  const addressed = addressedHere(message, expecting);
  if (!('body' in addressed)) return addressed;
  const { body } = addressed;
  const committeeKey = readCommitteeKey(body.committeeKey);
  const statement = body.statement;
  const seats = readSeats(body.seats);
  const vault = expecting.vault === undefined ? null : readVaultHolders(body.vault);
  if (expecting.vault !== undefined && (vault === null || vault.vault !== expecting.vault)) {
    return {
      ok: false,
      code: 'not-an-answer',
      says: 'that answer does not say who holds the vault that was asked about.'
    };
  }
  if (
    committeeKey === null ||
    seats === null ||
    typeof body.at !== 'number' ||
    !Number.isSafeInteger(body.at) ||
    typeof statement !== 'object' ||
    statement === null
  ) {
    return { ok: false, code: 'not-an-answer', says: 'that is not a signed records key.' };
  }
  if (
    !isRecordsKeyStatement(statement) ||
    statement.seat !== expecting.seat ||
    !recordsKeySignedBy(expecting.company, expecting.account, committeeKey, statement)
  ) {
    return {
      ok: false,
      code: 'not-signed',
      says: 'this answer does not carry your records key signed by your wallet for this company and your seat. It is refused.'
    };
  }
  const read = entryReadHere(body, expecting, committeeKey, statement);
  if ('ok' in read) return read;
  const { entry } = read;
  return {
    ok: true,
    committeeKey: { tag: committeeKey.tag, value: committeeKey.value },
    statement: Object.freeze({
      recordsKey: statement.recordsKey,
      seat: statement.seat,
      signature: statement.signature
    }),
    seats,
    vault,
    entry,
    at: body.at
  };
}
