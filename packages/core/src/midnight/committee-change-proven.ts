/** One contract's committee change, built from the signatures its committee's wallets made and proven in place. */
import { buildCommitteeChange, type PlaceSignature } from './company-authority.js';
import { INTENT_LIFETIME_MS } from './intent-lifetime.js';
import type { AuthorityRead } from './ledger.js';
import type { Committee } from './vault-committee.js';

/** A proving provider for a transaction that calls no circuit: it is never asked, and says so if it is. */
const neverAsked = {
  check: async () => {
    throw new Error("a change to a contract's rules calls no circuit, and a circuit was asked to be checked");
  },
  prove: async () => {
    throw new Error("a change to a contract's rules calls no circuit, and a circuit was asked to be proved");
  },
  lookupKey: async () => undefined
};

/**
 * The result of putting one committee change together: how many signatures count, and the transaction once there are
 * enough.
 */
export interface CommitteeChangeAssembled {
  readonly have: number;
  readonly required: number;
  /** The places on the committee holding the contract now whose signatures verify, in increasing order. */
  readonly indexesSigned: number[];
  /** The signatures that count, one per place, in increasing order of place: the only ones worth keeping. */
  readonly counted: readonly PlaceSignature[];
  /** The proven transaction, once enough of the committee holding the contract now has signed. */
  readonly proven: Uint8Array | null;
}

/**
 * A contract's committee change from the signatures its committee's wallets made, proven once they reach the threshold on the
 * chain (`buildCommitteeChange`). This service holds no committee key and signs nothing.
 */
export function committeeChangeWith(
  network: string,
  now: () => number = Date.now
): (input: {
  read: AuthorityRead;
  to: Committee;
  signatures: readonly PlaceSignature[];
  label: string;
}) => Promise<CommitteeChangeAssembled> {
  return async ({ read, to, signatures, label }) => {
    const L = await import('@midnightntwrk/ledger-v9');
    const built = buildCommitteeChange(L, {
      read,
      to,
      signatures,
      network,
      label,
      ttl: new Date(now() + INTENT_LIFETIME_MS)
    });
    if (built.unproven === null) {
      return {
        have: built.have,
        required: built.required,
        indexesSigned: built.indexesSigned,
        counted: built.counted,
        proven: null
      };
    }
    if (!(built.unproven instanceof L.Transaction))
      throw new Error('the committee change was not built as a transaction');
    const proven = await built.unproven.prove(neverAsked, L.CostModel.initialCostModel());
    return {
      have: built.have,
      required: built.required,
      indexesSigned: built.indexesSigned,
      counted: built.counted,
      proven: proven.serialize()
    };
  };
}
