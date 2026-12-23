/** Codes two people compare by eye, standing in for an address or a key nobody could recognise. Nothing commits to one before
 * it is shown, so its width is the whole defence: never show one shortened, and never derive a key from one. */
import { sha256 } from '@noble/hashes/sha2.js';

import type { AccountAddress, CompanyLabel } from './company-label.js';
import { readAccountAddress, readCompanyLabel } from './company-label.js';

/** Crockford's base32, upper case: no `I`, `L`, `O` or `U`, so nothing reads as one/ell, zero/oh or a word of a phrase. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Twenty symbols of five bits. A forger must hit one given value, which at 100 bits no hardware ever built can do. */
const SYMBOLS = 20;

/** Read in fours, the way anybody reads a long number aloud. */
const GROUP = 4;

/** Each kind of code has its own domain, so the same twenty characters never mean two things. None may ever change: a code that
 * moved would be one nobody could confirm twice. */
const COMPANY_DOMAIN = 'midnight-identity/company-fingerprint/v2/';

/** What a receiving address is rendered under, in the wallet that shows it and on the device it arrives at. */
const RECEIVING_ADDRESS_LABEL = 'midnight-identity/receiving-address-fingerprint/v1/';

/** What a new seat's keys are fingerprinted under. */
const SEAT_KEY_LABEL = 'midnight-identity/seat-key-fingerprint/v1/';
/** What a payee's code is fingerprinted under. */
const PAYEE_CODE_LABEL = 'midnight-identity/payee-code-fingerprint/v1/';
/** What a reader's code is fingerprinted under. */
const READER_CODE_LABEL = 'midnight-identity/reader-code-fingerprint/v1/';

/** What is refused is a string that is no address at all: printable, unspaced and long enough. Its checksum, type and network
 * are checked where it is read (`wallet/address-shape.ts`), on both sides of every comparison. */
const RECEIVING_ADDRESS = /^[\x21-\x7e]{40,}$/u;

export class FingerprintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FingerprintError';
  }
}

/** The one place the width, the alphabet and the grouping are read, for every code and on both sides of a comparison. */
const render = (label: string, value: string): string => {
  const digest = sha256(new TextEncoder().encode(label + value));

  /* The top 100 bits: thirteen bytes carry 104, and the low four are dropped rather than folded in. */
  let bits = 0n;
  for (let i = 0; i < 13; i += 1) bits = (bits << 8n) | BigInt(digest[i]!);
  bits >>= 4n;

  const symbols: string[] = new Array<string>(SYMBOLS);
  for (let i = SYMBOLS - 1; i >= 0; i -= 1) {
    symbols[i] = ALPHABET[Number(bits & 31n)]!;
    bits >>= 5n;
  }

  const groups: string[] = [];
  for (let i = 0; i < SYMBOLS; i += GROUP) groups.push(symbols.slice(i, i + GROUP).join(''));
  return groups.join('-');
};

/**
 * A code as somebody pasted it, put back into the one spelling: a comparison that failed on a stray space would send an
 * admin looking for an attacker who is not there.
 *
 * @returns null for anything that is not a whole code, so a screen can say so while the person is still there
 */
export function tidyFingerprint(typed: string): string | null {
  if (typeof typed !== 'string') return null;
  const symbols = typed.toUpperCase().replace(/[^0-9A-Z]/gu, '');
  if (symbols.length !== SYMBOLS) return null;
  if ([...symbols].some((c) => !ALPHABET.includes(c))) return null;
  const groups: string[] = [];
  for (let i = 0; i < SYMBOLS; i += GROUP) groups.push(symbols.slice(i, i + GROUP));
  return groups.join('-');
}

/**
 * The code of one company: its label and its account's address together, since another account can be deployed carrying the
 * same label. The address may arrive in either case.
 *
 * @throws FingerprintError when either is not what it should be
 */
