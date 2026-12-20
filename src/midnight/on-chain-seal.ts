/** The one hybrid seal (X25519 with ML-KEM-768) for every secret kept sealed on the chain, with its format tag. */
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

import { fromHex, type Hex, HEX64 as HEX32, toHex, utf8 } from '../core/crypto.js';

/** The format tag every sealed value starts with; a value with another tag is never opened. */
export const SEAL_FORMAT = 1;

const TAG_BYTES = 16;
/** The length of a vault's secret and of every key the seal derives. */
export const KEY_BYTES = 32;
/** The length of a seat's sealing key. */
export const SEALING_KEY_BYTES = ml_kem768_x25519.lengths.publicKey!;
const SEALING_KEY_HEX = new RegExp(`^[0-9a-f]{${2 * SEALING_KEY_BYTES}}$`, 'u');
const SEAL_KEY = utf8('confidential-accounts/on-chain-seal/key/v1');
const SEAL_RANDOMNESS = utf8('confidential-accounts/vault-secret-copy/randomness/v1');
const TRIAL_RANDOMNESS = hkdf(
  sha256,
  utf8('confidential-accounts/on-chain-seal/trial/v1'),
  undefined,
  undefined,
  ml_kem768_x25519.lengths.msgRand!
);

/** A seat a secret is sealed to: its leaf and the sealing key it published on the account. */
export interface SecretReader {
  readonly seat: Hex;
  readonly sealingKey: Uint8Array;
}

/** Opens one seat's sealed copy of a vault's secret: the secret, or null when the copy does not open for that seat. */
export type OwnCopyOpener = (vault: Hex, parts: readonly Uint8Array[]) => Hex | null;

export const CELL_BYTES = 32;

/** The length of a sealed value holding `plaintextBytes` bytes. */
export const sealedLengthOf = (plaintextBytes: number): number =>
  1 + ml_kem768_x25519.lengths.cipherText! + plaintextBytes + TAG_BYTES;

/** How many 32-byte cells a value of `length` bytes takes on the chain. */
export const cellCountOf = (length: number): number => Math.ceil(length / CELL_BYTES);

/** The length of a sealed 32-byte key: a vault's secret copy, or a pay key sealed to a seat. */
export const SEALED_KEY_BYTES = sealedLengthOf(KEY_BYTES);

/** The 32-byte cells one sealed copy of a vault's secret takes on the chain. */
export const SECRET_COPY_CELLS = cellCountOf(SEALED_KEY_BYTES);

/** Thrown when bytes and the 32-byte cells that hold them on the chain do not fit a value's fixed length. */
export class ChainCellsRefused extends Error {
  constructor(length: number) {
    super(
      `these are not the ${cellCountOf(length)} cells of ${CELL_BYTES} bytes, zero past its end, a value of ` +
        `${length} bytes takes on the chain. Nothing was read or built from them.`
    );
    this.name = 'ChainCellsRefused';
  }
}

/** The cells a value of `length` bytes takes on the chain, the last one zero-padded. @throws ChainCellsRefused */
export function cellsOf(value: Uint8Array, length: number): Uint8Array[] {
  if (value.length !== length) throw new ChainCellsRefused(length);
  const count = cellCountOf(length);
  const whole = new Uint8Array(count * CELL_BYTES);
  whole.set(value);
  return Array.from({ length: count }, (_, i) => whole.slice(i * CELL_BYTES, (i + 1) * CELL_BYTES));
}

/** The value of `length` bytes that `cells` hold, with nothing but zeros after it. @throws ChainCellsRefused */
export function bytesOfCells(cells: readonly Uint8Array[], length: number): Uint8Array {
  if (cells.length !== cellCountOf(length) || cells.some((c) => !(c instanceof Uint8Array) || c.length !== CELL_BYTES))
    throw new ChainCellsRefused(length);
  const whole = new Uint8Array(cells.length * CELL_BYTES);
  cells.forEach((c, i) => whole.set(c, i * CELL_BYTES));
  if (whole.subarray(length).some((b) => b !== 0)) throw new ChainCellsRefused(length);
  return whole.slice(0, length);
}

/** A `Maybe` of a value kept as cells: none carries the cells' default, as a circuit's own `none` does. */
export const maybeCellsOf = (value: Uint8Array | null, length: number) => ({
  is_some: value !== null,
  value: cellsOf(value ?? new Uint8Array(length), length)
});

/** A seat's sealing key pair, made from the 32-byte seed its seat keys derive. */
export function sealingKeyPairOf(seed: Uint8Array): { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array } {
  return ml_kem768_x25519.keygen(seed);
}

/** Whether the seal can use `key`: the hybrid seal's own encapsulation takes it, length and form both checked. */
export function isUsableSealingKey(key: Uint8Array): boolean {
  if (key.length !== ml_kem768_x25519.lengths.publicKey) return false;
  try {
    ml_kem768_x25519.encapsulate(key, TRIAL_RANDOMNESS.slice()).sharedSecret.fill(0);
    return true;
  } catch {
    // The library refusing the key is the answer sought: nothing can be sealed to it.
    return false;
  }
}

/** A seat's sealing key from its hex as published on the account, or null when it is not one the seal can use. */
export const publishedSealingKeyFrom = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'string' || !SEALING_KEY_HEX.test(value)) return null;
  const key = fromHex(value);
  return isUsableSealingKey(key) ? key : null;
};

