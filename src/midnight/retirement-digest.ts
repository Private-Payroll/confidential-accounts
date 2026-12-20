/** The digest a removal's proposal binds and the chain records for the retirement of the seat it removes. */
import { sha256 } from '@noble/hashes/sha2.js';

import { canonical, type Hex, toHex, utf8 } from '../core/crypto.js';
import type { RetirementTerms } from '../core/proposal-filing.js';
import type { RetireChange } from './seat-directory.js';

const RETIREMENT_DOMAIN = 'confidential-accounts/seat-retirement/v1';

/** What a removal records for a seat the company's directory holds no entry for, so it has no retirement. */
export const NO_RETIREMENT: Hex = '0'.repeat(64);

/** The retirement of `leaf` with `terms`, as the directory files it and its digest covers it. */
export const retirementOf = (leaf: string, terms: RetirementTerms): RetireChange => ({
  kind: 'retire',
  seat: leaf.toLowerCase(),
  ...(terms.statement === undefined ? {} : { statement: { ...terms.statement } }),
  threshold: terms.threshold
});

/**
 * The digest of a seat's retirement, with no directory version, so no later change to the directory voids it.
 * @param company the company's account
 * @param leaf the seat being removed
 * @param terms what the retirement keeps of the seat; none for a seat with no entry, which records `NO_RETIREMENT`
 */
export const retirementDigestOf = (company: string, leaf: string, terms: RetirementTerms | undefined): Hex =>
  terms === undefined
    ? NO_RETIREMENT
    : toHex(sha256(utf8(canonical({ domain: RETIREMENT_DOMAIN, company, change: retirementOf(leaf, terms) }))));

/** Whether the digest the chain recorded for `leaf`'s removal is the one `terms` make, in either case of hex. */
export const recordedIs = (
  company: string,
  leaf: string,
  terms: RetirementTerms | undefined,
  recorded: string | null
): boolean => recorded !== null && recorded.toLowerCase() === retirementDigestOf(company, leaf, terms);

/** A removal's retirement terms as read off the wire, in their shape, or null; whether a device signs them is its own judge's. */
export const retirementTermsOf = (x: unknown): RetirementTerms | null => {
  if (typeof x !== 'object' || x === null) return null;
  const threshold = 'threshold' in x ? x.threshold : undefined;
  if (typeof threshold !== 'number' || !Number.isSafeInteger(threshold) || threshold < 1) return null;
  const st = 'statement' in x ? x.statement : undefined;
  if (st === undefined) return { threshold };
  if (
    typeof st !== 'object' ||
    st === null ||
    !('recordsKey' in st) ||
    typeof st.recordsKey !== 'string' ||
    !('seat' in st) ||
    typeof st.seat !== 'string' ||
    !('signature' in st) ||
    typeof st.signature !== 'string'
  )
    return null;
  return { threshold, statement: { recordsKey: st.recordsKey, seat: st.seat, signature: st.signature } };
};
