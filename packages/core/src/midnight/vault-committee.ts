/**
 * A company vault's committee: the keys that must sign a change to its rules, in the one order every party compares, and
 * the update that puts them there. Loads no WebAssembly: the ledger's classes are handed in.
 */
import { type CommitteeUpdateLedger, committeeUpdateOf } from 'midnight-identity/profile/committee-sign';

import { authorityValueRefusals, type MaintenanceRefusal } from './authority-replacement.js';

export interface CommitteeKey {
  readonly tag: string;
  readonly value: string;
}

export interface Committee {
  readonly committee: readonly CommitteeKey[];
  readonly threshold: number;
}

const KEY = /^[0-9a-f]{64}$/u;

/** One committee key as text, by which two spellings of it compare equal. */
export const idOf = (k: CommitteeKey): string => `${k.tag.toLowerCase()}:${k.value.toLowerCase()}`;

/**
 * Whether two keys have the same tag and hex, ignoring case. A key written with 0x never equals the one without it, and
 * the service takes only the one without.
 */
export const sameCommitteeKey = (a: CommitteeKey, b: CommitteeKey): boolean => idOf(a) === idOf(b);

/** The refusal a company's signers read, for each way a committee value can be wrong. */
const companySentence = (r: MaintenanceRefusal, threshold: number, signerCount: number): string => {
  switch (r.code) {
    case 'repeated-committee-member':
      return (
        "two of this company's signers gave the same committee key, so the committee would " +
        'not be the threshold it reads as. No vault is created.'
      );
    case 'malformed-committee-key':
      return (
        'a committee key this company holds is not one a wallet derives, so the committee ' +
        'cannot be trusted. No vault is created.'
      );
    case 'committee-over-the-metadata-limit':
      return (
        `this company has more signers than the ledger lets one committee hold, so no committee can hold its ` +
        "vault's rules. No vault is created."
      );
    case 'committee-emptied':
      return "this company has no signers, so there is nobody to hold its vault's rules. No vault is created.";
    default:
      return (
        `this company's threshold is ${threshold} over ${signerCount} signer${signerCount === 1 ? '' : 's'}, ` +
        'which no committee can be. No vault is created.'
      );
  }
};

/** Why there is no committee yet, or null when there is one. `keys` holds one entry per active signer, null for one not given yet. */
export function whyNoCommittee(input: {
  readonly keys: readonly (CommitteeKey | null)[];
  readonly threshold: number;
  readonly signerCount: number;
}): string | null {
  const { keys, threshold, signerCount } = input;
  if (signerCount < 1) {
    return "this company has no signers, so there is nobody to hold its vault's rules. No vault is created.";
  }
  const given = keys.filter((k): k is CommitteeKey => k !== null);
  if (keys.length !== signerCount || given.length !== signerCount) {
    const missing = signerCount - given.length;
    return (
      `${missing} of this company's ${signerCount} signer${signerCount === 1 ? '' : 's'} ` +
      `${missing === 1 ? 'has' : 'have'} not yet opened the company with their wallet here, so ` +
      "the committee that must hold the vault's rules is not complete. No vault is created until " +
      'every signer has opened the company once.'
    );
  }
  for (const k of given) {
    if (k.tag !== 'schnorr' || !KEY.test(k.value)) {
      return (
        'a committee key this company holds is not one a wallet derives, so the committee ' +
        'cannot be trusted. No vault is created.'
      );
    }
  }
  const refused = authorityValueRefusals(given, threshold, { emptyCommitteeIsDeliberate: false });
  return refused.length === 0 ? null : companySentence(refused[0]!, threshold, signerCount);
}

/** The committee value, in the one order every party uses. Refuses what `whyNoCommittee` refuses. */
export function committeeOf(keys: readonly (CommitteeKey | null)[], threshold: number, signerCount: number): Committee {
  const why = whyNoCommittee({ keys, threshold, signerCount });
  if (why !== null) throw new Error(why);
  const committee = keys
    .filter((k) => k !== null)
    .map((k) => ({ tag: k.tag, value: k.value.toLowerCase() }))
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return { committee, threshold };
}

/** Two committee values are the same value: same keys, same order, same threshold. */
export const sameCommittee = (a: Committee, b: Committee): boolean =>
  a.threshold === b.threshold &&
  a.committee.length === b.committee.length &&
  a.committee.every((k, i) => idOf(k) === idOf(b.committee[i]!));

/** The ledger classes the update is built from; `@midnightntwrk/ledger-v9` satisfies this. */
export interface ReplacementPrimitives extends CommitteeUpdateLedger {
  MaintenanceUpdate: new (
    address: string,
    updates: never[],
    counter: bigint
  ) => {
    readonly dataToSign: Uint8Array;
    addSignature(index: bigint, signature: never): unknown;
  };
}

/** The update that replaces the whole authority with the committee: the very one a wallet signs for this contract and counter. */
export function committeeReplacement<P extends ReplacementPrimitives>(
  P: P,
  input: { readonly vault: string; readonly counter: bigint; readonly to: Committee }
): InstanceType<P['MaintenanceUpdate']> {
  if (!KEY.test(input.vault.toLowerCase())) {
    throw new Error('a vault is named by its sixty-four character address, and this is not one.');
  }
  if (input.counter < 0n) throw new Error('a maintenance counter is never below zero.');
  const again = whyNoCommittee({
    keys: input.to.committee,
    threshold: input.to.threshold,
    signerCount: input.to.committee.length
  });
  if (again !== null) throw new Error(again);
  return committeeUpdateOf(P, { address: input.vault, counter: input.counter, to: input.to });
}
