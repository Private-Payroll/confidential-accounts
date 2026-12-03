/**
 * The boundary between the product and Midnight: the Ledger, ProofSystem and CommitmentScheme interfaces and their simulations.
 * Browser entry points import it, so reach `src/midnight/` only through a dynamic import or the SDK's WebAssembly joins the page.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import type { Vouched } from '../midnight/record-tree.js';
import type { AssetId } from './assets.js';
import type { Hex, Sealed } from './crypto.js';
import { fromHex as fromHexKey, randomBytes, toHex, utf8 } from './crypto.js';
import type { WiringName } from './provenance.js';

export { type Circuit, type ProofSystem, SimulatedProofSystem } from './proof-system.js';

/** A transaction handed to the chain; `transactionHash` is set when the fee was paid again and another transaction was sent. */
export interface TxRef {
  ref: string;
  at: string;
  transactionHash?: string | null;
}

export interface LedgerRecord {
  commitment: Hex;
  sealedState: Sealed;
  updatedAt: string;
}

/**
 * A sealed state and the epoch of the viewing key that sealed it.
 * The epoch travels with it because the value a state is filed under is one constant for every state.
 */
export interface SealedStateAt {
  keyEpoch: number;
  sealed: Sealed;
}

/** The change a proposal makes rather than the state it results in, so a deposit made during a round is not discarded. */
export interface StateChange {
  /** The asset that moves; nothing opens the change commitment, so the payout leaf's token is what refuses another token. */
  asset: AssetId;
  /** How much leaves the account, in `asset`'s smallest unit; zero for every governance round. */
  amount: bigint;
  /** Digest over the entries this change appends to the log. */
  batchDigest: Hex;
  /** The proposal's salt: every governance circuit recomputes the proposal's id from it, so it travels in the sealed payload. */
  salt: Hex;
  /** A payroll run's records head and random value, from which its salt is made; absent on every other proposal. */
  vouched?: Vouched;
}

/** The caller's view of one asset before a transition. */
export interface StateView {
  /** The asset this call concerns. */
  asset: AssetId;
  /** The account's asset blinding, passed on each call because only a key holder can read it from the sealed state. */
  assetBlinding: Hex;
}

/** What the chain says publicly about an account's rounds; every field is public in the contract by design. */
export interface LedgerStatus {
  /**
   * One entry per asset held; both ledgers answer `[]`, since the account keeps no books.
   * An entry's `key` is opaque (`assetKeyOf(assetId, accountBlinding)`), not an asset code.
   */
  assets: { key: string; commitment: Hex }[];
  /** Every proposal open now: `id` is its blinded commitment, `approvals` its public count. */
  openProposals: { id: Hex; change: Hex; approvals: number }[];
  /** The account's own threshold: the bar for whatever concerns no vault, and for every vault with no rule of its own. */
  threshold: number;
  /**
   * One entry per vault given its own rule, as the contract's `thresholds` map holds them; a vault absent inherits.
   * Never write a row holding the account's own number: it stops agreeing the day the account's threshold moves.
   */
  vaultThresholds: { vault: Hex; threshold: number }[];
  /** How many signers are seated; a threshold is never set above it. */
  signerCount: number;
  /**
   * How many payments the account has recorded as completed, account-wide (the contract's `movements`).
   * The simulated ledger answers 0 as a constant: read no evidence into it.
   */
  movementCount: number;
  /** Every vault this account has ever retired (the keys of the contract's `retiredAt`); the simulated ledger answers `[]`. */
  retiredVaults: Hex[];
}

/** Who is acting: an id and the public leaf; the secrets a call needs are witness data and never travel here. */
export interface SignerRef {
  signerId: string;
  /** The signer's blinded leaf, as the on-chain tree holds it. */
  leaf: Hex;
}

/** What it takes to bring an account into existence on a ledger. */
export interface AccountOpening {
  /**
   * The blinded leaves of the founding signers, `[0]` the founding signer; both ledgers refuse an empty array.
   * `MidnightLedger.open` seats only the first and refuses more: every later seat comes from an invitation.
   */
  signerLeaves: Hex[];
  threshold: number;
  /** The company's label, written into the account by its constructor; drawn by the founding signer's wallet, never here. */
  companyLabel?: CompanyLabel | null;
  /** The account's asset blinding, made once: every approved change commitment names its asset under it. */
  assetBlinding: Hex;
  sealedState: SealedStateAt;
}

/** Where an address came from: `'simulated'` means this process invented it, in the shape a chain address has. */
export const ADDRESS_SOURCES = ['chain', 'simulated'] as const;
export type AddressSource = (typeof ADDRESS_SOURCES)[number];

/** An address and where it came from, handed out together so a caller cannot read one without the other. */
export interface LedgerAddress {
  readonly value: string;
  readonly source: AddressSource;
}

/**
 * A payroll run as the chain is asked to open one: the run branch's arguments, in their order.
 * `opensAt` and `closesAt` are seconds, not milliseconds; `vault` is folded into the proposal's id and is never `noVault()`.
 */
