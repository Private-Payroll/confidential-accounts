import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import type { Identity } from '../keys/derivation.js';
import { Purposes } from '../keys/derivation.js';
import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';

/**
 * Locks a piece so that only one wallet opens it. It is locked to a recovery key, which is not a payment address:
 * the platform gives no way to open bytes sealed to one of those.
 */

/** The sealed form: version, ephemeral public key, nonce, ciphertext+tag. */
const VERSION = 1;
const EPHEMERAL_BYTES = 32;
const NONCE_BYTES = 24;
const HEADER = 1 + EPHEMERAL_BYTES + NONCE_BYTES;

export type LockFailure =
  | 'not-a-recovery-key'
  | 'locked-to-itself'
  | 'will-not-open-where-it-is'
  | 'not-sealed-by-this-library'
  | 'wrong-key'
  | 'damaged';

export class LockError extends Error {
  readonly code: LockFailure;
  constructor(code: LockFailure, message: string) {
    super(message);
    this.name = 'LockError';
    this.code = code;
  }
}

export interface RecoveryKeypair {
  /** Published. Shown to whoever is locking a piece for this wallet. */
  readonly publicKey: string;
  readonly secretKey: Uint8Array;
}

/**
 * The keypair this wallet opens locked pieces with. It is worked out each time, so there is nothing to keep or to
 * lose.
 */
export function recoveryKeypair(identity: Identity, index = 0): RecoveryKeypair {
  const secretKey = identity.authority(Purposes.Recovery, index);
  return Object.freeze({
    publicKey: toBase64Url(x25519.getPublicKey(secretKey)),
    secretKey
  });
}

/** What somebody publishes so a piece can be locked to their wallet. */
export const recoveryKeyOf = (identity: Identity, index = 0): string => recoveryKeypair(identity, index).publicKey;

function readPublicKey(published: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(published.trim());
  } catch (e) {
    throw new LockError(
      'not-a-recovery-key',
      `that is not a recovery key: ${e instanceof Error ? e.message : String(e)}`
    );
  }
  if (bytes.length !== EPHEMERAL_BYTES) {
    throw new LockError(
      'not-a-recovery-key',
      `a recovery key is ${EPHEMERAL_BYTES} bytes; that one is ${bytes.length}. ` +
        'A payment address is not a recovery key: they are different things and ' +
        'nothing should ever be paid to this one.'
    );
  }
  return bytes;
}

/**
 * Locks a piece so that only the holder of that recovery key opens it. A fresh key is used each time, so the same
 * piece locked twice gives two values and nobody watching can tell.
 * @throws LockError
 */
export function lockPiece(piece: Uint8Array, toRecoveryKey: string, ownRecoveryKey: string): Uint8Array {
  /* Checked here, the only way to lock: a set locked to the wallet's own key opens only with what it is there to
   * recover. */
  checkLockPlan([toRecoveryKey], ownRecoveryKey);
  const theirPublic = readPublicKey(toRecoveryKey);
  const ephemeral = x25519.keygen();
  const shared = x25519.getSharedSecret(ephemeral.secretKey, theirPublic);

  /* Both public keys go into the key, so a sealed piece cannot be pointed at somebody else by whoever can change
   * where it is kept. */
  const key = hkdf(sha256, shared, undefined, info(ephemeral.publicKey, theirPublic), 32);
  /* The key is fresh for each lock, so the random nonce is not what makes this safe; it covers a later change that
   * would use a key twice. */
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = xchacha20poly1305(key, nonce).encrypt(piece);

  const out = new Uint8Array(HEADER + sealed.length);
  out[0] = VERSION;
  out.set(ephemeral.publicKey, 1);
  out.set(nonce, 1 + EPHEMERAL_BYTES);
  out.set(sealed, HEADER);
  return out;
}

/** Open a piece locked to this wallet's recovery key. */
export function unlockPiece(locked: Uint8Array, keypair: RecoveryKeypair): Uint8Array {
  if (locked.length <= HEADER) {
    throw new LockError(
      'not-sealed-by-this-library',
      `a locked piece is at least ${HEADER + 1} bytes; that one is ${locked.length}.`
    );
  }
  if (locked[0] !== VERSION) {
    throw new LockError(
      'not-sealed-by-this-library',
      `this was locked in format ${locked[0]} and this library reads format ${VERSION}.`
    );
  }

  const ephemeralPublic = locked.slice(1, 1 + EPHEMERAL_BYTES);
  const nonce = locked.slice(1 + EPHEMERAL_BYTES, HEADER);
  const body = locked.slice(HEADER);

  const ourPublic = x25519.getPublicKey(keypair.secretKey);
  const shared = x25519.getSharedSecret(keypair.secretKey, ephemeralPublic);
  const key = hkdf(sha256, shared, undefined, info(ephemeralPublic, ourPublic), 32);

  try {
    return xchacha20poly1305(key, nonce).decrypt(body);
  } catch {
    /* One message for both causes: the tag cannot tell the wrong wallet from a damaged piece. */
    throw new LockError(
      'wrong-key',
      'this piece does not open with this wallet. Either it was locked for a ' +
        'different one, or it has been altered since: the seal cannot tell those ' +
        'apart, and either way it will not open.'
    );
  }
}

/**
 * Refuses a piece locked to the wallet's own recovery key: it is no second holder, since it opens only with the
 * secret it is there to recover.
 * @throws LockError
 */
export function checkLockPlan(lockedTo: readonly (string | null | undefined)[], ownRecoveryKey: string): void {
  const own = ownRecoveryKey.trim();
  for (const key of lockedTo) {
    if (key && key.trim() === own) {
      throw new LockError(
        'locked-to-itself',
        'this piece would be locked to the account it is meant to recover, so the ' +
          'only thing that could open it is the thing being recovered. Lock it to ' +
          'somebody else, or to nothing at all.'
      );
    }
  }
}

/**
 * Proves that a piece opens as it will be stored, locked. Only its holder can open it, so `open` is theirs to give.
 * @throws LockError
 */
export async function proveStoredPieceOpens(
  stored: Uint8Array,
  expected: Uint8Array,
  open: (locked: Uint8Array) => Promise<Uint8Array> | Uint8Array
): Promise<void> {
  let opened: Uint8Array;
  try {
    opened = await open(stored);
  } catch (e) {
    throw new LockError(
      'will-not-open-where-it-is',
      `this piece does not open where it has been put: ${e instanceof Error ? e.message : String(e)}`
    );
  }
  const same = opened.length === expected.length && opened.every((byte, i) => byte === expected[i]);
  if (!same) {
    throw new LockError(
      'will-not-open-where-it-is',
      'this piece opens into something that is not the piece that was cut. It has ' + 'not been recorded as placed.'
    );
  }
}

/* Says what the key is for. A change to it is a change of the format. */
function info(ephemeralPublic: Uint8Array, recipientPublic: Uint8Array): Uint8Array {
  const label = new TextEncoder().encode(`midnight-identity/piece-lock/v${VERSION}/`);
  const out = new Uint8Array(label.length + ephemeralPublic.length + recipientPublic.length);
  out.set(label, 0);
  out.set(ephemeralPublic, label.length);
  out.set(recipientPublic, label.length + ephemeralPublic.length);
  return out;
}
