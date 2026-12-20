/** One shaping makes every key a contract carries sealed: the shape the vault's own pure circuit accepts, never zero. */
import { FieldKeyError, fieldShaped } from 'midnight-identity/profile/field-key';
import { describe, expect, it } from 'vitest';

import { pureCircuits as V } from '../../contracts/managed-vault/contract/index.js';
import { fromHex, randomBytes } from '../core/crypto.js';
import { newNonceSecret } from './company-nonce-secret.js';

describe('A KEY SHAPED AS ONE FIELD ELEMENT', () => {
  it("is one the vault's own shape check accepts, whatever bytes it is made from", () => {
    for (const bytes of [
      new Uint8Array(32).fill(0xff),
      new Uint8Array(32).fill(1),
      ...Array.from({ length: 32 }, () => randomBytes(32))
    ]) {
      /* RED WHEN: a shaped key is one the vault refuses, or the bytes it is made from are changed in place. */
      const before = Uint8Array.from(bytes);
      expect(V.isNonceSecretShape(fieldShaped(bytes))).toBe(true);
      expect(bytes).toEqual(before);
    }
    /* RED WHEN: the shaping is not needed, so the check above proves nothing: the vault takes these bytes unshaped. */
    expect(V.isNonceSecretShape(new Uint8Array(32).fill(0xff))).toBe(false);
  });

  it('refuses bytes that shape to no key, and bytes that are not 32', () => {
    /* RED WHEN: a key of all zeros, which the contracts read as no key, is made. */
    expect(() => fieldShaped(Uint8Array.of(...new Uint8Array(31), 7))).toThrow(FieldKeyError);
    expect(() => fieldShaped(new Uint8Array(31).fill(1))).toThrow(FieldKeyError);
  });

  it("makes a vault's new nonce secret in the shape the vault takes", () => {
    /* RED WHEN: a new nonce secret is made by another shaping than the one checked above. */
    expect(V.isNonceSecretShape(fromHex(newNonceSecret()))).toBe(true);
  });
});
