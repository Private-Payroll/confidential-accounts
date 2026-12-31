/**
 * What a vault's state holds, whether its circuits are this build's, and whether it was born held: one check, made by
 * the service before it pays for a deploy or carries money and by a device before it adopts a vault or moves money.
 */
import { authorityIn } from 'midnight-identity/profile/contract-authority';
import { operationsFromContractState, verifierKeysMatch } from 'midnight-identity/profile/contract-keys';
import { whyNotInstallable } from 'midnight-identity/profile/request';

import { fromHex, HEX64, toHex } from '../core/crypto.js';
import { NOTHING_SENT } from '../core/nothing-was-sent.js';
import { bare } from './account-deploy.js';
import { accountCircuitsFor, DEPLOYED_CIRCUITS } from './deferral.js';
import { type Committee, sameCommittee } from './vault-committee.js';
import { VAULT_CIRCUITS } from './vault-contract.js';

const nameOf = (entryPoint: unknown): string =>
  entryPoint instanceof Uint8Array ? new TextDecoder().decode(entryPoint) : String(entryPoint);

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * What a new vault's ledger holds. The chain does not run a contract's constructor: whoever builds the deploy writes
 * the starting state, so every field is read, not only the account it is pinned to.
 */
export interface VaultStartingLedger {
  readonly account: string;
  readonly notes: bigint;
  readonly payments: bigint;
  /** The secret's commitment, as hex: thirty-two zero bytes until the first approved secret run. */
  readonly nonceCommitment: string;
  /** The last secret whose every copy was written, as hex: thirty-two zero bytes until then. */
  readonly copiesWritten: string;
  readonly splitJournal: bigint;
  /** Entries across the secrets' copy trees, counts, copies and earlier secrets. */
  readonly secretCopies: bigint;
  /** Entries across the deposit records, deposit keys and removal counts. */
  readonly deposits: bigint;
  /** Entries across the seven reserved maps, which no circuit writes. */
  readonly reserved: bigint;
  /** Whether the vault marked itself retired: set by its `retire`, never cleared, and it takes no deposit once set. */
  readonly retired: boolean;
  /** Whether a converter is set: none at creation, only the signers' governance sets one. */
  readonly converterSet: boolean;
  /** Whether the vault takes money: it has an approved secret and every signer's sealed copy of it is on the chain. */
  readonly started: boolean;
}

interface Sized {
  size(): bigint;
}

const total = (maps: readonly Sized[]): bigint => maps.reduce((n, m) => n + m.size(), 0n);

/** The vault's compiled ledger, reduced to what a new vault must hold. */
export const startingLedgerFrom = (l: {
  readonly account: { readonly bytes: Uint8Array };
  readonly notes: Sized;
  readonly payments: bigint;
  readonly reserved0: Sized;
  readonly nonceCommitment: Uint8Array;
  readonly splitJournal: Sized;
  readonly copiesRoot: Sized;
  readonly copiesCount: Sized;
  readonly copiesLeft: Sized;
  readonly copiesWritten: Uint8Array;
  readonly earlierSecrets: Sized;
  readonly copies: Sized;
  readonly reserved1: Sized;
  readonly reserved2: Sized;
  readonly reserved3: Sized;
  readonly reserved4: Sized;
  readonly reserved5: Sized;
  readonly reserved6: Sized;
  readonly retired: boolean;
  readonly converter: { readonly bytes: Uint8Array };
  readonly deposits: Sized;
  readonly depositKeys: Sized;
  readonly secretRemovals: Sized;
}): VaultStartingLedger => ({
  account: toHex(l.account.bytes),
  notes: l.notes.size(),
  payments: l.payments,
  nonceCommitment: toHex(l.nonceCommitment),
  copiesWritten: toHex(l.copiesWritten),
  splitJournal: l.splitJournal.size(),
  secretCopies: total([l.copiesRoot, l.copiesCount, l.copiesLeft, l.earlierSecrets, l.copies]),
  deposits: total([l.deposits, l.depositKeys, l.secretRemovals]),
  reserved: total([l.reserved0, l.reserved1, l.reserved2, l.reserved3, l.reserved4, l.reserved5, l.reserved6]),
  retired: l.retired,
  converterSet: l.converter.bytes.some((b) => b !== 0),
  started: l.nonceCommitment.some((b) => b !== 0) && sameBytes(l.copiesWritten, l.nonceCommitment)
});

/**
 * Which circuit of a state is not the one wanted, or null: the names exactly the wanted set and every key slot holding
 * exactly its wanted keys as `digest` makes them; an unreadable state is refused, in `builtBy`'s words.
 */
