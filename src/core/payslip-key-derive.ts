import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { toHex, utf8, type WrappingKeypair } from './crypto.js';

/** The payslip key derivation on its own, so the page can import it without the wallet's root package. */

/** Changing this domain stops every payslip opening, so a change is a migration, never a patch. */
const PAYSLIP_SALT = utf8('midnight-payroll/payslip-wrapping/v1');

/** One key per person per company. There is no index and nothing chooses one. */
const NO_INFO = new Uint8Array(0);

/** 32 bytes, which is what x25519 takes and what the released key already is. */
const KEY_BYTES = 32;

/**
 * A person's payslip keypair for one company, a pure function of the key their wallet released for it.
 * @param companyKey the 32 bytes the wallet released for this company.
 */
export function payslipKeypairFrom(companyKey: Uint8Array): WrappingKeypair {
  if (companyKey.length !== KEY_BYTES) {
    /* Refused rather than expanded: anything else would make a usable keypair nothing can derive again. */
    throw new Error(
      `a payslip key is derived from the ${KEY_BYTES}-byte key the wallet releases for a ` +
        `company, and that was ${companyKey.length} bytes`
    );
  }
  const secret = hkdf(sha256, companyKey, PAYSLIP_SALT, NO_INFO, KEY_BYTES);
  return { secret: toHex(secret), publicKey: toHex(x25519.getPublicKey(secret)) };
}