export interface RunProposal {
  /** The payout tree's root. The chain never sees a payee. */
  root: Hex;
  /** How many leaves the tree has. Bound into the payload, so a run cannot be declared finished early. */
  payees: bigint;
  opensAt: bigint;
  closesAt: bigint;
  vault: Hex;
  /** The approvals the run's total needs under its vault's spending policy, bound into the payload; absent is zero. */
  required?: bigint;
}

/** Which of the payees asked about the account has recorded a completed payment for, bounded by the caller's list. */
export interface PaymentsAmong {
  /**
   * Whether this ledger can answer at all.
   * False is not "nobody was paid": never show it as people still owed money.
   */
  known: boolean;
  /** The leaves asked about that the account holds a completed payment for, in the order asked; empty when `known` is false. */
  paid: Hex[];
}

/** An account on a ledger: its reads, and a write per contract circuit, so a caller drives one sequence on simulation and chain. */
/** What a send hands the fee payer's lane: `started` is awaited as its write leaves the queue, before anything is sent. */
export interface WriteStart {
  readonly started?: () => Promise<void>;
}

export interface Ledger {
  /** Brings the account into being. On Midnight, deploying the contract. */
  open(accountId: string, opening: AccountOpening): Promise<TxRef>;

  /**
   * The company's own address as the ledger assigned it, or null when it has no such account; nothing above may mint one.
   * Kept on the record at opening: the company's keyring key is derived from it, so a changed address stops opening.
   */
  address(accountId: string): Promise<LedgerAddress | null>;

  /** The public lifecycle state. Null when the account is not on this ledger. */
  status(accountId: string): Promise<LedgerStatus | null>;

  /**
   * Which of a run's payout leaves have been paid, or null when the account is not on this ledger.
   * A read, never an authorisation: the contract is what refuses paying a payee twice.
   */
  paidAmong(accountId: string, leaves: Hex[]): Promise<PaymentsAmong | null>;

  /** Which of these nonces the account has recorded a payment for, answered as `paidAmong` answers; null when not here. */
  paidOnceAmong(accountId: string, nonces: Hex[]): Promise<PaymentsAmong | null>;

  /** Whether the account's signer set holds this leaf now, read from the chain; null when the account is not there. */
  holdsSigner?(accountId: string, leaf: Hex): Promise<boolean | null>;

  /**
   * Opens a governance round on commitments to its payload and its change, for `vault` (`noVault()` when none).
   * `vault` has no default: it is folded into the proposal's id. `raiseBy` is the block time, in seconds, the raise ends.
   */
  propose(
    accountId: string,
    payloadHash: Hex,
    change: StateChange,
    by: SignerRef,
    vault: Hex,
    raiseBy?: bigint
  ): Promise<TxRef>;
  /** Raises a company change as the `proposeCompanyChange` circuit does: no vault, no payment window, the raiser counted. */
  proposeCompanyChange?(
    accountId: string,
    payloadHash: Hex,
    salt: Hex,
    by: SignerRef,
    raiseBy?: bigint
  ): Promise<TxRef>;

  /**
   * Raises a payroll run through the circuit's run branch; a run raised through `propose` could never be paid.
   * @returns the proposal's id, which only the chain's `runPayload` derives.
   */
  proposeRun(
    accountId: string,
    run: RunProposal,
    change: StateChange,
    by: SignerRef,
    raiseBy?: bigint
  ): Promise<TxRef & { proposalId: Hex }>;

  /** One approval by one signer for the proposal `proposalId` names. */
  approve(accountId: string, proposalId: Hex, by: SignerRef): Promise<TxRef>;

  /** Withdraws one proposal; the account's other proposals and their approvals are untouched. */
  cancel(accountId: string, proposalId: Hex, by: SignerRef): Promise<TxRef>;

  /** Removes a signer by clearing their slot in the signer tree, named only by their already public blinded leaf. */
  removeSigner(accountId: string, removedLeaf: Hex, proposalId: Hex, by: SignerRef): Promise<TxRef>;

  /** Changes the account's threshold on chain; either direction needs the current threshold's approvals. */
  setThreshold(accountId: string, newThreshold: number, proposalId: Hex, by: SignerRef): Promise<TxRef>;

  /** Gives one vault its own threshold or changes it, a governance round measured against the account's threshold. */
  setVaultThreshold(
    accountId: string,
    vault: Hex,
    newThreshold: number,
    proposalId: Hex,
    by: SignerRef
  ): Promise<TxRef>;

  /** True only on a ledger whose companies are sealed, signed and deployed on their founding signer's device. */
  readonly takesCompaniesFromTheirFoundingSigner?: boolean;

  /** The state as sealed under `keyEpoch`. Null when there is none at that epoch. */
  fetch(accountId: string, keyEpoch: number): Promise<LedgerRecord | null>;

  describe(): string;

  /**
   * The write this ledger is waiting on, or null when none; absent on a ledger that sends nothing that can stall.
   * It names the kind of write and its age, never the company.
   */
  writeInFlight?(): WriteInFlight | null;

  /** Sends a transaction a signer's device already proved, paying its fee; a refusal before sending says nothing was sent. */
  submitProven?(accountId: string, proven: Uint8Array): Promise<TxRef>;