function circuitThatIsNotWanted(
  state: unknown,
  expected: ReadonlyMap<string, readonly Uint8Array[]>,
  digest: (bytes: Uint8Array) => Uint8Array,
  what: string,
  whose: string,
  builtBy: string,
  after = NOTHING_SENT
): { readonly why: string; readonly circuit: string | null } | null {
  let names: string[];
  try {
    names = operationsOf(state).map(nameOf).sort();
  } catch {
    return { why: `${what}: its circuits cannot be read.${after}`, circuit: null };
  }
  const sorted = [...expected.keys()].sort();
  if (names.length !== sorted.length || names.some((n, i) => n !== sorted[i])) {
    return { why: `${what}: it has circuits other than ${whose} own.${after}`, circuit: null };
  }
  const read = operationsFromContractState(state, what);
  const verdict = verifierKeysMatch(read, expected, digest);
  if (verdict.verdict === 'agree') return null;
  const circuit = read.state === 'unreadable' ? (read.entryPoint ?? null) : ([...verdict.mismatched].sort()[0] ?? null);
  if (circuit === null) return { why: `${what}: its circuits' keys cannot be read.${after}`, circuit: null };
  return {
    why:
      `${what}: its '${circuit}' circuit is not the one ${builtBy} compiled, ` +
      `so it would accept proofs this product never made.${after}`,
    circuit
  };
}

/** A state's entry points as its `operations()` answers, or none; throws as that call throws. */
function operationsOf(state: unknown): unknown[] {
  if (typeof state !== 'object' || state === null || !('operations' in state)) return [];
  const { operations } = state;
  if (typeof operations !== 'function') return [];
  const names: unknown = operations.call(state);
  return Array.isArray(names) ? names : [];
}

/**
 * The account circuits `state` should carry: `creation`, with every plug-in once any is on; `creation` alone when its
 * entry points cannot be read, which the key check then refuses as unreadable.
 */
export function accountCircuitsIn(state: unknown, creation: readonly string[] = DEPLOYED_CIRCUITS): readonly string[] {
  let names: Set<string>;
  try {
    names = new Set(operationsOf(state).map(nameOf));
  } catch {
    // The key check reads the same entry points and refuses this state by name.
    return creation;
  }
  return accountCircuitsFor((name) => names.has(name), creation);
}

const asIs = (bytes: Uint8Array): Uint8Array => bytes;

/**
 * The vault's circuits are this build's, byte for byte, in every key slot, or the sentence that says not; read on a
 * deploy before it is paid for and on the chain's state before money is carried in.
 */
export function circuitsRefusal(
  state: unknown,
  verifierKeys: ReadonlyMap<string, Uint8Array>,
  what: string,
  circuits: readonly string[] = VAULT_CIRCUITS,
  whose = "the vault's",
  after = NOTHING_SENT,
  digest = asIs
): string | null {
  const expected = new Map(
    circuits.map((name) => {
      const compiled = verifierKeys.get(name);
      return [name, compiled === undefined ? [] : [compiled]] as [string, Uint8Array[]];
    })
  );
  return circuitThatIsNotWanted(state, expected, digest, what, whose, "this service's build", after)?.why ?? null;
}

/**
 * Every circuit of a state, or of `circuits` when named, is the one this app was built with, against the digests the
 * compiled contract carries (`expectedVk`); a build carrying none refuses every state.
 */
export function circuitsNotThisBuilds(
  state: unknown,
  expectedVk: Readonly<Record<string, string>> | undefined,
  digest: (bytes: Uint8Array) => Uint8Array,
  what: string,
  whose: string,
  circuits?: readonly string[]
): { readonly why: string; readonly circuit: string | null } | null {
  const pinned = expectedVk === undefined ? [] : Object.entries(expectedVk);
  const wanted = circuits === undefined ? pinned : pinned.filter(([name]) => circuits.includes(name));
  if (wanted.length === 0) {
    return {
      why: `${what}: this app was built without the digests of ${whose} circuits, so none of them can be checked. Nothing was sent.`,
      circuit: null
    };
  }
  const expected = new Map(
    wanted.map(([name, d]) => [name, [fromHex(String(d).toLowerCase())]] as [string, Uint8Array[]])
  );
  return circuitThatIsNotWanted(state, expected, digest, what, whose, "this app's build");
}

/** A contract's state at deploy starts with no money, any token at all refusing it, or the sentence that says not. */
export function startsHoldingMoney(initialState: unknown, what: string, after = NOTHING_SENT): string | null {
  const balance: unknown =
    typeof initialState === 'object' && initialState !== null && 'balance' in initialState
      ? initialState.balance
      : undefined;
  return balance instanceof Map && balance.size > 0 ? `${what}: it would start holding money.${after}` : null;
}

/** What a vault born held must be, as it was deployed. */
export interface VaultBornHeldExpectations {
  /** The company's account the vault is pinned to, 64 hex characters. */
  readonly account: string;
  /** The keys that hold the company's rules, and how many of them must sign: the vault is held by exactly these. */
  readonly holders: Committee;
  /** Every vault circuit's verifying key as this build compiled it, or its digest where `digest` is given, by circuit name. */
  readonly verifierKeys: ReadonlyMap<string, Uint8Array>;
  /** Makes a key's digest, for a caller that holds its build's digests and no key files. */
  readonly digest?: (key: Uint8Array) => Uint8Array;
  /** Why a state's circuits are none this product published, or null; given for a vault an earlier build may have made. */
  readonly published?: (state: unknown) => string | null;
  /** What a vault's state holds, read through the vault's own compiled ledger. Throws for a state that is not a vault's. */
  readonly startingLedgerOf: (initialState: unknown) => VaultStartingLedger;
}

