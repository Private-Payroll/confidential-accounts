/** Who joins and leaves a committee, and which of a company's contracts still carry another one. The chain checks a
 * change against the committee a contract holds now, not the one going in. This file only reads. */
import { whyNotInstallable } from 'midnight-identity/profile/request';

import type { AuthorityRead } from './ledger.js';
import { type Committee, type CommitteeKey, idOf, sameCommittee } from './vault-committee.js';

/** What a change does to one committee, in the order a person reads it. */
export interface CommitteeDifference {
  /** Keys on the new committee and not on the one that holds the contract now. */
  readonly joins: readonly CommitteeKey[];
  /** Keys on the committee now and not on the new one. They lose their seat when the change lands. */
  readonly leaves: readonly CommitteeKey[];
  /** Keys on both. */
  readonly stays: readonly CommitteeKey[];
  readonly thresholdNow: number;
  readonly thresholdAfter: number;
}

/** Who joins, who leaves and the threshold before and after, between two committees. */
export function committeeDifference(now: Committee, after: Committee): CommitteeDifference {
  const before = new Set(now.committee.map(idOf));
  const next = new Set(after.committee.map(idOf));
  return {
    joins: after.committee.filter((k) => !before.has(idOf(k))),
    leaves: now.committee.filter((k) => !next.has(idOf(k))),
    stays: after.committee.filter((k) => before.has(idOf(k))),
    thresholdNow: now.threshold,
    thresholdAfter: after.threshold
  };
}

/** One of a company's contracts whose committee is not the company's, and what holds it now. */
export interface ContractOwingAChange {
  readonly contract: 'account' | 'vault';
  readonly address: string;
  /** The counter the change must be signed against: the one on the chain now. */
  readonly counter: bigint;
  /** The committee that holds the contract now, in chain order. It is the one that signs. */
  readonly now: Committee;
}

/** A contract that cannot be brought to the company's committee by its signers, and why. */
export interface ContractNotChangeable {
  readonly contract: 'account' | 'vault';
  readonly address: string;
  readonly why: string;
}

/** The contracts that carry a committee other than `target` and can be changed by the keys that hold them. One the
 * chain could not be asked about, or no key can change, is named with why and never offered. */
export function contractsOwingAChange(
  reads: readonly { readonly contract: 'account' | 'vault'; readonly read: AuthorityRead }[],
  target: Committee
): { readonly owed: ContractOwingAChange[]; readonly notChangeable: ContractNotChangeable[] } {
  const owed: ContractOwingAChange[] = [];
  const notChangeable: ContractNotChangeable[] = [];
  const notInstallable = whyNotInstallable(target);
  for (const { contract, read } of reads) {
    const noun = contract === 'account' ? "the company's account" : 'this vault';
    if (read.state !== 'read') {
      notChangeable.push({
        contract,
        address: read.address,
        why: `the chain could not be asked who holds ${noun}'s rules: ${read.why}`
      });
      continue;
    }
    if (notInstallable !== null) {
      notChangeable.push({
        contract,
        address: read.address,
        why: `${noun} is not changed to that committee: ${notInstallable}`
      });
      continue;
    }
    const a = read.authority;
    if (sameCommittee(a, target)) continue;
    if (a.shape === 'anyone' || a.shape === 'no-one') {
      notChangeable.push({
        contract,
        address: read.address,
        why:
          a.shape === 'anyone'
            ? `anybody can change ${noun}'s rules without a signature, so a change signed by the company's signers proves nothing.`
            : `nobody can ever sign a change to ${noun}'s rules: its threshold is above the number of keys that hold it.`
      });
      continue;
    }
    owed.push({
      contract,
      address: read.address,
      counter: a.counter,
      now: { committee: a.committee.map((k) => ({ tag: k.tag, value: k.value })), threshold: a.threshold }
    });
  }
  return { owed, notChangeable };
}

/** The seats a key signs at, in order, or `null` when it holds none: the chain checks each seat on its own, so a key
 * listed twice signs at both. */
export function seatsOf(key: CommitteeKey, now: Committee): number[] {
  const id = idOf(key);
  return now.committee.flatMap((k, i) => (idOf(k) === id ? [i] : []));
}
