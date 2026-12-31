import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import type { Secret } from '../keys/derivation.js';
import { SECRET_BYTES } from '../keys/derivation.js';
import { fromBase64Url, sameBytes, toBase64Url } from '../passkey/bytes.js';

/**
 * Brings a wallet's keys to a new device by codes. The old one commits to its key before the new one chooses a
 * nonce, so nobody in between can make the numbers match; nothing is sealed until they are compared.
 */

const VERSION = 1;
const KEY_BYTES = 32;
const NONCE_BYTES = 24;
const SAS_NONCE_BYTES = 16;
/** Long enough that guessing is hopeless, short enough to be a QR code. */
export const PAIRING_TTL_MS = 3 * 60 * 1000;

export type PairingFailure =
  | 'not-an-offer'
  | 'expired'
  | 'lives-too-long'
  | 'already-used'
  | 'out-of-order'
  | 'commitment-broken'
  | 'digits-do-not-match'
  | 'will-not-open'
  | 'secret-wrong-length';

export class PairingError extends Error {
  readonly code: PairingFailure;
  constructor(code: PairingFailure, message: string) {
    super(message);
    this.name = 'PairingError';
    this.code = code;
  }
}

/** What the new device keeps to itself. The secret key inside never leaves it. */
export interface PairingRequest {
  readonly secretKey: Uint8Array;
  /** The string that becomes a QR code. Safe to display. */
  readonly code: string;
  readonly expiresAt: number;
  /** What the old device committed to, once it has. */
  readonly commitment: string | null;
  /** The nonce this device chose in answer. Fixes the digits. */
  readonly nonce: string | null;
  /** One use. A request that has produced a secret will not produce another. */
  readonly used: boolean;
}

const info = (ephemeralPublic: Uint8Array, devicePublic: Uint8Array): Uint8Array =>
  joined(`midnight-identity/pairing/v${VERSION}/`, ephemeralPublic, devicePublic);

/**
 * What the old device keeps to itself between committing and revealing. It answers one nonce, once, spent in
 * place so no caller can use an old copy. It is never written down: it holds a secret key.
 */
export class PendingOffer {
  readonly ephemeralSecret: Uint8Array;

  readonly ephemeralPublic: Uint8Array;

  readonly theirPublicKey: Uint8Array;

  readonly commitment: string;

  readonly expiresAt: number;

  private answered: string | null = null;

  constructor(parts: {
    ephemeralSecret: Uint8Array;
    ephemeralPublic: Uint8Array;
    theirPublicKey: Uint8Array;
    commitment: string;
    expiresAt: number;
  }) {
    this.ephemeralSecret = parts.ephemeralSecret;
    this.ephemeralPublic = parts.ephemeralPublic;
    this.theirPublicKey = parts.theirPublicKey;
    this.commitment = parts.commitment;
    this.expiresAt = parts.expiresAt;
  }

  /** The one nonce this offer will ever answer. Null until it has. */
  get answeredNonce(): string | null {
    return this.answered;
  }

  /** Spends it. A second call throws, whatever the caller kept a reference to. */
  answerOnce(nonce: string): void {
    if (this.answered !== null) {
      throw new PairingError(
        'already-used',
        'this device has already shown a number for this pairing. Start again rather ' +
          'than answering twice: being asked twice is what somebody in the middle ' +
          'has to do.'
      );
    }
    this.answered = nonce;
  }
}

/** Step two: what the old device sends after scanning. Reveals nothing. */
export interface Commitment {
  readonly commitment: string;
}

/**
 * What the old device reveals, and the number it shows. The number is never sent: each device works it out, and a
 * person compares the two.
 */
export interface Reveal {
  /** Sent to the other device. */
  readonly ephemeralPublic: string;
  /** Shown on THIS device's screen. Not sent anywhere. */
  readonly digits: string;
}

/** Step six: the keys themselves, produced only after the person confirms. */
export interface SealedKeys {
  readonly sealed: string;
}

interface Code {
  readonly publicKey: Uint8Array;
  readonly expiresAt: number;
}

/* ---------- step 1, on the NEW device ---------- */

export function askToPair(now: number, ttlMs: number = PAIRING_TTL_MS): PairingRequest {
  const keys = x25519.keygen();
  const expiresAt = now + Math.max(1, Math.min(ttlMs, PAIRING_TTL_MS));
  return Object.freeze({
    secretKey: keys.secretKey,
    code: encodeCode({ publicKey: keys.publicKey, expiresAt }),
    expiresAt,
    commitment: null,
    nonce: null,
    used: false
  });
}

/* ---------- step 2, on the OLD device: scan and commit ---------- */

