/** What the product asks of a ledger: the account's records and status, and the writes it sends and watches. */

import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import type { SubmittedTransaction } from '../midnight/account-deploy.js';
import type { Vouched } from '../midnight/record-tree.js';
import type { AssetId } from './assets.js';
import type { Hex, Sealed } from './crypto.js';
import type { WiringName } from './provenance.js';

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
   * How many marks the contract's `movements` set holds: two for each place paid, so not a count of payments.
   * The simulated ledger never writes it and answers 0.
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

/** What a send hands the fee payer's lane: `started` is awaited as its write leaves the queue, before anything is sent. */
export interface WriteStart {
  readonly started?: () => Promise<void>;
}

/** An account on a ledger: its opening, its reads, and sending what its signers' devices built, on simulation and chain. */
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
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
    read: (bytes: Uint8Array) => Promise<SubmittedTransaction>,
    sending?: WriteStart
  ): Promise<VaultTxSent>;

  /** Adds only the network fee to a transaction a signer's device proved and hands it back, for its own sender to submit. */
  feeAddedTo?(
    accountId: string,
    what: string,
    arrival: VaultTxArrival,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
    read: (bytes: Uint8Array) => Promise<SubmittedTransaction>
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
