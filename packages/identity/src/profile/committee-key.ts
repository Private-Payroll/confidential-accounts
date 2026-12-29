/** The key a person signs a company's vault rules with. */
import type { SignatureVerifyingKey, SigningKey } from '@midnightntwrk/ledger-v9';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import type { Identity } from '../keys/derivation.js';
import { Purposes } from '../keys/derivation.js';
import type { CompanyLabel } from './company-label.js';
import { readCompanyLabel } from './company-label.js';

/** The key a person signs a company's vault rules with: made from the wallet's words and the label the company's
 * account carries on the chain, so whoever puts the wallet back has it again. */

/* Changing it changes every company's committee, which is a replacement on every vault. `v2` expands a company's
 * label. */
const COMMITTEE_SALT = new TextEncoder().encode('midnight-identity/vault-committee/v2');

/** One parent, one job. */
const COMMITTEE_PARENT_INDEX = 0;

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string): Uint8Array => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));

/** A secret must be a number from 1 to the curve's order. A random one misses that about once in 2^128, so this
 * only makes sure that the search ends. */
const TRIES = 4;

/** No committee key could be made or read. */
export class CommitteeKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommitteeKeyError';
  }
}

const labelOf = (company: CompanyLabel): string => {
  const label = readCompanyLabel(company);
  if (label === null) {
    throw new CommitteeKeyError(
      'a committee key belongs to one company, named by its label, and what was given is not ' +
        "one. An account's address is not a label. No key was derived."
    );
  }
  return label;
};

/** The secret half, used inside the wallet alone, to sign a change that a person approved on its own screen. */
export function committeeSigningKeyFor(identity: Identity, company: CompanyLabel): SigningKey {
  const label = labelOf(company);
  const parent = identity.authority(Purposes.Maintenance, COMMITTEE_PARENT_INDEX);
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const info = new TextEncoder().encode(attempt === 0 ? label : `${label}/${attempt}`);
    const bytes = hkdf(sha256, parent, COMMITTEE_SALT, info, 32);
    if (secp256k1.utils.isValidSecretKey(bytes)) {
      return { tag: 'schnorr', value: toHex(bytes) } as SigningKey;
    }
    /* outside the curve order; the next expansion is independent of this one */
  }
  throw new CommitteeKeyError('this wallet could not derive a committee key for that company. Nothing was given.');
}

/** THE PUBLIC HALF, which is what a vault's committee lists. */
export function committeeKeyFor(identity: Identity, company: CompanyLabel): SignatureVerifyingKey {
  const secret = fromHex(committeeSigningKeyFor(identity, company).value);
  return Object.freeze({ tag: 'schnorr', value: toHex(schnorr.getPublicKey(secret)) }) as SignatureVerifyingKey;
}

/** A committee key as it is received: the ledger's tag and 32 bytes of lower-case hex, and anything else is null. */
export function readCommitteeKey(value: unknown): SignatureVerifyingKey | null {
  if (typeof value !== 'object' || value === null) return null;
  const { tag, value: key } = value as { tag?: unknown; value?: unknown };
  /* The only kind this wallet derives. A committee key of another kind did not
   * come from here. */
  if (tag !== 'schnorr') return null;
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/u.test(key)) return null;
  return Object.freeze({ tag, value: key }) as SignatureVerifyingKey;
}
