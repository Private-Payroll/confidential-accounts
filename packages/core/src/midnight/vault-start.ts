/** What starting a vault asks of the chain, made with the contracts' own functions, and how far the two ledgers show it got.
 * Every value is made the same way each time, so a start can run again from wherever it stopped. */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { type Ledger, ProposalKind } from 'vaults-contracts/account';
import type { Ledger as VaultLedger } from 'vaults-contracts/vault';

import { NO_ASSET } from '../core/assets.js';
import { fromHex, type Hex, HEX64 as HEX32, toHex, utf8 } from '../core/crypto.js';
import {
  bytesOfCells,
  isUsableSealingKey,
  SEALING_KEY_BYTES,
  sealSecretCopy,
  type SecretReader
} from './on-chain-seal.js';
import { type SumStep, sumTreeOfLeaves } from './payout-tree.js';
import { governanceMayBePastDeadline, voidedByARemoval } from './proposal-past-its-time.js';
import { type CopiesTreeCircuits, copiesTreeOf, type CopyStep } from './sealed-copies-tree.js';

const ZERO = new Uint8Array(32);
const ADOPTION_SALT = utf8('confidential-accounts/vault-adoption-salt/v1');
const RUN_SALT = utf8('confidential-accounts/vault-secret-run/salt/v1');
const RUN_NONCE = utf8('confidential-accounts/vault-secret-run/nonce/v1');

/** The vault's own functions a start is made from. */
export interface VaultStartPure extends CopiesTreeCircuits {
  secretCommitmentOf(vault: Uint8Array, secret: Uint8Array): Uint8Array;
  secretRunDetails(
    vault: Uint8Array,
    previous: Uint8Array,
    commitment: Uint8Array,
    copies: { field: bigint },
    count: bigint
  ): Uint8Array;
  copyKeyOf(commitment: Uint8Array, reader: Uint8Array, place: bigint): Uint8Array;
}

/** The account's own functions a start is made from. */
export interface AccountStartPure {
  adoptVaultPayload(vault: Uint8Array): Uint8Array;
  noVault(): Uint8Array;
  proposalIdOf(payload: Uint8Array, vault: Uint8Array, salt: Uint8Array): Uint8Array;
  runPayload(root: Uint8Array, payees: bigint, opensAt: bigint, closesAt: bigint, required: bigint): Uint8Array;
  payoutLeaf(details: Uint8Array, nonce: Uint8Array): Uint8Array;
}

const vaultBytes = (vault: string): Uint8Array => {
  if (typeof vault !== 'string' || !HEX32.test(vault)) {
    throw new Error(
      'a vault is named by its address, 64 lower-case hex characters, and this is not one. Nothing was built.'
    );
  }
  return fromHex(vault);
};

/* ------------------------------------------------------------ 1. adoption */

/** The adoption round for one vault: the payload its signers approve, the salt, and the identity they make. */
export interface AdoptionRound {
  readonly vault: Hex;
  readonly payload: Hex;
  readonly salt: Hex;
  readonly proposal: Hex;
}

/**
 * The adoption round of a vault, the same on every device; `again`, the proposal that retired it, gives a fresh identity.
 * @throws when `again` is not a proposal's identity.
 */
export function adoptionRoundOf(P: AccountStartPure, vault: Hex, again?: Hex): AdoptionRound {
  const v = vaultBytes(vault);
  const payload = P.adoptVaultPayload(v);
  const salt = fromHex(adoptionSaltOf(vault, again));
  return {
    vault,
    payload: toHex(payload),
    salt: toHex(salt),
    proposal: toHex(P.proposalIdOf(payload, P.noVault(), salt))
  };
}

/**
 * The salt of a vault's adoption round, or of its adoption again under `again`, the same on every device.
 * @throws when `again` is not a proposal's identity.
 */
export function adoptionSaltOf(vault: Hex, again?: Hex): Hex {
  if (again !== undefined && (typeof again !== 'string' || !HEX32.test(again))) {
    throw new Error(
      'the proposal that retired this vault is named by 64 lower-case hex characters, and this is not one. Nothing was built.'
    );
  }
  return toHex(
    sha256(new Uint8Array([...ADOPTION_SALT, ...vaultBytes(vault), ...(again === undefined ? [] : fromHex(again))]))
  );
}

