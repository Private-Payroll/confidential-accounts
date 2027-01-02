/** What maintenance authority a deployed contract carries on the chain, and whether it is the one the company meant to install. */
import { authorityIn, type ContractAuthority } from 'midnight-identity/profile/contract-authority';

import type { MaintenanceAuthorityChoice, TaggedKey } from './partial-contract.js';

/* It reads the contract's public state and never the SDK's maintenance entry points: those assert a stored signing key,
 * which a contract held by a committee does not have. */

/**
 * The shape of an authority. The chain carries only its keys and threshold, so a single key and a committee of one look
 * the same. A threshold of zero is `anyone`, because an update then needs no signature.
 */
export type AuthorityShape = 'anyone' | 'no-one' | 'one-key' | 'committee';

/** A signing or verifying key as the runtime structures it. */
export type AuthorityKey = TaggedKey;

/** A contract's maintenance authority exactly as the chain holds it. */
export interface OnChainAuthority {
  /** The committee's verifying keys in chain order, which is part of the value. */
  committee: AuthorityKey[];
  threshold: number;
  /** Replay protection: read and reported, never compared. */
  counter: bigint;
  shape: AuthorityShape;
  /** One key is listed more than once. The ledger accepts one signature at every seat holding its key, so the threshold is not what it looks like. */
  hasDuplicateMembers: boolean;
}

/** What one read of a contract answers. */
export type AuthorityRead =
  | { state: 'read'; address: string; authority: OnChainAuthority }
  /** The provider answered and holds no contract state at this address. */
  | { state: 'absent'; address: string; why: string }
  /** The provider could not be asked, or threw: never read as an answer. */
  | { state: 'unreachable'; address: string; why: string }
  /** State came back in a shape this does not recognise. */
  | { state: 'unreadable'; address: string; why: string };

/** The shape of a value. A threshold above the committee size is one the runtime accepts and nobody can meet, so it is `no-one`. */
export function authorityShapeOf(committee: readonly AuthorityKey[], threshold: number): AuthorityShape {
  // First, and it stays first: a threshold below one is met by no signatures, whatever the committee holds.
  if (threshold < 1) return 'anyone';
  if (committee.length === 0) return 'no-one';
  if (threshold > committee.length) return 'no-one';
  if (committee.length === 1 && threshold === 1) return 'one-key';
  return 'committee';
}

/** The authority off a `ContractState` as `authorityIn` reads it, with its shape, or a refusal naming what was missing. */
export function authorityFromContractState(state: unknown): OnChainAuthority | { why: string } {
  const read = authorityIn(state);
  return 'why' in read ? { why: read.why } : authorityWithItsShape(read);
}

/** An authority as a device read it, with the shape worked out from it. */
export function authorityWithItsShape(read: ContractAuthority): OnChainAuthority {
  const committee = read.committee.map((k) => ({ tag: k.tag, value: k.value }));
  const distinct = new Set(committee.map((k) => `${k.tag.toLowerCase()}:${k.value}`));
  return {
    committee,
    threshold: read.threshold,
    counter: read.counter,
    shape: authorityShapeOf(committee, read.threshold),
    hasDuplicateMembers: distinct.size !== committee.length
  };
}

/** Asks a public data provider for one contract state. */
export type ContractStateReader = (address: string) => Promise<unknown>;

/** Reads what authority a deployed contract carries. A throw from the provider is `unreachable`, never `absent`. */
export async function readContractAuthority(read: ContractStateReader, address: string): Promise<AuthorityRead> {
  let state: unknown;
  try {
    state = await read(address);
  } catch (e) {
    return {
      state: 'unreachable',
      address,
      why: `the chain could not be asked: ${e instanceof Error ? e.message : String(e)}`
    };
  }
  if (state === null || state === undefined) {
    return {
      state: 'absent',
      address,
      why:
        'the provider answered and holds no contract state at this address — either nothing ' +
        'is deployed there, or the indexer has not caught up to the block that deployed it. ' +
        'It is not evidence that an authority is wrong.'
    };
  }
  const authority = authorityFromContractState(state);
  if ('why' in authority) return { state: 'unreadable', address, why: authority.why };
  return { state: 'read', address, authority };
}

/** The on-chain value a choice is meant to produce. `deriveVerifyingKey` is handed in, so this module loads without WebAssembly.
 * @throws for a threshold below one */
