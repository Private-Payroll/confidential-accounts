/**
 * Plans one contract's maintenance-authority change before anything is built, and checks its end state once submitted.
 * Why, and what the ledger was measured to do: docs/design/the-maintenance-authority.md.
 */
import { authorityValueRefusals, type MaintenanceRefusal } from './authority-replacement.js';
import {
  type AuthorityComparison,
  type AuthorityKey,
  type AuthorityRead,
  compareAuthority
} from './contract-authority-read.js';

/** What to do about one contract, decided before anything is built; a chain that could not be asked is a refusal. */
export type MaintenancePlan =
  | { action: 'settled'; address: string; why: string; comparison: AuthorityComparison }
  | {
      action: 'build';
      address: string;
      why: string;
      comparison: AuthorityComparison;
      /** The counter the update is valid against: the one just read off the chain. */
      updateCounter: bigint;
      /** What the contract's counter will be once this update applies. */
      expectedCounter: bigint;
      intended: { committee: AuthorityKey[]; threshold: number };
    }
  | {
      action: 'refuse';
      address: string;
      why: string;
      refusals: MaintenanceRefusal[];
      comparison?: AuthorityComparison;
    };

/**
 * Plans one contract's authority change against the authority just read, the only source of its counter; refuses an
 * intended value the product will not install and a chain that could not be asked.
 */
export function planAuthorityReplacement(
  read: AuthorityRead,
  intended: { committee: readonly AuthorityKey[]; threshold: number },
  opts: { emptyCommitteeIsDeliberate: boolean }
): MaintenancePlan {
  const refusals = authorityValueRefusals(intended.committee, intended.threshold, opts);
  if (refusals.length > 0) {
    return {
      action: 'refuse',
      address: read.address,
      refusals,
      why:
        'the intended end state is not a value this product will install: ' +
        refusals.map((r) => r.code).join(', ') +
        '. Nothing was built and no chain was consulted ' +
        'for a verdict on it.'
    };
  }

  const pair = {
    committee: intended.committee.map((k) => ({ tag: k.tag, value: k.value })),
    threshold: intended.threshold
  };
  const comparison = compareAuthority(read, pair);

  /* `unknown` refuses. "The ledger cannot answer" is not "the answer is no", and collapsing the three verdicts
   * into two would build against a chain that was never read. */
  if (comparison.verdict === 'unknown') {
    return {
      action: 'refuse',
      address: read.address,
      comparison,
      refusals: [],
      why:
        `NOTHING MAY BE BUILT FOR THIS CONTRACT: ${comparison.why} Building anyway would ` +
        'mean signing a counter nobody read, against a contract that may already carry the ' +
        'intended authority. Ask again when the chain answers.'
    };
  }

  if (comparison.verdict === 'agree') {
    return {
      action: 'settled',
      address: read.address,
      comparison,
      why:
        'the chain already carries the intended end state, so there is nothing to build and ' +
        'nothing to sign. Re-running this change is a no-op here rather than a refusal on chain.'
    };
  }

  const chain = read.state === 'read' ? read.authority : undefined;
  /* Unreachable while compareAuthority answers unknown for every unread state: stated, not asserted, so a later edit
   * to either function fails here. */
  if (!chain) {
    return {
      action: 'refuse',
      address: read.address,
      comparison,
      refusals: [],
      why:
        'the comparison disagreed without a chain value to disagree with, which is a defect ' +
        'in this module rather than a fact about the contract. Nothing was built.'
    };
  }

  return {
    action: 'build',
    address: read.address,
    comparison,
    intended: pair,
    updateCounter: chain.counter,
    expectedCounter: chain.counter + 1n,
    why:
      `${comparison.why} The update will be built against counter ${chain.counter}, which is ` +
      `the value just read, and the contract's counter becomes ${chain.counter + 1n} if it lands.`
  };
}

/** A contract's intended end state, written before anything is submitted, with the counter it should leave; nothing secret. */
export interface MaintenanceEndStateRecord {
  /** The contract this record is about. One record per contract, never per logical change. */
  address: string;
  /** An operator-facing name, for a screen. Never used in a comparison. */
  label: string;
  committee: AuthorityKey[];
  threshold: number;
  /** The counter the update was signed against: the value read off the chain when it was built. */
  builtAgainstCounter: bigint;
  /** `builtAgainstCounter + 1`. What the contract's counter becomes if this update lands. */
  expectedCounter: bigint;
  /** Entry points whose verifier key this update also writes, each with the first eight bytes of the key written. */
  verifierKeyInserts: { operation: string; version: string; fingerprint: string }[];
  /** When it was built, for a person reading a stalled change. Never compared. */
  builtAt: string;
}

/** What the chain says about a recorded change; `unexplained` is a matching value with another counter, neither pass nor fail. */
export type EndStateVerdict = 'settled' | 'not-yet' | 'unexplained' | 'unknown';

export interface EndStateCheck {
  verdict: EndStateVerdict;
  address: string;
  why: string;
  comparison: AuthorityComparison;
}

/** Whether the recorded change landed, and whether anything else has moved the contract since. */
export function checkEndState(record: MaintenanceEndStateRecord, read: AuthorityRead): EndStateCheck {
  const comparison = compareAuthority(read, {
    committee: record.committee,
    threshold: record.threshold
  });
  if (comparison.verdict === 'unknown') {
    return { verdict: 'unknown', address: record.address, comparison, why: comparison.why };
  }
  if (comparison.verdict === 'disagree') {
    return {
      verdict: 'not-yet',
      address: record.address,
      comparison,
      why: `the change recorded for this contract has NOT landed: ${comparison.why}`
    };
  }
  const actual = read.state === 'read' ? read.authority.counter : undefined;
  if (actual === record.expectedCounter) {
    return {
      verdict: 'settled',
      address: record.address,
      comparison,
      why:
        `the chain carries the recorded end state and its counter is ${actual}, exactly the ` +
        'value this change was expected to leave. Nothing else has been applied here since.'
    };
  }
  return {
    verdict: 'unexplained',
    address: record.address,
    comparison,
    why:
      `THE VALUE MATCHES AND THE COUNTER DOES NOT. Expected ${record.expectedCounter}, the ` +
      `chain carries ${actual}. The counter can never be rolled back or reset, so this contract ` +
      'has taken a maintenance update this record does not account for. One update carries a ' +
      'ReplaceAuthority AND a VerifierKeyInsert in the same array, so an identical authority ' +
      'put back is exactly what a verifier-key swap looks like from here. This is neither a ' +
      'pass nor a failure: a person reads the verifier keys back (`compareVerifierKeys`) before anything else.'
  };
}

/** A signature over a maintenance update in the runtime's `{tag, value}` shape: public once on a chain, and never a key. */
export type MaintenanceSignature = AuthorityKey;
