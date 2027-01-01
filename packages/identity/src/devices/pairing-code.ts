/** How each part of a pairing is written, and why one is refused: a part that is not what it says is never guessed at. */
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';

/** The version of every part. A device of another version is refused: the one before this sealed under X25519 alone. */
export const VERSION = 2;

const { publicKey: KEY_BYTES = 0, cipherText: ANSWER_BYTES = 0 } = ml_kem768_x25519.lengths;
const EXPIRY_BYTES = 8;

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
  constructor(code: PairingFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PairingError';
    this.code = code;
  }
}

/** The new device's key as the old one reads it, and until when it may be answered. */
interface Code {
  readonly publicKey: Uint8Array;
  readonly expiresAt: number;
}

export function readBytes(value: string | undefined, what: string): Uint8Array {
  try {
    return fromBase64Url((value ?? '').trim());
  } catch (e) {
    throw new PairingError('not-an-offer', `${what} is not readable: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The old device's sealed answer. @throws PairingError when it is not as long as one */
export function readAnswer(value: string | undefined): Uint8Array {
  const bytes = readBytes(value, 'the answer');
  if (bytes.length !== ANSWER_BYTES)
    throw new PairingError('not-an-offer', `the answer is ${bytes.length} bytes, not ${ANSWER_BYTES}.`);
  return bytes;
}

export function encodeCode({ publicKey, expiresAt }: Code): string {
  const out = new Uint8Array(1 + KEY_BYTES + EXPIRY_BYTES);
  out[0] = VERSION;
  out.set(publicKey, 1);
  new DataView(out.buffer).setBigUint64(1 + KEY_BYTES, BigInt(expiresAt), false);
  return toBase64Url(out);
}

export function decodeCode(code: string): Code {
  const bytes = readBytes(code, 'that pairing code');
  if (bytes[0] !== VERSION)
    throw new PairingError(
      'not-an-offer',
      'that is no pairing code of this version of the wallet. Update the wallet on both devices, then start again.'
    );
  const length = 1 + KEY_BYTES + EXPIRY_BYTES;
  if (bytes.length !== length)
    throw new PairingError('not-an-offer', `a pairing code is ${length} bytes; that one is ${bytes.length}.`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    publicKey: bytes.slice(1, 1 + KEY_BYTES),
    expiresAt: Number(view.getBigUint64(1 + KEY_BYTES, false))
  };
}
