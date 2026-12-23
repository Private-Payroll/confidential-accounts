/**
 * Signatures, sealing and key wrapping, with no node:crypto or Buffer, so the same code runs on the server and in
 * the browser.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';

export type Hex = string;

/** A lower-case hex string of 32 bytes, and one of 64. */
export const HEX64 = /^[0-9a-f]{64}$/u;
export const HEX128 = /^[0-9a-f]{128}$/u;

/** A contract address as two spellings of it compare equal. */
export const bare = (a: string): string => a.trim().toLowerCase().replace(/^0x/u, '');

/** A call's entry point as its circuit's name. */
export const nameOf = (entryPoint: string | Uint8Array): string =>
  typeof entryPoint === 'string' ? entryPoint : new TextDecoder().decode(entryPoint);

export const toHex = (b: Uint8Array): Hex => bytesToHex(b);
export const fromHex = (h: Hex): Uint8Array => hexToBytes(h);

/** Thirty-two bytes from the hex they travel as; anything else is refused by `name`, as a part of a proposal. */
export const bytesOf = (name: string, value: string): Uint8Array => {
  if (typeof value !== 'string' || !HEX64.test(value)) {
    throw new Error(`the ${name} this proposal was handed is not thirty-two bytes, so nothing was built.`);
  }
  return fromHex(value);
};

export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const fromUtf8 = (b: Uint8Array): string => new TextDecoder().decode(b);

export interface SigningKeypair {
  secret: Hex;
  publicKey: Hex;
}
export interface WrappingKeypair {
  secret: Hex;
  publicKey: Hex;
}

export function newSigningKeypair(): SigningKeypair {
  const secret = ed25519.utils.randomSecretKey();
  return { secret: toHex(secret), publicKey: toHex(ed25519.getPublicKey(secret)) };
}

export function newWrappingKeypair(): WrappingKeypair {
  const secret = x25519.utils.randomSecretKey();
  return { secret: toHex(secret), publicKey: toHex(x25519.getPublicKey(secret)) };
}

/**
 * The public half derived from a secret that already exists, which is what a device checks a record about itself
 * against; comparing two stored claims would agree with a roster substituted wholesale.
 */
export function signingPublicKeyOf(secret: Hex): Hex {
  return toHex(ed25519.getPublicKey(fromHex(secret)));
}

export function sign(message: string, secret: Hex): Hex {
  return toHex(ed25519.sign(utf8(message), fromHex(secret)));
}

export function verify(message: string, signature: Hex, publicKey: Hex): boolean {
  try {
    return ed25519.verify(fromHex(signature), utf8(message), fromHex(publicKey));
  } catch {
    return false;
  }
}

/** Content-addressed commitment. What a real chain would publish instead of the data. */
export function commit(plaintext: string, nonce: Hex): Hex {
  return toHex(sha256(utf8(nonce + ':' + plaintext)));
}

export const newSymmetricKey = (): Hex => toHex(randomBytes(32));

/**
 * A blinding hides a signer's identity in the on-chain signer tree, and a signer who loses theirs cannot reproduce their
 * leaf, so a signing key's backup covers it. A company's first pay key and a seat's salt are drawn the same way.
 */
export const BLINDING_BYTES = 32;

export const newBlinding = (): Hex => {
  const b = randomBytes(BLINDING_BYTES);
  if (b.length !== BLINDING_BYTES) {
    throw new Error(
      `a blinding is ${BLINDING_BYTES} bytes and this one is ${b.length}: the platform's random source returned short, ` +
        'so no account may be created and no seat made until it stops doing so.'
    );
  }
  return toHex(b);
};

/** AES-256-GCM. The tag is carried inside `body` by the noble API. */
export interface Sealed {
  iv: Hex;
  tag: Hex;
  body: Hex;
}

export function seal(plaintext: string, key: Hex): Sealed {
  const iv = randomBytes(12);
  const body = gcm(fromHex(key), iv).encrypt(utf8(plaintext));
  return { iv: toHex(iv), tag: '', body: toHex(body) };
}

export function unseal(sealed: Sealed, key: Hex): string {
  return fromUtf8(gcm(fromHex(key), fromHex(sealed.iv)).decrypt(fromHex(sealed.body)));
}

/**
 * Seals to a recipient's x25519 public key; the plaintext is a plain `string` because the same construction seals a
 * viewing key and a JSON payload.
 */
export function wrapKey(plaintext: string, recipientPublicKey: Hex): { ephemeral: Hex } & Sealed {
  const eph = x25519.utils.randomSecretKey();
  const shared = x25519.getSharedSecret(eph, fromHex(recipientPublicKey));
  const kek = toHex(sha256(shared));
  return { ephemeral: toHex(x25519.getPublicKey(eph)), ...seal(plaintext, kek) };
}

export function unwrapKey(wrapped: { ephemeral: Hex } & Sealed, recipientSecret: Hex): string {
  const shared = x25519.getSharedSecret(fromHex(recipientSecret), fromHex(wrapped.ephemeral));
  const kek = toHex(sha256(shared));
  return unseal(wrapped, kek);
}

/**
 * A bigint is written `{"$n":"500000"}`: tagged, so it never gives the bytes of the string "500000", and read back with
 * no schema, so no amount-bearing field can be forgotten.
 */
const BIGINT_TAG = '$n';

const bigintToJson = (v: bigint): string => '{' + JSON.stringify(BIGINT_TAG) + ':' + JSON.stringify(v.toString()) + '}';

/**
 * Stable serialisation so signatures and commitments are reproducible: absent keys are dropped and `undefined` in an
 * array becomes `null`, as `JSON.stringify` does.
 */
export function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (typeof value === 'bigint') return bigintToJson(value);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value)
    .filter((k) => Reflect.get(value, k) !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(Reflect.get(value, k))).join(',') + '}';
}

const isTagged = (v: unknown): v is Record<typeof BIGINT_TAG, string> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.keys(v).length !== 1) return false;
  const tagged: unknown = Reflect.get(v, BIGINT_TAG);
  return typeof tagged === 'string' && /^-?\d+$/.test(tagged);
};

/** A bigint leaves an HTTP response in the tag `canonical` writes, from one constant, so the encoding is defined once. */
export const bigintJsonReplacer = (_key: string, value: unknown): unknown =>
  typeof value === 'bigint' ? { [BIGINT_TAG]: value.toString() } : value;

/** Walks a parsed value and turns every `{"$n":"…"}` back into a bigint. */
export function reviveBigints(value: unknown): unknown {
  if (isTagged(value)) return BigInt(value[BIGINT_TAG]);
  if (Array.isArray(value)) return value.map(reviveBigints);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = reviveBigints(v);
    return out;
  }
  return value;
}

/**
 * The counterpart to `canonical`: a plain `JSON.parse` would leave `{$n: "500000"}` where an amount belongs, so every
 * read of anything holding an amount goes through here.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the shape it sealed; the text carries no schema.
export const parseCanonical = <T>(json: string): T => reviveBigints(JSON.parse(json)) as T;

export { randomBytes };
