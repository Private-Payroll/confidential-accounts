import { HEX64 as HEX64_KEY } from '../../../src/core/crypto.js';

/** A committee key as the wallet gave it, or null when it is not one. */
export const schnorrKeyOf = (k: { tag: string; value: string } | null): { tag: 'schnorr'; value: string } | null => {
  if (k === null || k.tag !== 'schnorr') return null;
  const value = String(k.value).toLowerCase();
  return HEX64_KEY.test(value) ? { tag: 'schnorr', value } : null;
};