/**
 * Who holds a contract, as its state says: its maintenance authority's committee (lower-case hex), threshold and
 * change counter; null when `authorityIn` refuses the state's authority.
 */
export function authorityOfState(contractState: unknown): (Committee & { readonly counter: bigint }) | null {
  const authority = authorityIn(contractState);
  if ('why' in authority) return null;
  return {
    committee: authority.committee.map((k) => ({ tag: k.tag, value: k.value })),
    threshold: authority.threshold,
    counter: authority.counter
  };
}

/** Why a vault's deploy is not held by exactly `holders`, untouched since, or null. */
function bornHeldByRefusal(state: unknown, holders: Committee, what: string, after: string): string | null {
  const authority = authorityOfState(state);
  if (
    authority === null ||
    authority.counter !== 0n ||
    !sameCommittee({ committee: authority.committee, threshold: authority.threshold }, holders)
  ) {
    return (
      `this is not ${what}: a vault is held from its first transaction by the company's committee, at the ` +
      `company's threshold, and this one is held by other keys, at another threshold, or was changed.${after}`
    );
  }
  return null;
}

/** Why a vault's state today is not held by exactly `holders`, the committee the company holds now, or null. */
function heldNowByRefusal(state: unknown, holders: Committee, what: string, after: string): string | null {
  const authority = authorityOfState(state);
  if (
    authority === null ||
    !sameCommittee({ committee: authority.committee, threshold: authority.threshold }, holders)
  ) {
    return (
      `this is not ${what}: it is held now by other keys, or at another threshold, than your company's super admins hold. ` +
      'Have the super admins make their change again, which moves every vault the company holds or retired, then adopt it ' +
      `again.${after}`
    );
  }
  return null;
}

/**
 * A vault as deployed is born held, or the sentence that says not: held by exactly the company's committee, never
 * changed, no money, this build's circuits, pinned to this company's account, and nothing only approved runs write.
 * @param now the vault's state today, for a retired vault adopted again: who holds it and its circuits are read off it.
 * @param after what the caller says came of it, a sentence of its own after a space, or nothing
 */
export function vaultBornHeldRefusal(
  initialState: unknown,
  expect: VaultBornHeldExpectations,
  what: string,
  now?: { readonly state: unknown },
  after = NOTHING_SENT
): string | null {
  const state = initialState;
  const held =
    now === undefined
      ? bornHeldByRefusal(state, expect.holders, what, after)
      : heldNowByRefusal(now.state, expect.holders, what, after);
  if (held !== null) return held;
  const notInstallable = whyNotInstallable(expect.holders);
  if (notInstallable !== null) return `this is not ${what}: ${notInstallable}${after}`;
  const money = startsHoldingMoney(state, `this is not ${what}`, after);
  if (money !== null) return money;
  const circuits = circuitsRefusal(
    now === undefined ? state : now.state,
    expect.verifierKeys,
    `this is not ${what}`,
    undefined,
    undefined,
    after,
    expect.digest
  );
  if (circuits !== null && (expect.published === undefined || expect.published(state) !== null)) return circuits;
  let start: VaultStartingLedger;
  try {
    start = expect.startingLedgerOf(state);
  } catch {
    return `this is not ${what}: its state is not a vault's.${after}`;
  }
  const pinned = bare(start.account);
  if (!HEX64.test(pinned)) return `this is not ${what}: its state is not a vault's.${after}`;
  if (pinned !== bare(expect.account)) {
    return (
      `this is not ${what}: it is pinned to a different company's account, so this company could ` +
      `never pay out of it.${after}`
    );
  }
  if (start.notes !== 0n || start.payments !== 0n || start.deposits !== 0n) {
    return (
      `this is not ${what}: it starts with records a new vault does not have - notes, payments ` +
      `or deposits already written - so its pool could never match it.${after}`
    );
  }
  if (start.retired) {
    return `this is not ${what}: it starts marked retired, so it would never take a deposit.${after}`;
  }
  if (start.converterSet) {
    return (
      `this is not ${what}: it starts with a converter set, which only the company's approved governance sets.` + after
    );
  }
  /* A vault takes money only once a run the account approved gave it a secret: a deploy that wrote any of these
     itself would skip that. */
  const unset = /^0{64}$/u;
  if (
    !unset.test(start.nonceCommitment) ||
    !unset.test(start.copiesWritten) ||
    start.splitJournal !== 0n ||
    start.secretCopies !== 0n ||
    start.reserved !== 0n
  ) {
    return (
      `this is not ${what}: it starts with a secret, a sealed copy, a split or a reserved entry already ` +
      "written, which only the company's approved runs may write, so it could take money nobody approved." +
      after
    );
  }
  return null;
}