export function beginOffer(
  code: string,
  now: number
): { readonly pending: PendingOffer; readonly message: Commitment } {
  const scanned = decodeCode(code);
  if (now >= scanned.expiresAt) {
    throw new PairingError(
      'expired',
      'that code has expired. Ask the new device for a fresh one: they last a few ' +
        'minutes on purpose, so a photograph taken earlier is worth nothing.'
    );
  }
  /* How long a code lasts is held by the device that scans it: the time inside was written by the side there is no
   * reason to trust. */
  if (scanned.expiresAt - now > PAIRING_TTL_MS) {
    throw new PairingError(
      'lives-too-long',
      'that code claims to be valid for far longer than a pairing code should be. ' +
        'Ask the other device for a fresh one.'
    );
  }

  /* A fresh random key, made from nothing the other side sent: otherwise whoever photographed the code could open
   * what is sealed. */
  const ephemeral = x25519.keygen();
  const commitment = toBase64Url(sha256(joined(`midnight-identity/pairing-commit/v${VERSION}/`, ephemeral.publicKey)));

  return {
    pending: new PendingOffer({
      ephemeralSecret: ephemeral.secretKey,
      ephemeralPublic: ephemeral.publicKey,
      theirPublicKey: scanned.publicKey,
      commitment,
      expiresAt: scanned.expiresAt
    }),
    message: Object.freeze({ commitment })
  };
}

/* ---------- step 3, on the NEW device: answer with a nonce ---------- */

export function answerCommitment(
  request: PairingRequest,
  message: Commitment,
  now: number
): { readonly request: PairingRequest; readonly nonce: string } {
  alive(request, now);
  if (request.commitment) {
    throw new PairingError(
      'out-of-order',
      'this pairing has already had an answer. Start a new one rather than ' +
        'letting a second device join a conversation already in progress.'
    );
  }
  if (!message?.commitment) {
    throw new PairingError('not-an-offer', 'that is not a commitment.');
  }
  /* Random, and it must be: a nonce that could be guessed lets the other side work towards a number. */
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(SAS_NONCE_BYTES)));
  return {
    request: Object.freeze({ ...request, commitment: message.commitment, nonce }),
    nonce
  };
}

/* ---------- step 4, on the OLD device: reveal and show the number ---------- */

export function revealAndShow(pending: PendingOffer, nonce: string, now: number): Reveal {
  if (now >= pending.expiresAt) {
    throw new PairingError('expired', 'this pairing has expired. Start it again.');
  }
  if (!nonce || fromBase64Url(nonce).length < SAS_NONCE_BYTES) {
    throw new PairingError(
      'not-an-offer',
      `the other device answered with ${nonce ? 'too little' : 'nothing'} to fix the ` + 'number by. Start again.'
    );
  }
  /* One answer, ever: a second nonce would let the other side ask until the numbers match. */
  pending.answerOnce(nonce);
  return Object.freeze({
    ephemeralPublic: toBase64Url(pending.ephemeralPublic),
    digits: digitsFor(pending.ephemeralPublic, pending.theirPublicKey, nonce)
  });
}

/* ---------- step 5, on the NEW device: check, then show the same number ---------- */

/**
 * The number the new device shows, once the key revealed is the one committed to.
 * @throws PairingError
 */
export function checkAndShow(request: PairingRequest, revealedKey: string, now: number): string {
  alive(request, now);
  if (!request.commitment || !request.nonce) {
    throw new PairingError('out-of-order', 'nothing has been committed to yet, so there is nothing to reveal.');
  }

  const ephemeralPublic = readKey(revealedKey, 'the revealed key');
  const recomputed = toBase64Url(sha256(joined(`midnight-identity/pairing-commit/v${VERSION}/`, ephemeralPublic)));
  if (recomputed !== request.commitment) {
    throw new PairingError(
      'commitment-broken',
      'the other device revealed a different key from the one it committed to. ' +
        'Stop: that is what somebody sitting in the middle has to do.'
    );
  }

  const ours = x25519.getPublicKey(request.secretKey);
  return digitsFor(ephemeralPublic, ours, request.nonce);
}

/* ---------- step 6, on the OLD device: only now, after the person confirms ---------- */

/**
 * Seals the secret for the new device. Called only once the person has compared the numbers.
 * @throws PairingError
 */
export function sealKeys(pending: PendingOffer, secret: Secret, now: number): SealedKeys {
  if (now >= pending.expiresAt) {
    throw new PairingError('expired', 'this pairing has expired. Start it again.');
  }
  /* Nothing is sealed before a number was shown. */
  if (pending.answeredNonce === null) {
    throw new PairingError(
      'out-of-order',
      'no number has been shown for this pairing yet, so nobody can have confirmed ' + 'it. Reveal first.'
    );
  }
  if (secret?.length !== SECRET_BYTES) {
    throw new PairingError(
      'secret-wrong-length',
      `a secret is ${SECRET_BYTES} bytes; got ${secret?.length ?? 'nothing'}.`
    );
  }
  const shared = x25519.getSharedSecret(pending.ephemeralSecret, pending.theirPublicKey);
  const key = hkdf(sha256, shared, undefined, info(pending.ephemeralPublic, pending.theirPublicKey), 32);
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const body = xchacha20poly1305(key, nonce).encrypt(secret);

  const sealed = new Uint8Array(1 + NONCE_BYTES + body.length);
  sealed[0] = VERSION;
  sealed.set(nonce, 1);
  sealed.set(body, 1 + NONCE_BYTES);
  return Object.freeze({ sealed: toBase64Url(sealed) });
}

