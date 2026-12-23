/** Pure checks on a new maintenance authority, apart from the ledger adapter so code in a browser can load them. */
import { committeeInstallRefusals } from 'midnight-identity/profile/request';

import type { TaggedKey } from './partial-contract.js';

/** A signing or verifying key as the runtime structures it. */
type AuthorityKey = TaggedKey;

/** One reason an authority value may not be built. Machine-readable, so a door prints and a test names. */
export interface MaintenanceRefusal {
  code:
    | 'threshold-below-one'
    | 'threshold-above-committee'
    | 'committee-emptied'
    | 'repeated-committee-member'
    | 'committee-over-the-metadata-limit'
    | 'malformed-committee-key'
    | 'unnamed-verifier-key-operation'
    | 'empty-verifier-key'
    | 'unknown-verifier-key-version';
  why: string;
}

/**
 * The most schnorr keys whose authority fits the ledger's `max_contract_metadata_size` at any threshold and counter,
 * measured on the ledger's own serialization; an ecdsa key is larger, so only schnorr keys are installed.
 */
export const LARGEST_COMMITTEE = 1514;

/**
 * Every reason a new authority may not be built, judged on the whole committee and threshold after the change,
 * since removing a member arrives as a smaller committee at the old threshold.
 * @param opts.emptyCommitteeIsDeliberate lets through the deliberately unmaintainable authority: no keys at threshold one.
 * @returns an empty list when the authority may be built.
 */
export function authorityValueRefusals(
  committee: readonly AuthorityKey[],
  threshold: number,
  opts: { emptyCommitteeIsDeliberate: boolean }
): MaintenanceRefusal[] {
  const deliberatelyUnmaintainable = committee.length === 0 && opts.emptyCommitteeIsDeliberate;
  const out: MaintenanceRefusal[] = committeeInstallRefusals(committee, threshold)
    .filter(
      (r) => !(deliberatelyUnmaintainable && (r.code === 'committee-emptied' || r.code === 'threshold-above-committee'))
    )
    .map((r) => ({ code: r.code, why: r.why }));
  /* A committee the ledger would refuse for its size, refused here before any fee is spent on it. */
  if (committee.length > LARGEST_COMMITTEE) {
    out.push({
      code: 'committee-over-the-metadata-limit',
      why:
        `a committee of ${committee.length} keys is more than the ${LARGEST_COMMITTEE} the ledger's limit on a ` +
        "contract's authority holds, so the chain would refuse it, a replacement only after its fee was spent."
    });
  }
  return out;
}

/**
 * The refusals as one throw, for callers that cannot carry on.
 * @throws Error naming every refusal, when there is one.
 */
export function requireBuildableAuthority(
  committee: readonly AuthorityKey[],
  threshold: number,
  opts: { emptyCommitteeIsDeliberate: boolean }
): { committee: AuthorityKey[]; threshold: number } {
  const refusals = authorityValueRefusals(committee, threshold, opts);
  if (refusals.length > 0) {
    throw new Error(
      'this maintenance authority will not be built:\n' + refusals.map((r) => `  - [${r.code}] ${r.why}`).join('\n')
    );
  }
  return { committee: committee.map((k) => ({ tag: k.tag, value: k.value })), threshold };
}