/* ------------------------------------------------------------ 2. the secret run */

/** The sealing key a seat published on the company's account, or null for a seat that published none the seal can use. */
export function sealingKeyOf(account: Pick<Ledger, 'sealingKeys'>, seat: string): Uint8Array | null {
  const s = String(seat).toLowerCase();
  const leaf = HEX32.test(s) ? fromHex(s as Hex) : null;
  if (leaf === null || !account.sealingKeys.member(leaf)) return null;
  const key = bytesOfCells(account.sealingKeys.lookup(leaf), SEALING_KEY_BYTES);
  return isUsableSealingKey(key) ? key : null;
}

/** Each seat with the sealing key it published on the company's account; a seat with none the seal can use is refused. */
export function readersOnTheChain(account: Pick<Ledger, 'sealingKeys'>, seats: readonly string[]): SecretReader[] {
  return seats.map((s) => {
    const seat = String(s).toLowerCase() as Hex;
    const sealingKey = sealingKeyOf(account, seat);
    if (sealingKey === null) {
      throw new Error(
        `the seat ${seat} has published no sealing key the seal can use on the company's account, so no copy of the ` +
          "vault's secret can be sealed to it. Nothing was built. The seat publishes its key from its own wallet first."
      );
    }
    return { seat, sealingKey };
  });
}

/** A tree digest as a run keeps it: the field's 64 hex digits. */
export const digestHexOf = (field: bigint): Hex => field.toString(16).padStart(64, '0') as Hex;

/** The tree digest a run keeps as hex, as the vault's circuits take it. */
export const digestOfHex = (hex: string): { field: bigint } => ({ field: BigInt(`0x${hex}`) });

/** One signer's sealed copy, where it sits in the approved tree. */
export interface SecretCopyToWrite {
  readonly reader: Hex;
  readonly parts: readonly Hex[];
  readonly path: readonly CopyStep[];
}

/** Everything the first secret run is raised with and the secret is set with, made from the secret alone. */
export interface SecretRun {
  readonly vault: Hex;
  readonly previous: Hex;
  readonly commitment: Hex;
  readonly copies: readonly SecretCopyToWrite[];
  readonly copiesRoot: Hex;
  readonly count: bigint;
  /** The path to the first place past the last copy, which shows the vault no copy sits beyond the count. */
  readonly edge: readonly CopyStep[];
  readonly details: Hex;
  readonly nonce: Hex;
  readonly salt: Hex;
  /** The marker that is no asset, as bytes: what the run's root is made in. */
  readonly asset: Hex;
  readonly root: Hex;
  readonly payees: bigint;
  /** The one leaf's path in the run's sum tree. */
  readonly path: readonly SumStep[];
}

/**
 * A run that sets a vault's secret, made from the secret, the seats' published sealing keys and the commitment it
 * replaces. The run's leaf binds `previous`, so it can set its secret only in place of that one.
 */