/** A seat's sealing key from its hex, as a seat publishes it on the company's account. @throws when it is not one. */
export const sealingKeyFrom = (value: string): Uint8Array => {
  const key = publishedSealingKeyFrom(value);
  if (key === null) throw new Error("that is not a seat's sealing key, so nothing was built.");
  return key;
};

export const keyOf = (shared: Uint8Array, context: Uint8Array): Uint8Array =>
  hkdf(sha256, shared, SEAL_KEY, context, KEY_BYTES);

/**
 * Seals `plaintext` to a sealing public key, bound to `context`: the same three always give the same bytes, and
 * nothing else does. Only a secret too long and random to guess may be sealed, since the seal is checkable against one.
 */
export function sealTo(input: {
  readonly publicKey: Uint8Array;
  readonly plaintext: Uint8Array;
  readonly context: Uint8Array;
}): Uint8Array {
  // The encapsulation is drawn from the plaintext and place, so each key seals one value and the fixed nonce never repeats.
  const randomness = hkdf(sha256, input.plaintext, SEAL_RANDOMNESS, input.context, ml_kem768_x25519.lengths.msgRand!);
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(input.publicKey, randomness);
  const key = keyOf(sharedSecret, input.context);
  const sealed = gcm(key, new Uint8Array(12), input.context).encrypt(input.plaintext);
  randomness.fill(0);
  sharedSecret.fill(0);
  key.fill(0);
  const out = new Uint8Array(1 + cipherText.length + sealed.length);
  out[0] = SEAL_FORMAT;
  out.set(cipherText, 1);
  out.set(sealed, 1 + cipherText.length);
  return out;
}

/** The 32 bytes a sealed copy's hex names; refused, with nothing done, unless 64 lower-case hex characters. */
export const bytes32 = (name: string, value: string): Uint8Array => {
  if (typeof value !== 'string' || !HEX32.test(value))
    throw new Error(
      `a sealed copy names its ${name} as 64 lower-case hex characters, and this is not one. Nothing was done.`
    );
  return fromHex(value);
};

export const contextOf = (vault: Uint8Array, reader: Uint8Array): Uint8Array => Uint8Array.from([...vault, ...reader]);

/**
 * Seals a vault's secret to one seat's sealing key as the cells the vault keeps. The same secret, vault and seat
 * always give the same cells, so a start run again rebuilds the tree of copies its signers approved.
 */
export function sealSecretCopy(input: {
  readonly vault: Hex;
  readonly secret: Hex;
  readonly reader: Hex;
  readonly sealingKey: Uint8Array;
}): Uint8Array[] {
  const vault = bytes32('vault', input.vault);
  const secret = bytes32('secret', input.secret);
  const reader = bytes32('seat', input.reader);
  if (secret.every((b) => b === 0)) throw new Error('a secret of zeros is no secret. Nothing was sealed.');
  return cellsOf(
    sealTo({ publicKey: input.sealingKey, plaintext: secret, context: contextOf(vault, reader) }),
    SEALED_KEY_BYTES
  );
}

/** A pay key sealed to one seat of a company's account, as `sealToSeat` keeps it under that seat. */
export function sealPayKeyTo(input: {
  readonly account: Hex;
  readonly seat: Hex;
  readonly key: Hex;
  readonly sealingKey: Uint8Array;
}): Uint8Array {
  const context = contextOf(bytes32('account', input.account), bytes32('seat', input.seat));
  return sealTo({ publicKey: input.sealingKey, plaintext: bytes32('pay key', input.key), context });
}

const SEALED_KEY_HEX = new RegExp(`^[0-9a-f]{${2 * SEALED_KEY_BYTES}}$`, 'u');

/** A sealed 32-byte key from its hex, or null unless it is lower-case hex of a sealed key's length and format. */
const sealedKeyOf = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'string' || !SEALED_KEY_HEX.test(value)) return null;
  const sealed = fromHex(value);
  return sealed[0] === SEAL_FORMAT ? sealed : null;
};

/** Whether `value` is lower-case hex of a sealed 32-byte key, judged by its length and format tag without opening it. */
export const isSealedKey = (value: unknown): boolean => sealedKeyOf(value) !== null;

/** A sealed pay key from its hex, as a device hands it to `sealToSeat`. @throws when it is not one. */
export const sealedPayKeyFrom = (value: string): Uint8Array => {
  const sealed = sealedKeyOf(value);
  if (sealed === null) throw new Error('that is not a pay key sealed to a seat, so nothing was built.');
  return sealed;
};

/** A seat's sealed copy as a record carries it: the seal's bytes, told apart from a curve wrap by its format tag. */
export interface CarriedCopy {
  readonly format: typeof SEAL_FORMAT;
  readonly seal: Hex;
}

/** The copy a record carries for a seat: the cells of its copy on the chain, without their padding. */
export const copyCarried = (parts: readonly Uint8Array[]): CarriedCopy => ({
  format: SEAL_FORMAT,
  seal: toHex(bytesOfCells(parts, SEALED_KEY_BYTES))
});

/** The cells of a carried copy; a copy of another format or length gives none, which no opener opens. */
export function cellsOfCarried(copy: CarriedCopy): Uint8Array[] {
  const seal = copy.format === SEAL_FORMAT ? sealedKeyOf(copy.seal) : null;
  return seal === null ? [] : cellsOf(seal, SEALED_KEY_BYTES);
}