/* ---------- step 7, on the NEW device: open it ---------- */

export function acceptKeys(
  request: PairingRequest,
  revealedKey: string,
  keys: SealedKeys,
  confirmedDigits: string,
  now: number
): { readonly secret: Secret; readonly request: PairingRequest } {
  /* `confirmedDigits` is what the person read off the other screen: the number passes between the devices through
   * them alone. */
  const digits = checkAndShow(request, revealedKey, now);
  if (digits !== (confirmedDigits ?? '').trim()) {
    throw new PairingError(
      'digits-do-not-match',
      `this device is showing ${digits}. Stop unless the other one shows the same.`
    );
  }

  const sealed = readBytes(keys?.sealed, 'the sealed keys');
  if (sealed.length <= 1 + NONCE_BYTES || sealed[0] !== VERSION) {
    throw new PairingError('not-an-offer', 'that is not something this library sealed.');
  }

  const ephemeralPublic = readKey(revealedKey, 'the revealed key');
  const ours = x25519.getPublicKey(request.secretKey);
  const shared = x25519.getSharedSecret(request.secretKey, ephemeralPublic);
  const key = hkdf(sha256, shared, undefined, info(ephemeralPublic, ours), 32);

  let secret: Uint8Array;
  try {
    secret = xchacha20poly1305(key, sealed.slice(1, 1 + NONCE_BYTES)).decrypt(sealed.slice(1 + NONCE_BYTES));
  } catch {
    throw new PairingError(
      'will-not-open',
      'this will not open on this device. It was sealed for a different code, or it ' + 'has been altered on the way.'
    );
  }
  if (secret.length !== SECRET_BYTES) {
    throw new PairingError('will-not-open', `this carried ${secret.length} bytes rather than ${SECRET_BYTES}.`);
  }
  return { secret, request: Object.freeze({ ...request, used: true }) };
}

/**
 * The number both screens show: two digits of a hash of both public keys and the nonce, chosen after the old
 * device committed. Somebody in between has one chance in a hundred.
 */
export function digitsFor(a: Uint8Array, b: Uint8Array, nonce: string): string {
  const label = new TextEncoder().encode(`midnight-identity/pairing-digits/v${VERSION}/`);
  const salt = fromBase64Url(nonce);
  const material = new Uint8Array(label.length + a.length + b.length + salt.length);
  material.set(label, 0);
  material.set(a, label.length);
  material.set(b, label.length + a.length);
  material.set(salt, label.length + a.length + b.length);
  const digest = sha256(material);
  return String(new DataView(digest.buffer, digest.byteOffset).getUint16(0, false) % 100).padStart(2, '0');
}

/* ---------- plumbing ---------- */

function alive(request: PairingRequest, now: number): void {
  if (request.used) {
    throw new PairingError(
      'already-used',
      'this pairing has already handed over the keys once. Start another one: ' +
        'a code that works twice is a code worth stealing.'
    );
  }
  if (now >= request.expiresAt) {
    throw new PairingError('expired', 'this pairing has expired. Start it again.');
  }
}

function readBytes(value: string | undefined, what: string): Uint8Array {
  try {
    return fromBase64Url((value ?? '').trim());
  } catch (e) {
    throw new PairingError('not-an-offer', `${what} is not readable: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function readKey(value: string | undefined, what: string): Uint8Array {
  const bytes = readBytes(value, what);
  if (bytes.length !== KEY_BYTES) {
    throw new PairingError('not-an-offer', `${what} is ${bytes.length} bytes, not ${KEY_BYTES}.`);
  }
  return bytes;
}

function joined(label: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const head = new TextEncoder().encode(label);
  const total = parts.reduce((n, p) => n + p.length, head.length);
  const out = new Uint8Array(total);
  out.set(head, 0);
  let at = head.length;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function encodeCode(code: Code): string {
  const out = new Uint8Array(1 + KEY_BYTES + 8);
  out[0] = VERSION;
  out.set(code.publicKey, 1);
  new DataView(out.buffer).setBigUint64(1 + KEY_BYTES, BigInt(code.expiresAt), false);
  return toBase64Url(out);
}

function decodeCode(code: string): Code {
  const bytes = readBytes(code, 'that pairing code');
  if (bytes.length !== 1 + KEY_BYTES + 8) {
    throw new PairingError(
      'not-an-offer',
      `a pairing code is ${1 + KEY_BYTES + 8} bytes; that one is ${bytes.length}.`
    );
  }
  if (bytes[0] !== VERSION) {
    throw new PairingError('not-an-offer', `that code is format ${bytes[0]} and this device reads format ${VERSION}.`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    publicKey: bytes.slice(1, 1 + KEY_BYTES),
    expiresAt: Number(view.getBigUint64(1 + KEY_BYTES, false))
  };
}

/** Exported for the tests that prove neither side can choose the digits. */
export const publicKeyOf = (secretKey: Uint8Array): Uint8Array => x25519.getPublicKey(secretKey);
export { sameBytes };