export function secretRunOf(
  circuits: { readonly vault: VaultStartPure; readonly account: AccountStartPure },
  input: {
    readonly vault: Hex;
    readonly secret: Hex;
    readonly readers: readonly SecretReader[];
    readonly previous?: string;
  }
): SecretRun {
  const V = circuits.vault;
  const P = circuits.account;
  const v = vaultBytes(input.vault);
  if (typeof input.secret !== 'string' || !HEX32.test(input.secret)) {
    throw new Error('a vault\x27s secret is thirty-two bytes, and this is not one. Nothing was built.');
  }
  if (!input.secret.toLowerCase().endsWith('00')) {
    throw new Error(
      'a vault\x27s secret ends in a zero byte, so a later secret can carry it. This one does not, so ' +
        'nothing was built. Make the company\x27s record of the secret again before starting the vault.'
    );
  }
  const readers = [...new Map(input.readers.map((r) => [String(r.seat).toLowerCase(), r.sealingKey])).entries()].sort(
    ([a], [b]) => a.localeCompare(b)
  );
  if (readers.length === 0 || readers.some(([seat]) => !HEX32.test(seat))) {
    throw new Error(
      'a secret is sealed to every seat\x27s published sealing key, and no seat was given. Nothing was built.'
    );
  }
  if (input.previous !== undefined && (typeof input.previous !== 'string' || !HEX32.test(input.previous))) {
    throw new Error(
      'the commitment a secret run replaces is 64 lower-case hex characters, and this is not one. Nothing was built.'
    );
  }
  const previous = input.previous === undefined ? ZERO : fromHex(input.previous);
  const secret = fromHex(input.secret);
  const commitment = V.secretCommitmentOf(v, secret);
  const sealed = readers.map(([reader, sealingKey]) => ({
    reader,
    parts: sealSecretCopy({ vault: input.vault, secret: input.secret, reader: reader as Hex, sealingKey })
  }));
  const tree = copiesTreeOf(
    V,
    commitment,
    sealed.map((c) => ({ reader: fromHex(c.reader), parts: c.parts }))
  );
  const details = V.secretRunDetails(v, previous, commitment, { field: tree.root }, tree.count);
  const salt = hkdf(sha256, secret, RUN_SALT, v, 32);
  const nonce = hkdf(sha256, secret, RUN_NONCE, v, 32);
  const leaf = toHex(P.payoutLeaf(details, nonce));
  const asset = NO_ASSET;
  const sum = sumTreeOfLeaves([leaf], [0n], asset);
  return {
    vault: input.vault,
    previous: toHex(previous),
    commitment: toHex(commitment),
    copies: sealed.map((c, i) => ({ reader: c.reader, parts: c.parts.map(toHex), path: tree.paths[i]! })),
    copiesRoot: digestHexOf(tree.root),
    count: tree.count,
    edge: tree.edge,
    details: toHex(details),
    nonce: toHex(nonce),
    salt: toHex(salt),
    asset,
    root: sum.root,
    payees: 1n,
    path: sum.pathFor(0)
  };
}

const payloadOf = (
  P: AccountStartPure,
  run: SecretRun,
  window: { readonly opensAt: bigint; readonly closesAt: bigint }
): Hex => toHex(P.runPayload(fromHex(run.root), run.payees, window.opensAt, window.closesAt, 0n));

/** The run's identity with one window. */
export const secretRunProposalOf = (
  P: AccountStartPure,
  run: SecretRun,
  window: { readonly opensAt: bigint; readonly closesAt: bigint }
): Hex =>
  toHex(
    P.proposalIdOf(
      P.runPayload(fromHex(run.root), run.payees, window.opensAt, window.closesAt, 0n),
      fromHex(run.vault),
      fromHex(run.salt)
    )
  );

/** A vault's secret run's public parts, as the call that set its secret discloses them, numbers in decimal digits;
 * `previous` is absent for a first secret. */
export interface FirstSecretRunParts {
  readonly root: string;
  readonly opensAt: string;
  readonly closesAt: string;
  readonly salt: string;
  readonly nonce: string;
  readonly copiesRoot: string;
  readonly count: string;
  readonly previous?: string;
}

const DIGITS = /^[0-9]{1,20}$/u;

/**
 * A vault's secret run made again from its public parts: its identity, its payload and its root under a commitment.
 * @throws when a part is not one.
 */