export function intendedAuthorityValue(
  choice: MaintenanceAuthorityChoice,
  deriveVerifyingKey: (signingKey: AuthorityKey) => AuthorityKey
): { committee: AuthorityKey[]; threshold: number } {
  switch (choice.kind) {
    case 'committee':
      // Refused here too: a zero would make the comparison agree about a contract anybody can maintain.
      if (!Number.isInteger(choice.threshold) || choice.threshold < 1) {
        throw new Error(
          `a maintenance authority at threshold ${choice.threshold} is not a committee. Set ` +
            'the threshold to at least one and no more than the number of keys in the ' +
            'committee. A threshold ABOVE the committee size is the unmaintainable state — ' +
            'say { kind: "unmaintainable" } deliberately if that is the intent, rather than ' +
            'reaching it by arithmetic. A threshold BELOW one is WORLD-WRITABLE, not ' +
            'unmaintainable: the ledger takes a maintenance ' +
            'update carrying NO SIGNATURES AT ALL as well-formed against an authority at ' +
            "threshold zero, so anybody at all could replace this contract's verifier keys " +
            'while holding nothing. Committee membership IS still checked — a signature at an ' +
            'out-of-range seat is refused, and so is a wrong signature at a valid seat — what ' +
            'is missing is any requirement to attach one. This refuses rather than comparing ' +
            'the value against the chain.'
        );
      }
      return {
        committee: choice.committee.map((k) => ({ tag: k.tag, value: k.value })),
        threshold: choice.threshold
      };
    case 'single-key': {
      const vk = deriveVerifyingKey(choice.signingKey);
      return { committee: [{ tag: vk.tag, value: vk.value }], threshold: 1 };
    }
    case 'unmaintainable':
      return { committee: [], threshold: 1 };
  }
}

/** An address with no state may only mean the indexer is behind, so it counts as `unknown`, never as `disagree`. */
export type AuthorityVerdict = 'agree' | 'disagree' | 'unknown';

export interface AuthorityComparison {
  verdict: AuthorityVerdict;
  address: string;
  /** Always present; on `unknown` it says why the chain could not answer. */
  why: string;
  /** The chain's value, when there was one. */
  onChain?: OnChainAuthority;
  /** The value the choice on disk is meant to produce. */
  intended?: { committee: AuthorityKey[]; threshold: number };
}

const sameAuthorityKey = (a: AuthorityKey, b: AuthorityKey) =>
  a.tag.toLowerCase() === b.tag.toLowerCase() && a.value.toLowerCase() === b.value.toLowerCase();

const authorityMultiset = (ks: readonly AuthorityKey[]) =>
  ks
    .map((k) => `${k.tag.toLowerCase()}:${k.value.toLowerCase()}`)
    .sort()
    .join('|');

/** Whether the chain carries what was meant to be installed. Order is part of the value, so the same keys in another order disagree and `why` says so; the counter is not compared, since every applied update moves it. */
export function compareAuthority(
  read: AuthorityRead,
  intended: { committee: AuthorityKey[]; threshold: number }
): AuthorityComparison {
  if (read.state !== 'read') {
    return {
      verdict: 'unknown',
      address: read.address,
      intended,
      why: `the chain could not be asked what authority this contract carries — ${read.why}`
    };
  }
  const chain = read.authority;
  const base = { address: read.address, onChain: chain, intended };

  if (chain.threshold !== intended.threshold) {
    return {
      ...base,
      verdict: 'disagree',
      why: `the chain carries threshold ${chain.threshold} and the intended end state is ` + `${intended.threshold}.`
    };
  }
  if (chain.committee.length !== intended.committee.length) {
    return {
      ...base,
      verdict: 'disagree',
      why:
        `the chain carries ${chain.committee.length} key(s) and the intended end state has ` +
        `${intended.committee.length}.`
    };
  }
  const inOrder = chain.committee.every((k, i) => sameAuthorityKey(k, intended.committee[i]!));
  if (inOrder) {
    return {
      ...base,
      verdict: 'agree',
      why:
        'the chain carries the intended authority: same keys, same order, same threshold. ' +
        `Its replay counter is ${chain.counter}, which is not part of this comparison.`
    };
  }
  if (authorityMultiset(chain.committee) === authorityMultiset(intended.committee)) {
    return {
      ...base,
      verdict: 'disagree',
      why:
        'SAME MEMBERS, DIFFERENT ORDER. The same people can sign either way, so nothing is ' +
        'newly at risk — but the on-chain VALUE differs, and a wholesale replace is a ' +
        'whole-value test. Reordering the intended list to match the chain settles it without a ' +
        'transaction; installing it costs a real update that changes who can sign by nothing.'
    };
  }
  return {
    ...base,
    verdict: 'disagree',
    why:
      'the chain carries a DIFFERENT SET OF KEYS from the intended end state at the same ' +
      'threshold. Whoever these keys belong to can replace the verifier keys, and so ' +
      'the rules, this contract obeys.'
  };
}