export function companyFingerprint(company: CompanyLabel, account: AccountAddress): string {
  const label = readCompanyLabel(company);
  if (label === null) {
    throw new FingerprintError("a company fingerprint is computed from a company's label, and that is not one.");
  }
  const at = readAccountAddress(account);
  if (at === null) {
    throw new FingerprintError(
      "a company fingerprint covers the company's label and the address of its account together, " +
        'and what was given as the account is not an address.'
    );
  }
  return render(COMPANY_DOMAIN, `${label}/${at}`);
}

/**
 * The code of a receiving address, worked out by the wallet that discloses it and by the admin it reaches. It matches when the
 * address that arrived is the one shown; it does not say the right person was invited.
 *
 * @throws FingerprintError for a string that is not an address
 */
export function addressFingerprint(address: string): string {
  if (typeof address !== 'string' || !RECEIVING_ADDRESS.test(address)) {
    throw new FingerprintError(
      'this code is computed from the address money would be sent to, and that is not an ' + 'address.'
    );
  }
  return render(RECEIVING_ADDRESS_LABEL, address.toLowerCase());
}

/**
 * The code of a new seat's keys, shown by the joiner's device and worked out by every device about to seat them, so keys
 * swapped on the way are seen.
 *
 * @throws FingerprintError unless all three are given
 */
export function seatKeyFingerprint(keys: {
  readonly signingPublicKey: string;
  readonly wrappingPublicKey: string;
  readonly leafCommitment: string;
}): string {
  const parts = [keys?.signingPublicKey, keys?.wrappingPublicKey, keys?.leafCommitment];
  if (!parts.every((k) => typeof k === 'string' && /^[0-9a-fA-F]{64}$/u.test(k))) {
    throw new FingerprintError(
      "a seat's fingerprint is worked out from its two public keys and its leaf, and those given are not all three."
    );
  }
  return render(SEAT_KEY_LABEL, parts.map((k) => (k as string).toLowerCase()).join('/'));
}

/**
 * The code of a payee's code: the wallet that signed it, the address money goes to and the key their payslips are sealed to,
 * so one swapped on the way is seen even where the address is the same.
 *
 * @throws FingerprintError unless all three are given
 */
export function payeeCodeFingerprint(code: {
  readonly committeeKey: { readonly value: string };
  readonly parts: { readonly address: string; readonly payslipKey: string };
}): string {
  const signer = code?.committeeKey?.value;
  const address = code?.parts?.address;
  const payslipKey = code?.parts?.payslipKey;
  if (
    typeof signer !== 'string' ||
    !/^[0-9a-fA-F]{64,}$/u.test(signer) ||
    typeof address !== 'string' ||
    !RECEIVING_ADDRESS.test(address) ||
    typeof payslipKey !== 'string' ||
    !/^[0-9a-fA-F]{64}$/u.test(payslipKey)
  ) {
    throw new FingerprintError(
      "a payee's code fingerprint is worked out from the wallet that signed it, its address and its payslip key, and those given are not all three."
    );
  }
  return render(PAYEE_CODE_LABEL, [signer.toLowerCase(), address.toLowerCase(), payslipKey.toLowerCase()].join('/'));
}

/**
 * The code of a reader's code: the wallet that signed it, the person it names and the key read grants are wrapped to, so one
 * swapped on the way is seen.
 *
 * @throws FingerprintError unless all three are given
 */
export function readerCodeFingerprint(code: {
  readonly committeeKey: { readonly value: string };
  readonly person: string;
  readonly parts: { readonly readerKey: string };
}): string {
  const signer = code?.committeeKey?.value;
  const person = code?.person;
  const readerKey = code?.parts?.readerKey;
  if (
    typeof signer !== 'string' ||
    !/^[0-9a-fA-F]{64,}$/u.test(signer) ||
    typeof person !== 'string' ||
    !/^[A-Za-z0-9_-]{1,64}$/u.test(person) ||
    typeof readerKey !== 'string' ||
    !/^[0-9a-fA-F]{64}$/u.test(readerKey)
  ) {
    throw new FingerprintError(
      "a reader's code fingerprint is worked out from the wallet that signed it, the person it names and its key, and those given are not all three."
    );
  }
  return render(READER_CODE_LABEL, [signer.toLowerCase(), person, readerKey.toLowerCase()].join('/'));
}
