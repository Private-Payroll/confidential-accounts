/** A 32-byte key made one field element, the only shape the contracts take a key they carry sealed to the next in. */

/** A key that cannot be made one: not 32 bytes, or all zero, which the contracts read as no key. */
export class FieldKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FieldKeyError';
  }
}

const KEY_BYTES = 32;

/**
 * A copy of `bytes` with its last byte zero, so it reads as one field element and back unchanged.
 * @throws FieldKeyError when `bytes` is not 32 bytes, or is all zero once shaped.
 */
export function fieldShaped(bytes: Uint8Array): Uint8Array {
  if (bytes.length !== KEY_BYTES) {
    throw new FieldKeyError(`a key is ${KEY_BYTES} bytes; got ${bytes.length}. No key was made.`);
  }
  const key = Uint8Array.from(bytes);
  key[KEY_BYTES - 1] = 0;
  if (key.every((b) => b === 0)) throw new FieldKeyError('a key of all zero bytes is no key. No key was made.');
  return key;
}