  /** Sends a proved transaction only when it is exactly one call to `circuit` on the company's contract. */
  submitProvenCall?(accountId: string, proven: Uint8Array, circuit: string, sending?: WriteStart): Promise<TxRef>;

  /** Sends a transaction a signer's device built for one of the company's vaults; `check` refuses it before anything is booked. */
  sendVault?(
    accountId: string,
    what: string,
    arrival: VaultTxArrival,
    bytes: Uint8Array,
    check: (tx: unknown) => string | null | Promise<string | null>,
    read: (bytes: Uint8Array) => Promise<unknown>,
    sending?: WriteStart
  ): Promise<VaultTxSent>;

  /** Adds only the network fee to a transaction a signer's device proved and hands it back, for its own sender to submit. */
  feeAddedTo?(
    accountId: string,
    what: string,
    arrival: VaultTxArrival,
    bytes: Uint8Array,
    check: (tx: unknown) => string | null | Promise<string | null>,
    read: (bytes: Uint8Array) => Promise<unknown>
  ): Promise<FeeAdded>;

  /**
   * Which implementation is answering, as a closed word written onto records; `describe()` is prose and may change.
   * Read off the ledger that did the writing, never from whatever chose it.
   */
  readonly wiring: WiringName;
}

/** A write that has started and not yet settled, as a person reading a health check sees it. */
export interface WriteInFlight {
  /** What the write is, in the product's words: `opening an account`. */
  readonly what: string;
  /** When it started, as an ISO 8601 instant. */
  readonly since: string;
  /** Whole seconds it has been running. */
  readonly seconds: number;
  /** True once it has run longer than a write should; later writes through the same fee payer are then refused, not queued. */
  readonly overdue: boolean;
  /** Later writes queued behind it and not yet refused. */
  readonly waiting: number;
}

/**
 * The value a sealed blob is filed under; both ledgers call it with `[]`, so it is one constant and tells no states apart.
 * Not a commitment the contract holds: never verify against it.
 */
export const viewDigestOf = (assets: readonly { key: string; commitment: Hex }[]): Hex =>
  toHex(
    sha256(
      utf8(
        'account-view:' +
          [...assets]
            .map((a) => `${a.key}=${a.commitment}`)
            .sort()
            .join(',')
      )
    )
  );

/** The simulated half of the contract's `signerInvitePayload`, domain separated so an approval to pay cannot seat anybody. */
const simulatedSignerInvitePayload = (address: Hex, scope: Hex, newThreshold: number): Hex =>
  toHex(sha256(utf8('midnight-accounts:invite-signer:' + address + ':' + scope + ':' + newThreshold)));

/** The SIMULATED half of the contract's `inviteAddressOf`: a commitment to a coin public key under a salt. */
const simulatedInviteAddressOf = (coinPublicKey: Hex, salt: Hex): Hex =>
  toHex(hmac(sha256, fromHexKey(salt), utf8('invite-address:' + coinPublicKey)));

/** The SIMULATED half of the contract's `coinPublicKeyOf`. */
const simulatedCoinPublicKeyOf = (coinSecretKey: Hex): Hex => toHex(sha256(utf8('simulated-coin-pk:' + coinSecretKey)));

/** The simulated half of the contract's `removeAndSetThresholdPayload`, separated so an approval to seat cannot remove. */
const simulatedSignerRemovePayload = (removedLeaf: Hex, newThreshold: number): Hex =>
  toHex(sha256(utf8('midnight-accounts:remove-thresh:' + removedLeaf + ':' + newThreshold)));

/** The simulated half of the contract's `setThresholdPayload`, separated from the payment, seat and removal payloads. */
const simulatedSignerThresholdPayload = (newThreshold: number): Hex =>
  toHex(sha256(utf8('midnight-accounts:set-threshold:' + newThreshold)));

/**
 * The simulated half of `setVaultThresholdPayload`, with its own domain so moving one vault's bar cannot move the account's.
 * The vault is in the payload (the vault it is about) as well as in the id (`noVault()`, the vault it is for).
 */
const simulatedVaultThresholdPayload = (vault: Hex, newThreshold: number): Hex =>
  toHex(sha256(utf8('midnight-accounts:vault-thresh:' + vault + ':' + newThreshold)));

/**
 * What the simulated ledger stores beside an open company change: the contract's `companyChangeMark()`, its text's
 * own bytes padded to 32 as the contract's `pad(32, ...)` writes them.
 */
export const SIMULATED_COMPANY_CHANGE_MARK: Hex = (() => {
  const padded = new Uint8Array(32);
  padded.set(utf8('midnight-accounts:company-change'));
  return toHex(padded);
})();

/**
 * Simulated state for one account, mirroring the contract's public ledger fields one for one.
 * Its approval marks are `leaf@proposal`, which show who approved where the contract's nullifiers hide it.
 */