export function firstSecretRunCarriedOf(
  circuits: { readonly vault: VaultStartPure; readonly account: AccountStartPure },
  vault: Hex,
  parts: FirstSecretRunParts
): { readonly proposal: Hex; readonly payload: Hex; rootUnder(commitment: string): Hex } {
  const V = circuits.vault;
  const P = circuits.account;
  const v = vaultBytes(vault);
  const hexes = [parts.root, parts.salt, parts.nonce, parts.copiesRoot];
  if (parts.previous !== undefined) hexes.push(parts.previous);
  if (
    hexes.some((h) => typeof h !== 'string' || !HEX32.test(h)) ||
    [parts.opensAt, parts.closesAt, parts.count].some((n) => typeof n !== 'string' || !DIGITS.test(n))
  ) {
    throw new Error(
      'these are not the public parts of a secret run: four or five values of 64 lower-case hex characters and three whole numbers.'
    );
  }
  const previous = parts.previous === undefined ? ZERO : fromHex(parts.previous);
  const payload = P.runPayload(fromHex(parts.root), 1n, BigInt(parts.opensAt), BigInt(parts.closesAt), 0n);
  return {
    proposal: toHex(P.proposalIdOf(payload, v, fromHex(parts.salt))),
    payload: toHex(payload),
    rootUnder: (commitment) => {
      if (typeof commitment !== 'string' || !HEX32.test(commitment))
        throw new Error('a secret\x27s commitment is 64 lower-case hex characters, and this is not one.');
      const details = V.secretRunDetails(
        v,
        previous,
        fromHex(commitment),
        digestOfHex(parts.copiesRoot),
        BigInt(parts.count)
      );
      return sumTreeOfLeaves([toHex(P.payoutLeaf(details, fromHex(parts.nonce)))], [0n], NO_ASSET).root;
    }
  };
}

/* ------------------------------------------------------------ reading the chain */

/** The parts of the account's ledger a start reads. */
export type AccountLedgerForAStart = Pick<
  Ledger,
  'threshold' | 'vaults' | 'retiredAt' | 'thresholds' | 'proposals' | 'approvalCounts' | 'removals'
>;

/* The account's own set of adopted vaults, by the compiled ledger's field name; nothing here resolves a vault's name. */
const ADOPTED_SET = 'vaults' as const;
const adoptedSetOf = (a: AccountLedgerForAStart) => a[ADOPTED_SET];

/** The parts of the vault's ledger a start reads. */
export type VaultLedgerForAStart = Pick<VaultLedger, 'nonceCommitment' | 'copiesWritten' | 'copiesRoot' | 'copies'>;

/** Where one proposal stands on the account. */
export interface RoundStanding {
  readonly proposal: Hex;
  /** Open on the account now. */
  readonly open: boolean;
  readonly approvals: number;
  /** How many approvals carrying it out needs now. */
  readonly needed: number;
  /**
   * A governance proposal that a removal has overtaken, which the account will never carry out. Always false for a run,
   * because a removal raises the approvals it needs instead (`needed`).
   */
  readonly stale: boolean;
  /** Read at a time: a governance round open past its deadline, or too near it for an approval sent now to reach the chain. */
  readonly expired?: true;
  /** Read for a seat: the account holds that seat's approval marker for it, so the account refuses the seat's approve. */
  readonly approvedHere?: boolean;
}

/** A proposal as a device raises or approves it: what it commits to, under which vault, with which salt. */
export interface RoundMadeOf {
  readonly payload: Hex;
  /** The vault the proposal names: `noVault()` for a governance round. */
  readonly named: Hex;
  readonly salt: Hex;
}

