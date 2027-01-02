/**
 * Brings a wallet to a new device by codes. The old one commits to its sealed answer before the new one chooses a nonce, so
 * somebody in between has one chance in a hundred that the numbers match; the wallet is sealed only after a person compared them.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

import type { Secret } from '../keys/derivation.js';
import { SECRET_BYTES } from '../keys/derivation.js';
import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';
import { decodeCode, encodeCode, PairingError, readAnswer, readBytes, VERSION } from './pairing-code.js';

export { PairingError, type PairingFailure } from './pairing-code.js';

const NONCE_BYTES = 24;
const SAS_NONCE_BYTES = 16;
/** How long a pairing has up to its numbers: a photograph taken earlier is then worth nothing. */
export const PAIRING_TTL_MS = 3 * 60 * 1000;
/** How long each side has for the last step, from when its person said that the numbers match. */
export const LAST_STEP_MS = 10 * 60 * 1000;

/** What the new device keeps to itself. The secret key inside never leaves it. */
export interface PairingRequest {
  readonly secretKey: Uint8Array;
  /** The key to show, as text. Safe to display. */
  readonly code: string;
  readonly expiresAt: number;
  /** What the old device committed to, once it has. */
  readonly commitment: string | null;
  /** The nonce this device chose in answer. Fixes the digits. */
  readonly nonce: string | null;
  /** Whether its person said that both screens show the same number. */
  readonly isMatched: boolean;
}

/**
 * The secret keys that have already opened a wallet. Such a key opens no other, even from a copy of its request that a
 * caller kept.
 */
const spent = new WeakSet<Uint8Array>();

/** A label, then the whole answer and the whole key: the library's shared secret does not cover those two by itself. */
const over = (label: string, answer: Uint8Array, key: Uint8Array): Uint8Array =>
  concatBytes(utf8ToBytes(`midnight-identity/${label}/v${VERSION}/`), answer, key);
const commitmentTo = (answer: Uint8Array, key: Uint8Array): string =>
  toBase64Url(sha256(over('pairing-commit', answer, key)));
/** The key that the wallet is sealed under. Whoever has it, or the secret it is made from, opens what the codes carry. */
const pairingKeyFrom = (pairingSecret: Uint8Array, answer: Uint8Array, key: Uint8Array): Uint8Array =>
  hkdf(sha256, pairingSecret, undefined, over('pairing', answer, key), 32);

const expired = (): PairingError => new PairingError('expired', 'this pairing has expired. Start it again.');

/**
 * What the old device keeps to itself between committing and sending. It answers one nonce, once, spent in place so that no
 * caller can use an old copy. It is never written down: it holds the shared secret.
 */
export class PendingOffer {
  /** The secret that only the key it was sealed to opens. It never leaves this class. */
  readonly #pairingSecret: Uint8Array;
  /** That secret, sealed. */
  readonly answer: Uint8Array;
  readonly theirPublicKey: Uint8Array;
  readonly commitment: string;
  #answered: string | null = null;
  readonly #numbersUntil: number;
  #lastStepUntil: number | null = null;

  constructor(
    pairingSecret: Uint8Array,
    parts: Pick<PendingOffer, 'answer' | 'theirPublicKey' | 'commitment' | 'expiresAt'>
  ) {
    this.#pairingSecret = pairingSecret;
    this.answer = parts.answer;
    this.theirPublicKey = parts.theirPublicKey;
    this.commitment = parts.commitment;
    this.#numbersUntil = parts.expiresAt;
  }

  /** When it ends: a while after the code was made, and later once its person said that the numbers match. */
  get expiresAt(): number {
    return this.#lastStepUntil ?? this.#numbersUntil;
  }

  /** The one nonce this offer will ever answer. Null until it has. */
  get answeredNonce(): string | null {
    return this.#answered;
  }

  /** Spends it. A second call throws, whatever the caller kept a reference to. */
  answerOnce(nonce: string): void {
    if (this.#answered !== null) {
      throw new PairingError(
        'already-used',
        'this device has already shown a number for this pairing. Start again rather ' +
          'than answering twice: being asked twice is what somebody in the middle ' +
          'has to do.'
      );
    }
    this.#answered = nonce;
  }