interface SimAccount {
  signerLeaves: Set<Hex>;
  threshold: number;
  /** Thirty-two random bytes in the spelling a chain contract address has, handed out once at `open`; nothing here is durable. */
  address: string;
  /** The account's asset blinding, so `status()` reports the opaque keys a chain would. */
  assetBlinding: Hex;
  /**
   * Every approval mark ever given, as the contract's `approvals` set.
   * Kept after a proposal closes, so one raised again with the same salt takes no second approval from a signer.
   */
  spentApprovals: Set<string>;
  /** Every open proposal, keyed by its blinded id; settling one burns no approvals given to another. */
  openProposals: Map<
    Hex,
    {
      payloadHash: Hex;
      change: Hex;
      approvals: Set<string>;
      /** The vault the proposal concerns, kept because the simulation has no salt to recompute its id from at spend time. */
      vault: Hex;
    }
  >;
  /**
   * The window of every open run, as the contract's `runWindow`; governance rounds have no row.
   * The chain's block-time rules on it (`cancel`, `closeExpiredRun`) are not enforced here: this layer has no clock.
   */
  runWindows: Map<Hex, { opensAt: bigint; closesAt: bigint }>;
  /** The vaults given their own threshold, as the contract's `thresholds`; empty on a new account, absence meaning inherit. */
  vaultThresholds: Map<Hex, number>;
  /** Every movement settled, as blinded commitments; nothing in the simulation writes it, so it stays empty. */
  movements: Set<Hex>;
  /* One ciphertext per key epoch, as the real store keeps them, so a test cannot pass on behaviour the store lacks. */
  sealedStates: Map<number, Sealed>;
  keyEpoch: number;
  updatedAt: string;
}

/**
 * What an invitee's device holds to take the seat an approved invitation names.
 * The coin secret key is the wallet's own; on the chain it never leaves the wallet's proof.
 */
export interface InvitedSeat {
  readonly proposalId: Hex;
  readonly coinSecretKey: Hex;
  readonly addressSalt: Hex;
  readonly signerPublicKey: Hex;
  readonly blinding: Hex;
  readonly scope: Hex;
  /** The threshold the invitation sets once the seat is taken; 0 keeps the one in force. */
  readonly newThreshold: number;
}

/** The ledger locally and without consensus, refusing the sequences the chain refuses; it cannot say whether a circuit proves. */
export class SimulatedLedger implements Ledger {
  /** Nothing this class writes has ever been near a chain, and it says so itself. */
  readonly wiring = 'simulated' as const;
  private accounts = new Map<string, SimAccount>();
  constructor(
    /** Must be the scheme `AccountService` uses, with no default, so the answer comes from one place. */
    private commitments: CommitmentScheme
  ) {}

  /** The scheme this ledger was handed, so a test can check the ledger and scheme were built as a pair. */
  get scheme(): CommitmentScheme {
    return this.commitments;
  }

  async open(accountId: string, opening: AccountOpening): Promise<TxRef> {
    if (this.accounts.has(accountId)) throw new Error('account is already open on this ledger');
    if (opening.threshold < 1 || opening.threshold > opening.signerLeaves.length) {
      throw new Error(`threshold ${opening.threshold} is not valid for ${opening.signerLeaves.length} signers`);
    }
    const at = new Date().toISOString();
    this.accounts.set(accountId, {
      signerLeaves: new Set(opening.signerLeaves),
      threshold: opening.threshold,
      /* Sixty-four lower-case hex characters, the chain's spelling of a contract address. */
      address: toHex(randomBytes(32)),
      assetBlinding: opening.assetBlinding,
      // Empty, exactly as the contract's constructor leaves `openProposals`.
      openProposals: new Map(),
      // Empty, exactly as the contract's constructor leaves `approvals`.
      spentApprovals: new Set(),
      // Empty, exactly as the contract's constructor leaves `thresholds`.
      vaultThresholds: new Map(),
      // Empty, exactly as the contract's constructor leaves `runWindow`.
      runWindows: new Map(),
      movements: new Set(),
      sealedStates: new Map([[opening.sealedState.keyEpoch, opening.sealedState.sealed]]),
      keyEpoch: opening.sealedState.keyEpoch,
      updatedAt: at
    });
    return this.ref(at);
  }

  /** The address assigned at `open`; it is forgotten when this process ends, so `AccountService.create` writes it down. */
  async address(accountId: string): Promise<LedgerAddress | null> {
    const a = this.accounts.get(accountId);
    /* Said, because the shape cannot say it: data sealed under an invented address loses its key once a contract is deployed. */
    return a ? { value: a.address, source: 'simulated' } : null;
  }