/** How far one vault's start has got, as the two ledgers say. */
export interface StartStanding {
  readonly adopted: boolean;
  /** The account holds the vault among those it has ever retired, adopted again since or not. */
  readonly retired: boolean;
  /** A secret of the vault's was once written in full, every sealed copy of it: the vault has been started. */
  readonly everStarted: boolean;
  readonly adoption: RoundStanding & RoundMadeOf;
  /** The removals and re-seats the account has counted, as the same block shows them. */
  readonly removals: number;
  /** Absent until the secret run is known: the secret is opened first, from the company's record or this seat's copy. */
  readonly secret?: {
    /** The vault holds this run's secret. */
    readonly set: boolean;
    /** The vault holds a secret that is neither this run's nor the one it replaces. */
    readonly another: boolean;
    /** The commitment the vault holds now, zero before its first secret. */
    readonly held: Hex;
    /** Every identity the account holds this run under, over any window, landed whether or not in its window now. */
    readonly landed: readonly Hex[];
    /**
     * Given when secrets were handed over to try: the one the vault last wrote in full, which a replacement carries.
     * Null when none was ever written in full, `unheld` when it is none of those handed over.
     */
    readonly earlier?: { readonly secret: Hex } | { readonly unheld: true } | null;
    /** The approved root of copies on the chain is this run's. */
    readonly rootIsThisRuns: boolean;
    /** The run, when the account holds it under one of its windows. */
    readonly run:
      | (RoundStanding &
          RoundMadeOf & {
            readonly opensAt: bigint;
            readonly closesAt: bigint;
            readonly inWindow: boolean;
            readonly beforeARemoval: boolean;
          })
      | null;
    /** The run as it would be raised with the window asked about, when one was. */
    readonly raise?: RoundMadeOf & { readonly proposal: Hex; readonly opensAt: bigint; readonly closesAt: bigint };
    /** For each copy, in the run's order, whether the vault holds it. */
    readonly written: readonly boolean[];
    /** The vault takes money: its secret is this one and every copy is written. */
    readonly started: boolean;
  };
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Where one proposal stands at `bar` approvals; with `approvedHere`, whether a seat's approval is counted, and with `now`,
 * in seconds, whether a governance round is past its deadline. */
export const standingOf = (
  a: Pick<AccountLedgerForAStart, 'proposals' | 'approvalCounts' | 'removals'>,
  proposal: Hex,
  bar: bigint,
  approvedHere?: (id: Uint8Array) => boolean,
  now?: bigint
): RoundStanding => {
  const id = fromHex(proposal);
  const open = a.proposals.member(id);
  const mine = approvedHere === undefined ? {} : { approvedHere: approvedHere(id) };
  if (!open) return { proposal, open, approvals: 0, needed: Number(bar), stale: false, ...mine };
  const record = a.proposals.lookup(id);
  const isRun = record.kind === ProposalKind.run;
  const removed = a.removals - record.removals;
  const higher = record.needed > bar ? record.needed : bar;
  return {
    proposal,
    open,
    approvals: Number(a.approvalCounts.lookup(id).read()),
    needed: Number(isRun ? higher + removed : higher),
    stale: voidedByARemoval(record, a.removals),
    ...(now !== undefined && governanceMayBePastDeadline(record, now) ? { expired: true as const } : {}),
    ...mine
  };
};

/**
 * The run a read reports: the one under `wanted`, or else the first whose window is open, or else the last. Two runs of
 * one secret can be open at once, so the order the ledger lists them in must not decide.
 */
export const runFor = <R extends { readonly proposal: Hex; readonly inWindow: boolean }>(
  runs: readonly R[],
  wanted?: Hex
): R | null =>
  (wanted === undefined ? undefined : runs.find((r) => r.proposal.toLowerCase() === wanted.toLowerCase())) ??
  runs.find((r) => r.inWindow) ??
  runs[runs.length - 1] ??
  null;

/** Whether a signer was removed after the proposal `id` was raised: the account's removals now exceed those it held at the raise. */
const removedSinceRaised = (a: Pick<AccountLedgerForAStart, 'proposals' | 'removals'>, id: Uint8Array): boolean =>
  a.proposals.member(id) && a.removals > a.proposals.lookup(id).removals;

/* The secret a replacement carries: among `held`, the one the vault last fully wrote (`copiesWritten`); null when
 * none was ever fully written. */
const earlierOf = (
  V: Pick<VaultStartPure, 'secretCommitmentOf'>,
  v: Uint8Array,
  written: Uint8Array,
  held: readonly string[]
): { readonly secret: Hex } | { readonly unheld: true } | null => {
  if (written.every((b) => b === 0)) return null;
  const secret = held
    .map((s) => String(s).toLowerCase())
    .find((s) => HEX32.test(s) && sameBytes(V.secretCommitmentOf(v, fromHex(s)), written));
  return secret === undefined ? { unheld: true } : { secret: secret as Hex };
};

type SecretRunStanding = NonNullable<NonNullable<StartStanding['secret']>['run']>;

/* Every run of this secret the account holds, each under one of the windows it keeps, in the ledger's order. */
const secretRunsOn = (
  P: AccountStartPure,
  a: AccountLedgerForAStart,
  run: SecretRun,
  at: { readonly bar: bigint; readonly now: bigint; readonly mine?: (id: Uint8Array) => boolean }
): SecretRunStanding[] => {
  const runs: SecretRunStanding[] = [];
  for (const [id, { kind, window }] of a.proposals) {
    if (kind !== ProposalKind.run || toHex(id) !== secretRunProposalOf(P, run, window)) continue;
    runs.push({
      ...standingOf(a, toHex(id), at.bar, at.mine),
      payload: payloadOf(P, run, window),
      named: run.vault,
      salt: run.salt,
      opensAt: window.opensAt,
      closesAt: window.closesAt,
      inWindow: window.opensAt <= at.now && at.now < window.closesAt,
      beforeARemoval: removedSinceRaised(a, id)
    });
  }
  return runs;
};

/**
 * How far a vault's start or secret run has got, read from both ledgers at one block. `beforeARemoval` marks a run
 * raised before a signer was removed: its copies go to seats that are gone, so no device approves it or carries it out.
 */
export function startStandingOf(
  circuits: { readonly vault: VaultStartPure; readonly account: AccountStartPure },
  input: {
    readonly vault: Hex;
    readonly account: AccountLedgerForAStart;
    readonly vaultLedger: VaultLedgerForAStart;
    readonly run?: SecretRun;
    readonly now: bigint;
    /** A window to make the run's identity with, for a device about to raise it. */
    readonly window?: { readonly opensAt: bigint; readonly closesAt: bigint };
    /** Whether the account holds this device's seat's approval marker for a proposal: each round then says so. */
    readonly approvedHere?: (id: Uint8Array) => boolean;
    /** Secrets this device holds for the vault, to find the one a replacement carries among (`earlier`). */
    readonly earlier?: readonly string[];
    /** For a vault the company retired and adopts again, the proposal that retired it (`adoptionRoundOf`). */
    readonly again?: Hex;
  }
): StartStanding {
  const V = circuits.vault;
  const P = circuits.account;
  const a = input.account;
  const mine = input.approvedHere;
  const v = vaultBytes(input.vault);
  const adoption = adoptionRoundOf(P, input.vault, input.again);
  const adopted = adoptedSetOf(a).member(v);
  const out: StartStanding = {
    adopted,
    retired: a.retiredAt.member(v),
    everStarted: input.vaultLedger.copiesWritten.some((b) => b !== 0),
    removals: Number(a.removals),
    adoption: {
      ...standingOf(a, adoption.proposal, a.threshold, mine, input.now),
      payload: adoption.payload,
      named: toHex(P.noVault()),
      salt: adoption.salt
    }
  };
  if (input.run === undefined) return out;
  const run = input.run;
  const commitment = fromHex(run.commitment);
  const onChain = input.vaultLedger.nonceCommitment;
  const set = sameBytes(onChain, commitment);
  const another = !set && onChain.some((b) => b !== 0) && !sameBytes(onChain, fromHex(run.previous));
  const { copiesRoot, copies, copiesWritten } = input.vaultLedger;
  const rootIsThisRuns =
    copiesRoot.member(commitment) && copiesRoot.lookup(commitment).field === digestOfHex(run.copiesRoot).field;
  const written = run.copies.map((c, place) =>
    copies.member(V.copyKeyOf(commitment, fromHex(c.reader), BigInt(place)))
  );
  const started = set && sameBytes(copiesWritten, commitment);
  const bar = a.thresholds.member(v) ? a.thresholds.lookup(v) : a.threshold;
  const runs = secretRunsOn(P, a, run, { bar, now: input.now, ...(mine === undefined ? {} : { mine }) });
  const landed = runs.map((r) => r.proposal);
  const found = runFor(runs, input.window === undefined ? undefined : secretRunProposalOf(P, run, input.window));
  const raise =
    input.window === undefined
      ? {}
      : {
          raise: {
            proposal: secretRunProposalOf(P, run, input.window),
            payload: payloadOf(P, run, input.window),
            named: run.vault,
            salt: run.salt,
            opensAt: input.window.opensAt,
            closesAt: input.window.closesAt
          }
        };
  const earlier = input.earlier === undefined ? {} : { earlier: earlierOf(V, v, copiesWritten, input.earlier) };
  return {
    ...out,
    secret: {
      set,
      another,
      held: toHex(onChain),
      landed,
      rootIsThisRuns,
      run: found,
      written,
      started,
      ...raise,
      ...earlier
    }
  };
}