  /** The person says that both screens show one number. The time of the last step runs from the first time it is said. */
  saidToMatch(now: number): void {
    if (this.#answered === null)
      throw new PairingError('out-of-order', 'no number has been shown for this pairing yet. Reveal first.');
    if (this.#lastStepUntil !== null) return;
    if (now >= this.expiresAt) throw expired();
    this.#lastStepUntil = now + LAST_STEP_MS;
  }

  /** Seals for the new device: only once its person said that the numbers match, and while the last step lasts. */
  sealed(inside: Uint8Array, now: number): Uint8Array {
    if (this.#lastStepUntil === null)
      throw new PairingError('out-of-order', 'nobody has said yet that the two numbers match. Compare them first.');
    if (now >= this.#lastStepUntil) throw expired();
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const key = pairingKeyFrom(this.#pairingSecret, this.answer, this.theirPublicKey);
    return concatBytes(Uint8Array.of(VERSION), nonce, xchacha20poly1305(key, nonce).encrypt(inside));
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
  /** The sealed answer, sent to the other device. */
  readonly answer: string;
  /** Shown on THIS device's screen. Not sent anywhere. */
  readonly digits: string;
}

/** Step seven: the wallet and what goes with it, sealed only after the person confirms. */
export interface SealedKeys {
  readonly sealed: string;
}

/* ---------- step 1, on the NEW device ---------- */

export function askToPair(now: number, ttlMs: number = PAIRING_TTL_MS): PairingRequest {
  const keys = ml_kem768_x25519.keygen();
  const expiresAt = now + Math.max(1, Math.min(ttlMs, PAIRING_TTL_MS));
  return Object.freeze({
    secretKey: keys.secretKey,
    code: encodeCode({ publicKey: keys.publicKey, expiresAt }),
    expiresAt,
    commitment: null,
    nonce: null,
    isMatched: false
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

  /* A fresh random secret, made from nothing the other side sent: whoever photographed the code cannot open it. */
  let made: ReturnType<typeof ml_kem768_x25519.encapsulate>;
  try {
    made = ml_kem768_x25519.encapsulate(scanned.publicKey);
  } catch (cause) {
    throw new PairingError('not-an-offer', 'that code holds no key that a device makes.', { cause });
  }
  const { cipherText: answer } = made;
  const theirPublicKey = scanned.publicKey;
  const commitment = commitmentTo(answer, theirPublicKey);
  return {
    pending: new PendingOffer(made.sharedSecret, { answer, theirPublicKey, commitment, expiresAt: scanned.expiresAt }),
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
  if (now >= pending.expiresAt) throw expired();
  if (!nonce || fromBase64Url(nonce).length < SAS_NONCE_BYTES) {
    throw new PairingError(
      'not-an-offer',
      `the other device answered with ${nonce ? 'too little' : 'nothing'} to fix the ` + 'number by. Start again.'
    );
  }
  /* One answer, ever: a second nonce would let the other side ask until the numbers match. */
  pending.answerOnce(nonce);
  return Object.freeze({
    answer: toBase64Url(pending.answer),
    digits: digitsFor(pending.answer, pending.theirPublicKey, nonce)
  });
}

/* ---------- step 5, on the NEW device: check, then show the same number ---------- */

/**
 * The number the new device shows, once the answer revealed is the one committed to.
 * @throws PairingError
 */
export function checkAndShow(request: PairingRequest, revealed: string, now: number): string {
  alive(request, now);
  if (!request.commitment || !request.nonce) {
    throw new PairingError('out-of-order', 'nothing has been committed to yet, so there is nothing to reveal.');
  }

  const answer = readAnswer(revealed);
  const ours = ml_kem768_x25519.getPublicKey(request.secretKey);
  if (commitmentTo(answer, ours) !== request.commitment) {
    throw new PairingError(
      'commitment-broken',
      'the other device revealed a different answer from the one it committed to. ' +
        'Stop: that is what somebody sitting in the middle has to do.'
    );
  }
  return digitsFor(answer, ours, request.nonce);
}

/**
 * The person read the other screen's number and it is this one's too: only then may the wallet be opened here, and the time
 * of the last step begins.
 * @param typed what the person read off the other screen: the number passes between the devices through them alone.
 * @throws PairingError
 */
export function numbersMatch(request: PairingRequest, revealed: string, typed: string, now: number): PairingRequest {
  if (request.isMatched)
    throw new PairingError('out-of-order', 'the numbers of this pairing were said to match before.');
  if (checkAndShow(request, revealed, now) !== (typed ?? '').trim())
    // It never says this device's number: a person would copy it, and the comparison would confirm nothing.
    throw new PairingError(
      'digits-do-not-match',
      'the number typed is not the one this device worked out. Stop unless it was mistyped.'
    );
  return Object.freeze({ ...request, isMatched: true, expiresAt: now + LAST_STEP_MS });
}

/* ---------- step 6, on the OLD device: only now, after the person confirms ---------- */

/**
 * Seals the wallet for the new device, and the records that go with it, in one. Called only once the person has compared the
 * numbers.
 * @param bundle those records, whose bytes nothing here reads.
 * @throws PairingError
 */
export function sealKeys(pending: PendingOffer, secret: Secret, bundle: Uint8Array, now: number): SealedKeys {
  if (secret?.length !== SECRET_BYTES) {
    throw new PairingError(
      'secret-wrong-length',
      `a secret is ${SECRET_BYTES} bytes; got ${secret?.length ?? 'nothing'}.`
    );
  }
  return Object.freeze({ sealed: toBase64Url(pending.sealed(concatBytes(secret, bundle), now)) });
}

/* ---------- step 7, on the NEW device: open it ---------- */

/**
 * Opens what the old device sealed, once, for a request whose person said that the numbers match.
 * @throws PairingError
 */
export function acceptKeys(
  request: PairingRequest,
  revealed: string,
  keys: SealedKeys,
  now: number
): { readonly secret: Secret; readonly bundle: Uint8Array } {
  checkAndShow(request, revealed, now);
  if (!request.isMatched) {
    throw new PairingError('out-of-order', 'nobody has said yet that the two numbers match. Compare them first.');
  }
  const sealed = readBytes(keys?.sealed, 'the sealed wallet');
  if (sealed.length <= 1 + NONCE_BYTES || sealed[0] !== VERSION) {
    throw new PairingError('not-an-offer', 'that is not something this library sealed.');
  }
  const answer = readAnswer(revealed);
  let inside: Uint8Array;
  try {
    const pairingSecret = ml_kem768_x25519.decapsulate(answer, request.secretKey);
    const key = pairingKeyFrom(pairingSecret, answer, ml_kem768_x25519.getPublicKey(request.secretKey));
    inside = xchacha20poly1305(key, sealed.slice(1, 1 + NONCE_BYTES)).decrypt(sealed.slice(1 + NONCE_BYTES));
  } catch (cause) {
    throw new PairingError(
      'will-not-open',
      'this will not open on this device. It was sealed for a different code, or it ' + 'has been altered on the way.',
      { cause }
    );
  }
  if (inside.length < SECRET_BYTES) {
    throw new PairingError('will-not-open', `this carried ${inside.length} bytes, too few for a wallet.`);
  }
  spent.add(request.secretKey);
  return { secret: inside.slice(0, SECRET_BYTES), bundle: inside.slice(SECRET_BYTES) };
}

/**
 * The number both screens show: two digits of a hash of the whole answer, the whole key and the nonce, chosen after the old
 * device committed. Somebody in between has one chance in a hundred.
 */
export function digitsFor(answer: Uint8Array, key: Uint8Array, nonce: string): string {
  const digest = sha256(concatBytes(over('pairing-digits', answer, key), fromBase64Url(nonce)));
  return String(new DataView(digest.buffer, digest.byteOffset).getUint16(0, false) % 100).padStart(2, '0');
}

function alive(request: PairingRequest, now: number): void {
  if (spent.has(request.secretKey)) {
    throw new PairingError(
      'already-used',
      'this pairing has already handed over the wallet once. Start another one: ' +
        'a code that works twice is a code worth stealing.'
    );
  }
  if (now >= request.expiresAt) throw expired();
}