  async status(accountId: string): Promise<LedgerStatus | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    return {
      // The account keeps no books, so there are no per-asset commitments to report.
      assets: [],
      openProposals: [...a.openProposals.entries()]
        .map(([id, p]) => ({ id, change: p.change, approvals: p.approvals.size }))
        .sort((x, y) => x.id.localeCompare(y.id)),
      threshold: a.threshold,
      /* Sorted, so two reads of an unchanged account answer the same. */
      vaultThresholds: [...a.vaultThresholds.entries()]
        .map(([vault, threshold]) => ({ vault, threshold }))
        .sort((x, y) => x.vault.localeCompare(y.vault)),
      signerCount: a.signerLeaves.size,
      /* Always zero and empty: nothing here writes `movements` or retires a vault; never point a payment detector at this class. */
      movementCount: a.movements.size,
      retiredVaults: []
    };
  }

  /** Answers `known: false`: this class records no payments, and an empty `paid` would say nobody was paid. */
  async paidAmong(accountId: string, _leaves: Hex[]): Promise<PaymentsAmong | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    return { known: false, paid: [] };
  }

  /** This class records no payments, so it answers that it does not know; see `paidAmong`. */
  async paidOnceAmong(accountId: string, _nonces: Hex[]): Promise<PaymentsAmong | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    return { known: false, paid: [] };
  }

  async holdsSigner(accountId: string, leaf: Hex): Promise<boolean | null> {
    const a = this.accounts.get(accountId);
    return a ? a.signerLeaves.has(leaf) : null;
  }

  async propose(
    accountId: string,
    payloadHash: Hex,
    change: StateChange,
    by: SignerRef,
    vault: Hex,
    _raiseBy?: bigint
  ): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    /*
     * A governance proposal names no vault, as the contract refuses one: with a vault it would mint the id a run mints,
     * with no payment window, so a payment could be recorded against it and `cancel` could not stop it.
     */
    if (vault !== this.commitments.noVault()) {
      throw new Error(
        'a governance round cannot name a vault: it would mint the same id a payroll run ' +
          'mints, with no payment window, which recordPayment can pay and cancel cannot stop.'
      );
    }
    const id = this.commitments.proposalId(payloadHash, change.salt, vault);
    /* The payload is kept beside the change: without the salt at spend time the simulation compares the payload, not the id. */
    return this.openProposal(a, id, payloadHash, this.changeCommitmentOf(a, change), by, vault);
  }

  async proposeCompanyChange(
    accountId: string,
    payloadHash: Hex,
    salt: Hex,
    by: SignerRef,
    _raiseBy?: bigint
  ): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const vault = this.commitments.noVault();
    const id = this.commitments.proposalId(payloadHash, salt, vault);
    return this.openProposal(a, id, payloadHash, SIMULATED_COMPANY_CHANGE_MARK, by, vault);
  }

  /**
   * Opens a proposal with `stored` beside it, refusing an id already open; the raise counts as the raiser's approval.
   * The raiser's mark is added unchecked, as the contract adds it, so raising again with the same salt counts once more.
   */
  private openProposal(a: SimAccount, id: Hex, payloadHash: Hex, stored: Hex, by: SignerRef, vault: Hex): TxRef {
    if (a.openProposals.has(id)) throw new Error('that proposal is already open');
    const raiser = `${by.leaf}@${id}`;
    a.spentApprovals.add(raiser);
    a.openProposals.set(id, { payloadHash, change: stored, approvals: new Set([raiser]), vault });
    return this.touch(a);
  }

  /**
   * Raises a payroll run as the contract's run branch does: a `runPayload` id, a `runWindows` row and a real vault.
   * Nothing here pays against the id: a green run through this class does not show that a vault could spend it.
   */
  async proposeRun(
    accountId: string,
    run: RunProposal,
    change: StateChange,
    by: SignerRef,
    _raiseBy?: bigint
  ): Promise<TxRef & { proposalId: Hex }> {
    const a = this.requireSigner(accountId, by);

    /* Refused here as on chain, so a person gets a sentence before a fee: a run with no payees, a window that ends first. */
    if (run.payees < 1n) throw new Error('a payroll run needs at least one payee');
    if (run.opensAt >= run.closesAt) {
      throw new Error(
        `this run's window closes at ${run.closesAt} and opens at ${run.opensAt}, ` +
          'so no payment could ever fall inside it'
      );
    }
    /* As `MidnightLedger` refuses it: block time is seconds, and a millisecond window opens in the year 56000. */
    if (run.closesAt > 32_503_680_000n) {
      throw new Error(
        `this run's window closes in the year ${new Date(
          Number(run.closesAt) * 1000
        ).getUTCFullYear()}, which is not a time in seconds. Block time is seconds since the ` +
          'Unix epoch, not milliseconds.'
      );
    }
    /* A run raised at `noVault()` could never be paid: a vault recomputes the id from its own address (`runIdOf`). */
    if (run.vault === this.commitments.noVault()) {
      throw new Error(
        'a payroll run must name the vault that will pay it: the vault is folded into the ' +
          'proposal id and recordPayment recomputes the id from it, so a run raised at the ' +
          'no-vault sentinel is one no vault can ever present.'
      );
    }

    const payloadHash = this.commitments.runPayload(
      run.root,
      run.payees,
      run.opensAt,
      run.closesAt,
      run.required ?? 0n
    );
    const id = this.commitments.proposalId(payloadHash, change.salt, run.vault);

    /*
     * The raise counts as the raiser's approval. The contract counts a run's raiser only when their rights let them
     * approve on the run's vault; this simulation holds no rights, so every raiser here may approve and is counted.
     */
    this.openProposal(a, id, payloadHash, this.changeCommitmentOf(a, change), by, run.vault);
    /* The window's row is what tells a run from a governance round, as on chain. */
    a.runWindows.set(id, { opensAt: run.opensAt, closesAt: run.closesAt });
    return { ...this.touch(a), proposalId: id };
  }

  /** A run's approved window, or `undefined` when that id is not a run; off the `Ledger` interface, as `publicView` is. */
  runWindowOf(accountId: string, proposalId: Hex): { opensAt: bigint; closesAt: bigint } | undefined {
    return this.accounts.get(accountId)?.runWindows.get(proposalId);
  }

  async approve(accountId: string, proposalId: Hex, by: SignerRef): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const p = a.openProposals.get(proposalId);
    if (!p) throw new Error('there is no open proposal with that id');
    /* `leaf@proposal` where the contract burns `approvalNullifier`; kept for the account's life, across a close. */
    const nullifier = `${by.leaf}@${proposalId}`;
    if (a.spentApprovals.has(nullifier)) throw new Error('you have already approved this proposal');
    a.spentApprovals.add(nullifier);
    p.approvals.add(nullifier);
    return this.touch(a);
  }

  async cancel(accountId: string, proposalId: Hex, by: SignerRef): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    if (!a.openProposals.has(proposalId)) {
      throw new Error('there is no open proposal with that id');
    }
    a.openProposals.delete(proposalId);
    /* A window outliving its proposal would mark an id no longer open as a run; the contract's `closeProposal` drops it too. */
    a.runWindows.delete(proposalId);
    return this.touch(a);
  }

  /**
   * Takes the seat an approved invitation names, as the contract's `seatInvited`: the leaf is built here, never handed in.
   * Refuses a leaf already seated, an unapproved invitation, and a threshold not a whole number or above the seats.
   */
  async seatInvited(accountId: string, seat: InvitedSeat): Promise<TxRef> {
    const a = this.accounts.get(accountId);
    if (!a) throw new Error('account is not open on this ledger');
    const address = this.commitments.inviteAddressOf(
      this.commitments.coinPublicKeyOf(seat.coinSecretKey),
      seat.addressSalt
    );
    const approved = this.requireApproved(a, seat.proposalId);
    if (approved.payloadHash !== this.commitments.signerInvitePayload(address, seat.scope, seat.newThreshold)) {
      throw new Error('that proposal does not invite this wallet with these rights');
    }
    const leaf = this.commitments.signerLeaf(seat.signerPublicKey, seat.blinding, seat.scope);
    if (a.signerLeaves.has(leaf)) throw new Error('that signer is already on this account');
    /* The contract's `Uint<64>` keeps the range its type holds; a `number` here keeps it by this check. */
    if (!Number.isSafeInteger(seat.newThreshold) || seat.newThreshold < 0) {
      throw new Error('the threshold an invitation sets must be a whole number; 0 keeps the one in force');
    }
    if (seat.newThreshold !== 0 && a.signerLeaves.size + 1 < seat.newThreshold) {
      throw new Error('the threshold an invitation sets cannot exceed the signers seated once it is taken');
    }
    a.signerLeaves.add(leaf);
    if (seat.newThreshold !== 0) a.threshold = seat.newThreshold;
    a.openProposals.delete(seat.proposalId);
    return this.touch(a);
  }

  async removeSigner(accountId: string, removedLeaf: Hex, proposalId: Hex, by: SignerRef): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const approved = this.requireApproved(a, proposalId);
    if (approved.payloadHash !== this.commitments.signerRemovePayload(removedLeaf, 0)) {
      throw new Error('that proposal is not for this removal');
    }
    if (!a.signerLeaves.has(removedLeaf)) throw new Error('that leaf is not on this account');
    /* Refused before the removal, where the contract checks after: an account below its threshold could never approve again. */
    if (a.signerLeaves.size - 1 < a.threshold) {
      throw new Error(
        `that would leave ${a.signerLeaves.size - 1} signers against a threshold of ` +
          `${a.threshold}, and the account could never approve anything again`
      );
    }

    a.signerLeaves.delete(removedLeaf);
    a.openProposals.delete(proposalId);
    return this.touch(a);
  }

  async setThreshold(accountId: string, newThreshold: number, proposalId: Hex, by: SignerRef): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const approved = this.requireApproved(a, proposalId);
    if (approved.payloadHash !== this.commitments.signerThresholdPayload(newThreshold)) {
      throw new Error('that proposal is not for this threshold');
    }
    /* `Number.isInteger` as `setVaultThreshold` has it, so the two floors are spelled alike. */
    if (!Number.isInteger(newThreshold) || newThreshold < 1) {
      throw new Error('the threshold must be at least one');
    }
    /* A threshold above the seated signers would leave an account that can never approve anything again. */
    if (newThreshold > a.signerLeaves.size) {
      throw new Error(
        `the threshold cannot exceed the ${a.signerLeaves.size} signers on this account, ` +
          'or one signer could seat their own'
      );
    }

    a.threshold = newThreshold;
    /* Other open proposals keep their approvals and are measured against the new threshold when they settle. */
    a.openProposals.delete(proposalId);
    return this.touch(a);
  }

  /**
   * Gives one vault its own threshold, as the contract's `setVaultThreshold` does.
   * Measured against the account's threshold (the proposal names `noVault()`), so a vault's lowered bar never lowers itself.
   */
  async setVaultThreshold(
    accountId: string,
    vault: Hex,
    newThreshold: number,
    proposalId: Hex,
    by: SignerRef
  ): Promise<TxRef> {
    const a = this.requireSigner(accountId, by);
    const approved = this.requireApproved(a, proposalId);
    if (approved.payloadHash !== this.commitments.vaultThresholdPayload(vault, newThreshold)) {
      throw new Error('that proposal does not authorise this vault threshold');
    }
    /* Zero would authorise anything: `approvals >= 0` holds before anybody approves. */
    if (!Number.isInteger(newThreshold) || newThreshold < 1) {
      throw new Error('a vault threshold of zero would authorise anything');
    }
    /* The contract also refuses a bar above the seats or past the policy bar; this simulation checks neither. */
    a.vaultThresholds.set(vault, newThreshold);
    a.openProposals.delete(proposalId);
    return this.touch(a);
  }

  async fetch(accountId: string, keyEpoch: number): Promise<LedgerRecord | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    const sealedState = a.sealedStates.get(keyEpoch);
    if (!sealedState) {
      throw new Error(
        `no sealed state for "${accountId}" at key epoch ${keyEpoch}. The account record names ` +
          'a key epoch the state store holds nothing under, so the two disagree about which ' +
          'viewing key is current.'
      );
    }
    return { commitment: this.viewDigest(a), sealedState, updatedAt: a.updatedAt };
  }

  /** Everything an outside observer could see. Used to prove the isolation claim. */
  publicView() {
    return {
      commitments: [...this.accounts.entries()].map(([accountId, a]) => ({
        accountId,
        commitment: this.viewDigest(a),
        updatedAt: a.updatedAt
      })),
      /* No settlements: nothing settles at the account; the threshold and counts shown are public on chain by design. */
      proposals: [...this.accounts.entries()].flatMap(([accountId, a]) =>
        [...a.openProposals.entries()].map(([id, p]) => ({
          accountId,
          id,
          approvalCount: p.approvals.size,
          threshold: a.threshold
        }))
      )
    };
  }

  describe() {
    return 'SimulatedLedger (local, no consensus)';
  }

  /** The change commitment, under the same scheme the client uses. */
  private changeCommitmentOf(a: SimAccount, c: StateChange): Hex {
    return this.commitments.changeCommitment(
      this.commitments.assetKey(c.asset, a.assetBlinding),
      c.amount,
      c.batchDigest,
      c.salt
    );
  }

  /** The contract's `requireApproved`: open and past the threshold, returning what was approved. */
  private requireApproved(a: SimAccount, proposalId: Hex): { payloadHash: Hex; change: Hex } {
    const p = a.openProposals.get(proposalId);
    if (!p) throw new Error('there is no open proposal with that id');
    /*
     * The bar is the account's threshold, never a vault's, as in the contract's `requireApproved`: every caller is governance.
     * Unlike the contract this never re-derives the id with `noVault()` folded in; it compares the payload hash.
     */
    const bar = a.threshold;
    if (p.approvals.size < bar) {
      throw new Error(`not enough approvals yet: ${p.approvals.size} of ${bar}`);
    }
    /* The governance methods compare the payload; the change half has no reader. */
    return { payloadHash: p.payloadHash, change: p.change };
  }

  private requireSigner(accountId: string, by: SignerRef): SimAccount {
    const a = this.accounts.get(accountId);
    if (!a) throw new Error('account is not open on this ledger');
    // The contract proves membership with a Merkle path and never learns which leaf; here it is a set lookup.
    if (!a.signerLeaves.has(by.leaf)) throw new Error('not a signer on this account');
    return a;
  }

  /** The value `fetch` and `publicView` file the account under: one constant, never a commitment the contract holds. */
  private viewDigest(_a: SimAccount): Hex {
    // Through `viewDigestOf`, so what an observer sees has one definition.
    return viewDigestOf([]);
  }

  private touch(a: SimAccount): TxRef {
    const at = new Date().toISOString();
    a.updatedAt = at;
    return this.ref(at);
  }

  private ref(at: string): TxRef {
    return { ref: 'sim:' + toHex(randomBytes(8)), at };
  }
}

/**
 * How the client computes the commitments the contract checks; `core/` cannot import the generated circuits, so it asks a scheme.
 * A leaf or commitment is only checked under the scheme that made it: never add a third definition.
 */
export interface CommitmentScheme {
  /**
   * A signer's public identity from their signing secret, the first argument of `signerLeaf`.
   * Not the ed25519 public key: a seat written from that is a seat no device could prove.
   */
  signerPublicKey(signingSecret: Hex): Hex;
  /** A signer's blinded leaf in the signer tree: a commitment to the public key under the blinding and scope. */
  signerLeaf(signerPublicKey: Hex, blinding: Hex, scope?: Hex): Hex;
  /**
   * The blinded key a change commitment names its asset by.
   * Every signer derives it from the account's blinding, so the id one signer approved is the id the next recomputes.
   */
  assetKey(asset: AssetId, assetBlinding: Hex): Hex;
  /** What a payroll run is before it has an identity; times in seconds, as on `RunProposal`. */
  runPayload(root: Hex, payees: bigint, opensAt: bigint, closesAt: bigint, required?: bigint): Hex;
  /** What the chain calls a proposal: a commitment to its payload and vault under a fresh salt. */
  proposalId(payloadHash: Hex, salt: Hex, vault?: Hex): Hex;
  /** The two reserved sentinels: `noVault` for a proposal that concerns no vault, `allVaults` for a seat on every vault. */
  noVault(): Hex;
  allVaults(): Hex;
  /** The commitment to an approved change. */
  changeCommitment(assetKey: Hex, amount: bigint, batchDigest: Hex, salt: Hex): Hex;
  /**
   * What is being approved in each governance round; the circuits recompute each and refuse a payload made otherwise.
   * Three names differ from the circuits': `signerRemovePayload`, `signerThresholdPayload`, `vaultThresholdPayload`.
   */
  signerInvitePayload(address: Hex, scope: Hex, newThreshold: number): Hex;
  /** A hiding commitment to an invited address's coin public key under `salt`. */
  inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex;
  /** The coin public key a wallet's coin secret key makes. */
  coinPublicKeyOf(coinSecretKey: Hex): Hex;
  signerRemovePayload(removedLeaf: Hex, newThreshold: number): Hex;
  signerThresholdPayload(newThreshold: number): Hex;
  vaultThresholdPayload(vault: Hex, newThreshold: number): Hex;
  describe(): string;
}

export const SimulatedCommitments: CommitmentScheme = {
  /* Deliberately not the contract's derivation, and never to become it: no simulated value may pass for one the chain takes. */
  signerPublicKey(signingSecret) {
    return toHex(hmac(sha256, fromHexKey(signingSecret), utf8('simulated-signer-pk')));
  },

  /* `scope` defaults to `allVaults()`, so a caller with no business choosing one cannot. */
  signerLeaf(signerPublicKey, blinding, scope) {
    /* `this`, not `SimulatedCommitments`, so a scheme that overrides a sentinel is honoured. */
    const sc = scope ?? this.allVaults();
    return toHex(hmac(sha256, fromHexKey(blinding), utf8('signer-leaf:' + signerPublicKey + ':' + sc)));
  },

  /* Domain separated, so neither sentinel can arise by accident. */
  noVault() {
    return toHex(sha256(utf8('midnight-accounts:vault:none')));
  },
  allVaults() {
    return toHex(sha256(utf8('midnight-accounts:scope:all')));
  },
  assetKey(asset, assetBlinding) {
    return toHex(hmac(sha256, fromHexKey(assetBlinding), utf8('asset-key:' + asset)));
  },
  /* Not the contract's derivation; every argument is stringified whole, as a `Number()` would merge two windows into one id. */
  runPayload(root, payees, opensAt, closesAt, required = 0n) {
    return toHex(sha256(utf8(`midnight-accounts:run:${root}:${payees}:${opensAt}:${closesAt}:${required}`)));
  },
  proposalId(payloadHash, salt, vault) {
    const v = vault ?? this.noVault(); // `this`, not the name.
    return toHex(hmac(sha256, fromHexKey(salt), utf8('proposal:' + payloadHash + ':' + v)));
  },
  changeCommitment(assetKey, amount, batchDigest, salt) {
    // `${amount}` on a bigint is its decimal digits, with nothing to round.
    return toHex(hmac(sha256, fromHexKey(salt), utf8(`change:${assetKey}:${amount}:${batchDigest}`)));
  },
  /* The four governance payloads, simulated: deliberately not the contract's, as `one-definition.test.ts` pins. */
  signerInvitePayload(address, scope, newThreshold) {
    return simulatedSignerInvitePayload(address, scope, newThreshold);
  },
  inviteAddressOf(coinPublicKey, salt) {
    return simulatedInviteAddressOf(coinPublicKey, salt);
  },
  coinPublicKeyOf(coinSecretKey) {
    return simulatedCoinPublicKeyOf(coinSecretKey);
  },
  signerRemovePayload(removedLeaf, newThreshold) {
    return simulatedSignerRemovePayload(removedLeaf, newThreshold);
  },
  signerThresholdPayload(newThreshold) {
    return simulatedSignerThresholdPayload(newThreshold);
  },
  vaultThresholdPayload(vault, newThreshold) {
    return simulatedVaultThresholdPayload(vault, newThreshold);
  },
  describe() {
    return 'simulated commitments (HMAC-SHA256, not provable in a circuit)';
  }
};

/** What a paid vault transaction came to: the fee payer's reference and the hash of the transaction as sent. */
export interface VaultTxSent extends TxRef {
  readonly transactionHash: string | null;
}

/** A device's transaction with only the network fee added, ready for whoever submits it, and the hash it will land under. */
export interface FeeAdded {
  readonly tx: Uint8Array;
  readonly transactionHash: string | null;
  /** Tells the fee payer whoever was handed it is done with it, submitted or not; nothing is released. */
  readonly done?: () => Promise<void>;
}

/** How a transaction a device sends for a vault arrives. */
export type VaultTxArrival =
  /** Proven by the device and moving no coins: a vault's deploy, or its handover. */
  | 'proven-moving-nothing'
  /** Proven by the device and finished by the depositor's own wallet: a deposit. */
  | 'finished-by-the-depositor'
  /** Proven by the device, moving only a vault's own coins: a private payment out, bound where it is paid for. */
  | 'proven-moving-the-vaults-own-coins';
