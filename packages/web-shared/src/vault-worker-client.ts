/**
 * The page's side of the vault worker: one request, one answer, matched by id; every ask answers or fails with a reason
 * inside the proof time limit, and a worker that stops is replaced on the next ask.
 */
import type { AddressClaimFor, UnshieldedAddressClaim } from 'midnight-identity/profile/address-claim';

import type { VaultCallOnChain } from '../../../src/midnight/note-index.js';
import type { PrivatePaymentOnTheWire } from '../../../src/midnight/private-payment-wire.js';
import type { BatchHolders } from '../../../src/midnight/record-manifest.js';
import type { SealedCompanyRecord } from '../../../src/midnight/sealed-record-wire.js';
import type { OwnChainCopy } from '../../../src/midnight/sealed-secret-copy.js';
import type { Committee } from '../../../src/midnight/vault-committee.js';
import type { PaymentsFitAnswer } from '../../../src/midnight/vault-notes.js';
import type { AnchorPlacement } from './anchor-call-builder.js';
import type {
  AnchorsOnChain, GovernedCallOrder, HeadStepAsked, OpenedRound, ProposalIdentity, RoundChangeOnTheWire, RoundOnChain, SignerMaterial, SpendingPolicyKeys, VouchedRunOnTheWire,
} from './governed-call-builder.js';
import { PROOF_CEILING_MS } from './proof-ceiling.js';
import { ReadRanOutOfTime, SERVICE_READ_BOUND_MS } from './read-bound.js';
import type { PeriodTotalAskOnTheWire, RunChargeStanding, RunToChargeOnTheWire, RunTreeOnTheWire } from './run-charge-builder.js';
import { type SuperAdminWorker,superAdminWorkerOver } from './super-admin-asks.js';
import { FAILED_BECAUSE, VaultAskFailed, type VaultAskFailure } from './vault-ask-failed.js';
import type { EventOnTheWire, NoteOnTheWire, PaymentConfirmation, TransactionRead } from './vault-builder.js';
import type { StepOnTheWire, VaultRebuildAsked, VaultRebuilt } from './vault-rebuild-wire.js';
import type { RetireAsk } from './vault-retire-built.js';
import type { SecretRunOnTheWire } from './vault-secret-built.js';
import type { StartStandingOnTheWire } from './vault-worker-start.js';

export type * from './vault-worker-wire.js';
import type {
  AccountCallChainOnTheWire, AccountPresenceOnTheWire, CoinOnTheWire, CreatingTransactionAnswer, InvitedSeatOnTheWire, OneOffOnTheWire, OrderOnTheWire, PayoutChainOnTheWire, SeatOpeningsAnswer, SigningKeyOnTheWire,
  SpendingPolicyKeysAsked, SpendingPolicyKeysMade, VaultAnswer, VaultAsk, VaultOnChainOnTheWire, VaultRequest,
} from './vault-worker-wire.js';
export { VaultAskFailed };

/** What the page needs from wherever vault transactions are built. */
export interface VaultBuilderClient {
  /** The proofs the worker is working out now, each with how long it has run, read off the worker's own word. */
  readonly proofsInProgress: () => readonly ProofInProgress[];
  deploy(account: string): Promise<{ vault: string; temporaryKey: SigningKeyOnTheWire; tx: string }>;
  /**
   * The company's account deployed held by the founding signer's committee key, proved, and the keys of this build the
   * second step inserts, each checked against the compiled account's digest, for the founding signer's wallet to check.
   */
  accountDeploy?(input: { foundingLeaf: string; label: string; foundingKey: SigningKeyOnTheWire; clockOffsetMs?: number }): Promise<{
    account: string; tx: string; insert: readonly { circuit: string; key: string }[];
  }>;
  /** The second step of the account's creation, with the founding signer's wallet's signature on it, proved. */
  finishedCreation?(input: { account: string; signature: SigningKeyOnTheWire; clockOffsetMs?: number }): Promise<{ tx: string }>;
  /** A vault deployed held by the company's committee at its threshold from its first transaction, proved. */
  bornHeldVault?(input: { account: string; holders: Committee }): Promise<{ vault: string; tx: string }>;
  /**
   * The vault as its deploy made it, read in the worker at the wallet's indexer: null when born held by `holders`, pinned to
   * `account`, with this build's circuits; else why not. With `again`, read off its state today.
   */
  vaultAsDeployed?(input: { vault: string; account: string; holders: Committee; again?: boolean; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<{ refusal: string | null }>;
  handover(input: { vault: string; counter: bigint; temporaryKey: SigningKeyOnTheWire; to: Committee }): Promise<{ tx: string }>;
  /** `state` and `parameters` are base64 of the vault's state and of the ledger parameters the chain holds now. */
  deposit(input: { vault: string; coin: CoinOnTheWire; state: string; parameters: string }): Promise<{ tx: string }>;
  /**
   * The vault's public deposit of one public token and one amount, built and
   * proved: no coin, no nonce, no note. `amount` is decimal digits.
   */
  publicDeposit?(input: { vault: string; token: string; amount: string; state: string; parameters: string }): Promise<{ tx: string }>;
  commitments(input: { vault: string; coin: CoinOnTheWire }): Promise<{ output: string; held: string }>;
  /** The one coin a journalled step kept, worked out with the vault's own functions under `secret`; null when it kept none. */
  stepKept(input: { vault: string; secret: string; step: StepOnTheWire }): Promise<NoteOnTheWire | null>;
  /**
   * The vault's notes rebuilt from the records handed in, the walk over the company's amounts and the chain's split
   * journal; with `copyFor`, this signer's sealed copy of the vault's secret read off `state`.
   */
  vaultRebuilt?(input: VaultRebuildAsked): Promise<VaultRebuilt>;
  /** The vault as the chain holds it, read in this worker at the wallet's indexer only; with `account`, whether its circuits are this app's. */
  vaultOnChain(input: { vault: string; account?: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<VaultOnChainOnTheWire>;
  /**
   * Every vault named, read as `vaultOnChain` reads one, their states and the account's in one request to the indexer
   * for each 256; each answer in the order asked. An answer that leaves a vault out, or names another, is refused.
   */
  vaultsOnChain(input: { vaults: readonly string[]; account?: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<VaultOnChainOnTheWire[]>;
  /**
   * What a step out of the vault is built on, read in this worker at the wallet's indexer at one block: the vault's state,
   * the commitment tree, the ledger's parameters and `account`'s state; null while that block holds either not yet.
   */
  chainAtOneBlock(input: { vault: string; account: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<PayoutChainOnTheWire | null>;
  /** Every zswap event the chain holds for one transaction, read in this worker at the indexer the wallet names. */
  eventsOf(input: { transactionHash: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<EventOnTheWire[]>;
  /** Which of the vault's own transactions created the output with this commitment, and its events; null while none did. */
  createdBy(input: { vault: string; commitment: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<{ transactionHash: string; events: EventOnTheWire[] } | null>;
  /**
   * Whether one call to `vault` in a transaction this device holds took effect, looked for at the wallet's indexer by the
   * transaction's own identifiers, never by a hash the service gave; refuses bytes it cannot read.
   */
  vaultCallOnChain?(input: {
    vault: string; entryPoints: string[]; transaction: string; indexer: { indexerUri: string; indexerWsUri: string };
  }): Promise<VaultCallOnChain>;
  /** What a transaction (base64, finished or not yet bound) says of itself: its identifiers, its earliest time to live, its calls, the private coins it creates for contracts and the public tokens its calls take in (`readTransaction`). Null for bytes that are no transaction. */
  readTransaction?(input: { transaction: string }): Promise<TransactionRead | null>;
  /**
   * **A CHANGE OF THE SUPER ADMINS' READS AND LEDGER**, each asked of this worker: who holds each contract and which
   * vaults the account lists, at the indexer the wallet names, and an update's bytes and each signature's check.
   */
  readonly superAdmins?: SuperAdminWorker;
  /**
   * The seat this signer's own key material makes on the company's account: the
   * leaf the account holds for them, worked out here and not taken from any record.
   */
  ownSeat(material: SignerMaterial): Promise<string>;
  /** A company's deploy and its signed second step carried again in fresh transactions, as base64. */
  creationAgain?(input: { deploy: string; insert: string; clockOffsetMs?: number }): Promise<{ account: string; deploy: string; insert: string }>;
  /** Whether `secret` is the one the vault's commitment in `state` (base64) names, by the vault's own function. */
  secretIsTheVaults(input: { vault: string; state: string; secret: string }): Promise<boolean>;
  /**
   * This reader's sealed copy of the vault's secret, read off `state` under the commitment `of` names; only the reader's
   * own key opens it, on the page.
   */
  ownChainCopy?(input: { vault: string; state: string; reader: string; of: 'commitment' | 'copies-written' }): Promise<OwnChainCopy>;
  /**
   * The account's removal count before the block that set the vault's secret `commitment`, read in this worker from the
   * histories of the vault and `account` at the wallet's indexer, and from nowhere else.
   */
  secretSetAt?(input: { vault: string; account: string; commitment: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<number>;
  /** The notes a payment spends, in place order, by the one choice every payment makes; refuses with what the pool holds. */
  notesForPayment(input: { notes: readonly NoteOnTheWire[]; token: string; amount: string }): Promise<NoteOnTheWire[]>;
  /**
   * Whether the notes can make every payment in turn: `fits`, or `does-not-fit`
   * naming the first they cannot. Refuses only when it could not ask.
   */
  paymentsFit(input: { notes: readonly NoteOnTheWire[]; payments: readonly { token: string; amount: string }[] }): Promise<PaymentsFitAnswer>;
  /** The pool after a payment landed: `spent` and every `further` note gone, the change added. */
  afterPayment(input: {
    notes: readonly NoteOnTheWire[]; spent: string; further?: readonly string[]; amount: string;
    change: NoteOnTheWire | null; createdIn: string | null;
  }): Promise<NoteOnTheWire[]>;
  /** What this payment's own events say about it; with `merge`, what a merge's own events say about it. */
  confirmPayment(input: {
    vault: string; transactionHash: string; change: NoteOnTheWire | null; events: readonly EventOnTheWire[]; merge?: true;
  }): Promise<PaymentConfirmation>;
  /** Which transaction created the note with this commitment, as these events of the named transaction say. */
  creatingTransaction(input: {
    vault: string; commitment: string; transactionHash: string; events: readonly EventOnTheWire[];
  }): Promise<CreatingTransactionAnswer>;
  payout(input: {
    vault: string; account: string; order: OrderOnTheWire; payment: PrivatePaymentOnTheWire;
    note: NoteOnTheWire; events: readonly EventOnTheWire[];
    /** The further notes the payment draws on, in place order, each with the events of the transaction that created it. */
    further?: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
    chain: PayoutChainOnTheWire;
    /** The vault's current nonce secret, opened on this device. */
    secret: string;
  }): Promise<{ tx: string; spent: string; change: NoteOnTheWire | null }>;
  /** A merge of two to four of the vault's notes into one, built and proved; answers the notes spent and the coin kept. */
  mergeNotes(input: {
    vault: string; notes: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
    chain: PayoutChainOnTheWire;
    /** The vault's current nonce secret, opened on this device. */
    secret: string;
  }): Promise<{ tx: string; spent: string[]; kept: NoteOnTheWire }>;
  /** A public payment out of the vault, built and proved: no note, no change. */
  payoutPublicly(input: {
    vault: string; account: string; order: OrderOnTheWire; payment: PrivatePaymentOnTheWire; chain: PayoutChainOnTheWire;
  }): Promise<{ tx: string }>;
  /** A governance proposal's payload and its identity on chain under the salt given and no vault, by the contract's own functions. */
  proposalIdentity(change: RoundChangeOnTheWire, salt: string): Promise<ProposalIdentity>;
  /** The identity on chain a leg's run would have, raised over the head it seals; null for a run of no vault. */
  vouchedRunIdentity(run: VouchedRunOnTheWire): Promise<string | null>;
  /** The value a company-wide run names in place of a vault, made with the account's own function. */
  companyWide(): Promise<string>;
  /**
   * Where the chain keeps a vault's spending policy for a currency, its marker and the approvals a change needs; with
   * `policy` its commitment, and with a run's `total` the approvals its band needs.
   */
  spendingPolicyKeys(input: SpendingPolicyKeysAsked): Promise<SpendingPolicyKeys>;
  /**
   * The keys of every vault and currency asked, as `spendingPolicyKeys` makes each, in one ask of the worker: each pair
   * answered on its own, in the order asked, a pair whose keys could not be made refused with why.
   */
  spendingPolicyKeysOfEach(pairs: readonly SpendingPolicyKeysAsked[]): Promise<readonly PromiseSettledResult<SpendingPolicyKeys>[]>;
  /** The key the account keeps the approvals any change to a spending policy needs under, made with the account's own function. */
  policyBarKey(): Promise<string>;
  /**
   * Why a wallet's claim of an unshielded address does not prove it for this company, record and key, or null; absent from a
   * builder that cannot check one, and a read that needs it then fails rather than skip the check.
   */
  addressClaimRefusal?(claim: UnshieldedAddressClaim, f: AddressClaimFor): Promise<string | null>;
  /**
   * A one-off payment's record opened in the worker with the company's key at its epoch (`openOneOff`), refused as the
   * opening refuses it. Absent from a builder that cannot open one, and a read that needs it then reads none.
   */
  openOneOff?(rec: SealedCompanyRecord, key: string): Promise<OneOffOnTheWire>;
  /** A raise or an approval on the company account, built and proved with this signer's own material. */
  governedCall(input: {
    account: string; order: GovernedCallOrder; material: SignerMaterial; chain: AccountCallChainOnTheWire;
    /** What this device opened from the company's sealed records, which the call is checked against and proved with. */
    opened: OpenedRound;
  }): Promise<{ tx: string }>;
  /**
   * An approved run charged to its vault's period, built and proved against the account's state at one block; `tx` is null
   * when the chain already holds it as charged, `spent` the period's total before this charge.
   */
  clearRun(input: {
    account: string; run: RunToChargeOnTheWire; runs: readonly RunTreeOnTheWire[]; chain: { accountState: string; parameters: string };
  }): Promise<{ tx: string | null; spent: string | null }>;
  /** What a vault has been charged in one period, worked out again and taken only when it opens the chain's commitment. */
  periodTotal(input: { accountState: string; total: PeriodTotalAskOnTheWire }): Promise<string>;
  /** Whether the chain holds a run as charged, read off the account's state at one block. */
  runCharged(input: { accountState: string; proposal: string }): Promise<RunChargeStanding>;
  /** The head the latest recovery carried out wrote (hex; zero bytes before any), read off the account's state. Reads no chain. */
  lastRecovery(input: { accountState: string }): Promise<string>;
  /**
   * The head after each batch asked about, by the account's own functions, and the seats its holders' leaves name where
   * they make the root named (null where not); the same seats for each of `holders`. Reads no chain.
   */
  anchorHeads(input: {
    after: readonly HeadStepAsked[]; holders?: readonly BatchHolders[];
  }): Promise<{ after: string[]; seats: (string[] | null)[]; holderSeats: (string[] | null)[] }>;
  /**
   * The tag this signer's seat anchors under in `account` (hex), made with the account's own `anchorTagOf` over the
   * seat's public key and blinding, as the account's call works it out: what this device's headers name. Reads no chain.
   */
  anchorTag(input: { account: string; material: SignerMaterial }): Promise<string>;
  /**
   * What each seat's opening opens - the leaf its public key, blinding and scope make, null for one that is not one - and
   * the tag that seat anchors under in `account`; with `own`, this signer's own opening, leaf and tag. Hex. Reads no chain.
   */
  seatOpenings(input: {
    account: string; openings: readonly { publicKey: string; scope: string; blinding: string }[]; own?: SignerMaterial;
  }): Promise<SeatOpeningsAnswer>;
  /**
   * Every head the account's history shows, oldest first, and who holds the account in its latest state, read in this
   * worker at the wallet's indexer and from nowhere else.
   */
  anchorsOnChain(input: { account: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<AnchorsOnChain>;
  /**
   * Where each proposal asked about stands on the chain, read in this worker at the wallet's indexer; with `seat`, also
   * whether that seat approved it and, while held, raised it.
   */
  roundsOnChain(input: {
    account: string; indexer: { indexerUri: string; indexerWsUri: string }; chainIds: readonly string[]; seat?: string;
  }): Promise<Record<string, RoundOnChain>>;
  /**
   * Which leaves the account records paid, read at the wallet's indexer from the newest state; `false` means only not yet
   * seen there, never owed, and a state that cannot be read is refused.
   */
  paidLeaves(input: { account: string; indexer: { indexerUri: string; indexerWsUri: string }; leaves: readonly string[] }): Promise<Record<string, boolean>>;
  /**
   * **EVERY RUN OPEN NOW**, by its identity on chain, with the signers removed since it was raised, 0 included
   * (`runsOutrunIn`), read in this worker from the history at the indexer the person's own wallet names.
   */
  runsOutrun(input: { account: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<Record<string, number>>;
  /**
   * The seat each invitation's proposal took, from the `seatInvited` call that closed it, or null where none did; read at
   * the wallet's indexer, and a seating it cannot read is refused, never answered as none.
   */
  invitedSeats(input: {
    account: string; indexer: { indexerUri: string; indexerWsUri: string }; proposals: readonly string[];
  }): Promise<Record<string, string | null>>;
  /**
   * The invitee's own call taking the seat an invitation by address offered (`buildSeatInvitedCall`), built and proved
   * in this worker. Asked only by the invitee's wallet: the address's coin key it carries never comes from a page.
   */
  seatInvited(input: InvitedSeatOnTheWire): Promise<string>;
  /**
   * One batch folded into the head this device read, built and proved with this signer's own material, naming who held
   * the account as the batch was judged; the account refuses it unless they still do.
   */
  anchor(input: {
    account: string; material: SignerMaterial; chain: AccountCallChainOnTheWire; previous: string; batch: string;
    held: Pick<BatchHolders, 'approvals' | 'signerRoot'>;
  }): Promise<{ tx: string }>;
  /**
   * A recovery of the record anchor built and proved here, resuming from the head its quorum approved; refused unless that
   * proposal is approved and the holders named still hold the account. `placement` is where the call lands.
   */
  recoverAnchor(input: {
    account: string; material: SignerMaterial; chain: AccountCallChainOnTheWire; previous: string; batch: string;
    held: Pick<BatchHolders, 'approvals' | 'signerRoot'>; resumesFrom: string; latest: string; lastRecovery: string;
    proposal: string; proposalSalt: string;
  }): Promise<{ tx: string; placement: AnchorPlacement }>;
  /** What a call to the account alone is built on, read at one block at the wallet's indexer; null while it holds none. */
  accountCallChain(input: { account: string; indexer: { indexerUri: string; indexerWsUri: string } }): Promise<AccountCallChainOnTheWire | null>;
  /**
   * Whether the company's account is on the chain by the chain's own time, read at the wallet's indexer: whether it is held,
   * the newest block's time, and the newest time to live of `transactions`; throws when the indexer cannot say.
   */
  accountPresence?(input: { account: string; indexer: { indexerUri: string; indexerWsUri: string }; transactions: string[] }): Promise<AccountPresenceOnTheWire>;
  /**
   * Where a vault's start stands, read off both contracts' states at one block, and with `secret` the secret run made over
   * `previous`, finding among `earlier` the one a replacement carries. `now` is this device's clock in seconds.
   */
  startStanding(input: {
    vault: string; account: string; accountState: string; vaultState: string;
    secret?: string; readers?: readonly string[]; now: string; previous?: string; earlier?: readonly string[];
    /** A window to make the secret run's identity with, for a raise about to be built. */
    window?: { opensAt: string; closesAt: string };
    /** This device's signing secret: each round then says whether this seat's approval is already counted (`approvedHere`). */
    seat?: string;
    /** For a vault the company retired and adopts again, the proposal that retired it, which its adoption is made from. */
    again?: string;
  }): Promise<{ standing: StartStandingOnTheWire; run?: SecretRunOnTheWire }>;
  /** The vault's secret set under its approved run, carrying `earlier` when it replaces one, built against one block's view of both contracts. */
  setNonceSecret(input: {
    vault: string; account: string; run: SecretRunOnTheWire; secret: string; earlier?: string; proposal: string; opensAt: string; closesAt: string;
    chain: PayoutChainOnTheWire;
  }): Promise<{ tx: string }>;
  /** One sealed copy of the run's secret written into the vault, by its place in the approved tree. */
  writeSecretCopy(input: { vault: string; run: SecretRunOnTheWire; place: number; state: string; parameters: string }): Promise<{ tx: string }>;
  /** The vault retired under the proposal its signers approved and that proposal's salt, built against one block's view of both contracts. */
  retire?(input: Omit<RetireAsk, 'id' | 'network' | 'ask'>): Promise<{ tx: string }>;
  /** Fetches and checks the public parameters every circuit this app proves needs, ahead of any proof. */
  provingWarmed?(): Promise<void>;
}

interface WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

/** A worker the page started itself, which it can hear stop and can stop. */
interface VaultWorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error' | 'messageerror', listener: (event: { message?: string }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  terminate(): void;
}

/** One proof the worker is working out now: the ask it belongs to, its circuit when it names one, and how long it has run. */
export interface ProofInProgress {
  readonly ask: string;
  readonly circuit: string | null;
  readonly startedAt: number;
  readonly elapsedMs: number;
}

const START_MS = 30_000;

/**
 * The asks that only read the network and send nothing: each is held to SERVICE_READ_BOUND_MS from when the worker
 * says it has started it, its code loaded. Every other ask may be a send or a proof and is never cut short.
 */
export const CHAIN_READS: ReadonlySet<string> = new Set([
  'vault-as-deployed', 'vault-on-chain', 'vaults-on-chain', 'chain-at-one-block', 'events-of', 'created-by', 'vault-call-on-chain', 'anchors-on-chain', 'rounds-on-chain',
  'paid-leaves', 'runs-outrun', 'invited-seats', 'account-call-chain', 'account-presence', 'secret-set-at', 'account-committee', 'contract-authority',
]);

/** The answers for `asked`, in its order, or a refusal when the worker left a vault out or answered for another. */
export const everyVaultAnswered = (
  asked: readonly string[], reads: readonly { readonly vault: string; readonly read: VaultOnChainOnTheWire }[],
): VaultOnChainOnTheWire[] => {
  if (!Array.isArray(reads) || reads.length !== asked.length || reads.some((r, i) => r?.vault !== asked[i])) {
    throw new Error('the read of the vaults on the chain did not answer for every vault asked, so none of it is used.');
  }
  return reads.map((r) => r.read);
};

/** Whether a message from the worker is an answer: it carries the ask's number and whether it was answered. */
const isAnswer = (data: object): data is VaultAnswer => 'id' in data && typeof data.id === 'number' && 'ok' in data && typeof data.ok === 'boolean';

/** Whether an answer answers the ask `ask`: answered, and for that ask. */
export const answers = <A extends VaultAsk['ask']>(a: VaultAnswer, ask: A): a is Extract<VaultAnswer, { ask: A }> => a.ok && a.ask === ask;

/** What the worker says when its code is loaded and it starts on an ask: a read's time limit starts here. */
export const ASK_STARTED = 'vault-ask-started';

/** What `askOver` is handed to reach a worker: one that is ready, posting what it is given and stopped on a failure. */
interface Reached {
  post(message: unknown): void;
  stop(): void;
}
type Reach = (hear: (data: unknown) => void, stopped: (reason: 'stopped' | 'unreadable-answer') => void) => Promise<Reached>;

/**
 * Every ask answers or fails with a reason inside the time limit, counted from the later of its posting and the worker's
 * last word about work in progress; a failure stops the worker and fails every ask waiting, and a read is bounded too.
 */
function askOver(reach: Reach, network: string, now: () => number) {
  let next = 1;
  let generation = 0;
  let current: { readonly at: number; readonly reached: Reached } | null = null;
  let reaching: Promise<{ readonly at: number; readonly reached: Reached }> | null = null;
  let lastWord = now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const waiting = new Map<number, { ask: string; postedAt: number; resolve: (a: VaultAnswer) => void; reject: (e: Error) => void }>();
  const proofs = new Map<number, { ask: string; circuit: string | null; startedAt: number }>();
  const readStarts = new Map<number, () => void>();

  const failAll = (at: number, reason: Exclude<VaultAskFailure, 'answered'>): void => {
    if (at !== generation) return;
    generation += 1;
    const was = current;
    current = null;
    if (timer !== null) { clearTimeout(timer); timer = null; }
    const failed = [...waiting.values()];
    waiting.clear();
    readStarts.clear();
    proofs.clear();
    try { was?.reached.stop(); } catch { /* a worker that cannot be stopped is not heard again either way */ }
    for (const w of failed) w.reject(new VaultAskFailed(w.ask, reason, FAILED_BECAUSE[reason]));
  };
  const arm = (): void => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (waiting.size === 0) return;
    let earliest = Infinity;
    for (const w of waiting.values()) earliest = Math.min(earliest, Math.max(w.postedAt, lastWord));
    const at = generation;
    timer = setTimeout(() => {
      timer = null;
      const t = now();
      const late = [...waiting.values()].some((w) => t - Math.max(w.postedAt, lastWord) >= PROOF_CEILING_MS);
      if (late) failAll(at, 'took-too-long'); else arm();
    }, Math.max(0, earliest + PROOF_CEILING_MS - now()));
  };
  const hearFor = (at: number) => (data: unknown): void => {
    if (at !== generation || typeof data !== 'object' || data === null) return;
    const m = data as { kind?: unknown; id?: unknown; ok?: unknown; ask?: unknown; circuit?: unknown; state?: unknown; started?: unknown };
    if (m.ok === undefined && m.kind === ASK_STARTED) {
      if (typeof m.started === 'number') { readStarts.get(m.started)?.(); readStarts.delete(m.started); }
      return;
    }
    if (m.ok === undefined) {
      lastWord = now();
      if (m.kind === 'vault-proof' && typeof m.id === 'number') {
        if (m.state === 'started') {
          proofs.set(m.id, { ask: String(m.ask), circuit: typeof m.circuit === 'string' ? m.circuit : null, startedAt: lastWord });
        } else proofs.delete(m.id);
      }
      arm();
      return;
    }
    if (!isAnswer(data)) return;
    const w = waiting.get(data.id);
    if (w === undefined) return;
    waiting.delete(data.id);
    proofs.delete(data.id);
    w.resolve(data);
    arm();
  };
  const reached = (): Promise<{ readonly at: number; readonly reached: Reached }> => {
    if (current !== null) return Promise.resolve(current);
    if (reaching !== null) return reaching;
    const at = generation;
    reaching = reach(hearFor(at), (reason) => failAll(at, reason)).then(
      (r) => {
        reaching = null;
        if (at !== generation) { r.stop(); throw new Error('the worker stopped while it started.'); }
        lastWord = now();
        current = { at, reached: r };
        return current;
      },
      (e: unknown) => { reaching = null; throw e; },
    );
    return reaching;
  };
  const ask = async <A extends VaultAsk['ask']>(request: VaultRequest & { ask: A }) => {
    let live: { readonly at: number; readonly reached: Reached };
    try {
      live = await reached();
    } catch (e) {
      const why = typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' ? e.message : undefined;
      throw new VaultAskFailed(request.ask, 'did-not-start', why ?? FAILED_BECAUSE['did-not-start']);
    }
    const id = next;
    next += 1;
    const answered = new Promise<VaultAnswer>((resolve, reject) => {
      waiting.set(id, { ask: request.ask, postedAt: now(), resolve, reject });
    });
    const read = CHAIN_READS.has(request.ask);
    let readTimer: ReturnType<typeof setTimeout> | undefined;
    const outOfTime = new Promise<never>((_, refuse) => {
      if (!read) return;
      readStarts.set(id, () => {
        readTimer = setTimeout(() => {
          waiting.delete(id);
          proofs.delete(id);
          arm();
          refuse(new ReadRanOutOfTime(`The network (${request.ask})`));
        }, SERVICE_READ_BOUND_MS);
      });
    });
    try {
      live.reached.post({ ...request, id, network });
    } catch (e) {
      waiting.delete(id);
      readStarts.delete(id);
      throw e;
    }
    arm();
    let a: VaultAnswer;
    if (read) {
      try { a = await Promise.race([answered, outOfTime]); } finally { clearTimeout(readTimer); readStarts.delete(id); }
    } else {
      a = await answered;
    }
    if (a.ok !== true) {
      const refused = a;
      throw new VaultAskFailed(request.ask, 'answered', refused.error, {
        ...(typeof refused.name === 'string' ? { name: refused.name } : {}),
        ...(typeof refused.kind === 'string' ? { kind: refused.kind } : {}),
      });
    }
    if (!answers(a, request.ask)) throw new Error('the vault worker answered a different question.');
    return a;
  };
  const proofsInProgress = (): readonly ProofInProgress[] => {
    const t = now();
    return [...proofs.values()].map((p) => ({ ...p, elapsedMs: t - p.startedAt }));
  };
  return { ask, proofsInProgress, opened: () => reached().then(() => undefined) };
}

/** A client over a worker already running and listened to; a failure cannot stop this worker, so the next ask goes to it. */
export function vaultBuilderOver(worker: WorkerLike, network: string, now: () => number = Date.now): VaultBuilderClient {
  let hearNow: (data: unknown) => void = () => { /* nothing is heard before the client is first asked */ };
  worker.addEventListener('message', (event) => hearNow(event.data));
  const reached: Reached = { post: (m) => worker.postMessage(m), stop: () => { /* a worker this client did not start is not its to stop */ } };
  const { ask, proofsInProgress } = askOver(async (hear) => { hearNow = hear; return reached; }, network, now);
  return clientFrom(ask, proofsInProgress);
}

/** Starts a worker only when an ask needs one, waiting thirty seconds for it to say it is ready. */
const reachOver = (start: () => VaultWorkerLike): Reach => (hear, stopped) => new Promise<Reached>((resolve, reject) => {
  const worker = start();
  let ready = false;
  const timer = setTimeout(() => {
    try { worker.terminate(); } catch { /* it is not heard again either way */ }
    reject(new Error(FAILED_BECAUSE['did-not-start']));
  }, START_MS);
  worker.addEventListener('message', (event) => {
    if (!ready) {
      const said: unknown = event.data;
      if (typeof said !== 'object' || said === null || !('kind' in said) || said.kind !== 'vault-worker-ready') return;
      ready = true;
      clearTimeout(timer);
      resolve({ post: (m) => worker.postMessage(m), stop: () => worker.terminate() });
      return;
    }
    hear(event.data);
  });
  const ended = (reason: 'stopped' | 'unreadable-answer') => () => {
    if (ready) { stopped(reason); return; }
    clearTimeout(timer);
    try { worker.terminate(); } catch { /* it is not heard again either way */ }
    reject(new Error('the part of this page that builds vault transactions stopped before it started.'));
  };
  worker.addEventListener('error', ended('stopped'));
  worker.addEventListener('messageerror', ended('unreadable-answer'));
});

/** A client that starts its own workers with `start`, and starts a new one after a worker fails. */
export function vaultBuilderOnWorkers(start: () => VaultWorkerLike, network: string, now: () => number = Date.now): VaultBuilderClient {
  const { ask, proofsInProgress } = askOver(reachOver(start), network, now);
  return clientFrom(ask, proofsInProgress);
}

/** The name the wallet gives its own vault builder's worker, in which the page's builder does not start itself. */
export const WALLET_VAULT_BUILDER = 'wallet-vault-builder';

/** The page's client, once its first worker has said it is ready; a later worker is started when an ask needs one. */
export function startVaultBuilder(network: string): Promise<VaultBuilderClient> {
  const start = () => new Worker(new URL('./vault-worker-entry.js', import.meta.url), { type: 'module', name: 'vault-builder' });
  const { ask, proofsInProgress, opened } = askOver(reachOver(start), network, Date.now);
  return opened().then(() => clientFrom(ask, proofsInProgress));
}

type Ask = ReturnType<typeof askOver>['ask'];

/** Every ask of the client, each through the one `ask`. */
/** Each pair's keys as the worker answered them, in the order asked; an answer that does not give one for every pair is refused whole. */
const keysEachOf = (pairs: readonly SpendingPolicyKeysAsked[], made: readonly SpendingPolicyKeysMade[]): PromiseSettledResult<SpendingPolicyKeys>[] => {
  if (made.length !== pairs.length) throw new Error('the worker did not answer the keys of every vault and currency asked.');
  return made.map((m): PromiseSettledResult<SpendingPolicyKeys> => ('keys' in m ? { status: 'fulfilled', value: m.keys } : { status: 'rejected', reason: new Error(m.refused) }));
};

function clientFrom(ask: Ask, proofsInProgress: () => readonly ProofInProgress[]): VaultBuilderClient {
  return {
    proofsInProgress,
    deploy: async (account) => {
      const a = await ask({ ask: 'deploy', account });
      return { vault: a.vault, temporaryKey: a.temporaryKey, tx: a.tx };
    },
    accountDeploy: async (input) => {
      const a = await ask({ ask: 'account-deploy', ...input });
      return { account: a.account, tx: a.tx, insert: a.insert };
    },
    finishedCreation: async (input) => ({ tx: (await ask({ ask: 'finished-creation', ...input })).tx }),
    bornHeldVault: async (input) => {
      const a = await ask({ ask: 'born-held-vault', ...input });
      return { vault: a.vault, tx: a.tx };
    },
    vaultAsDeployed: async (input) => ({ refusal: (await ask({ ask: 'vault-as-deployed', ...input })).refusal }),
    handover: async (input) => ({ tx: (await ask({
      ask: 'handover', vault: input.vault, counter: input.counter.toString(), temporaryKey: input.temporaryKey, to: input.to,
    })).tx }),
    deposit: async (input) => ({ tx: (await ask({ ask: 'deposit', ...input })).tx }),
    publicDeposit: async (input) => ({ tx: (await ask({ ask: 'public-deposit', ...input })).tx }),
    commitments: async (input) => {
      const a = await ask({ ask: 'commitments', ...input });
      return { output: a.output, held: a.held };
    },
    stepKept: async (input) => (await ask({ ask: 'step-kept', ...input })).kept,
    vaultRebuilt: async (input) => {
      const { id: _id, ok: _ok, ask: _ask, ...answer } = await ask({ ask: 'vault-rebuilt', ...input });
      return answer;
    },
    vaultOnChain: async (input) => (await ask({ ask: 'vault-on-chain', ...input })).read,
    vaultsOnChain: async (input) => everyVaultAnswered(input.vaults, (await ask({ ask: 'vaults-on-chain', ...input, vaults: [...input.vaults] })).reads),
    chainAtOneBlock: async (input) => (await ask({ ask: 'chain-at-one-block', ...input })).chain,
    eventsOf: async (input) => (await ask({ ask: 'events-of', ...input })).events,
    createdBy: async (input) => (await ask({ ask: 'created-by', ...input })).found,
    vaultCallOnChain: async (input) => (await ask({ ask: 'vault-call-on-chain', ...input })).seen,
    superAdmins: superAdminWorkerOver((request) => ask(request)),
    readTransaction: async (input) => (await ask({ ask: 'transaction-read', ...input })).read,
    ownSeat: async (material) => (await ask({ ask: 'own-seat', material })).seat,
    creationAgain: async (input) => {
      const a = await ask({ ask: 'creation-again', ...input });
      return { account: a.account, deploy: a.deploy, insert: a.insert };
    },
    secretIsTheVaults: async (input) => (await ask({ ask: 'secret-is-the-vaults', ...input })).matches,
    ownChainCopy: async (input) => (await ask({ ask: 'own-chain-copy', ...input })).copy,
    secretSetAt: async (input) => (await ask({ ask: 'secret-set-at', ...input })).removals,
    notesForPayment: async (input) => (await ask({ ask: 'notes-for-payment', ...input })).notes,
    paymentsFit: async (input) => (await ask({ ask: 'payments-fit', ...input })).answer,
    afterPayment: async (input) => (await ask({ ask: 'after-payment', ...input })).notes,
    confirmPayment: async (input) => (await ask({ ask: 'confirm-payment', ...input })).confirmation,
    creatingTransaction: async (input) => (await ask({ ask: 'creating-transaction', ...input })).answer,
    payout: async (input) => {
      const a = await ask({ ask: 'payout', ...input });
      return { tx: a.tx, spent: a.spent, change: a.change };
    },
    mergeNotes: async (input) => {
      const a = await ask({ ask: 'merge', ...input });
      return { tx: a.tx, spent: a.spent, kept: a.kept };
    },
    payoutPublicly: async (input) => ({ tx: (await ask({ ask: 'payout-publicly', ...input })).tx }),
    governedCall: async (input) => ({ tx: (await ask({ ask: 'governed-call', ...input })).tx }),
    clearRun: async (input) => {
      const a = await ask({ ask: 'clear-run', ...input });
      return { tx: a.tx, spent: a.spent };
    },
    periodTotal: async (input) => (await ask({ ask: 'period-total', ...input })).spent,
    runCharged: async (input) => (await ask({ ask: 'run-charged', ...input })).standing,
    lastRecovery: async (input) => (await ask({ ask: 'last-recovery', ...input })).head,
    anchorHeads: async (input) => {
      const a = await ask({ ask: 'anchor-heads', ...input });
      return { after: a.after, seats: a.seats, holderSeats: a.holderSeats };
    },
    anchorsOnChain: async (input) => {
      const a = await ask({ ask: 'anchors-on-chain', ...input });
      return { landed: a.landed, now: a.now, seatsNow: a.seatsNow, deployed: a.deployed, vouching: a.vouching };
    },
    roundsOnChain: async (input) => (await ask({ ask: 'rounds-on-chain', ...input })).rounds,
    paidLeaves: async (input) => (await ask({ ask: 'paid-leaves', ...input })).paid,
    runsOutrun: async (input) => (await ask({ ask: 'runs-outrun', ...input })).runs,
    invitedSeats: async (input) => (await ask({ ask: 'invited-seats', ...input })).seats,
    seatInvited: async (input) => (await ask({ ask: 'seat-invited', ...input })).tx,
    anchor: async (input) => ({ tx: (await ask({ ask: 'anchor', ...input })).tx }),
    recoverAnchor: async (input) => {
      const a = await ask({ ask: 'recover-anchor', ...input });
      return { tx: a.tx, placement: a.placement };
    },
    accountCallChain: async (input) => (await ask({ ask: 'account-call-chain', ...input })).chain,
    accountPresence: async (input) => (await ask({ ask: 'account-presence', ...input })).presence,
    anchorTag: async (input) => (await ask({ ask: 'anchor-tag', ...input })).tag,
    seatOpenings: async (input) => {
      const a = await ask({ ask: 'seat-openings', ...input });
      return a.own === undefined ? { openings: a.openings } : { openings: a.openings, own: a.own };
    },
    proposalIdentity: async (change, salt) => (await ask({ ask: 'proposal-identity', change, salt })).identity,
    vouchedRunIdentity: async (run) => (await ask({ ask: 'vouched-run-identity', run })).chainId,
    companyWide: async () => (await ask({ ask: 'company-wide' })).value,
    spendingPolicyKeys: async (input) => {
      const [made] = keysEachOf([input], (await ask({ ask: 'spending-policy-keys', pairs: [input] })).keys);
      if (made!.status === 'rejected') throw made!.reason;
      return made!.value;
    },
    spendingPolicyKeysOfEach: async (pairs) => keysEachOf(pairs, (await ask({ ask: 'spending-policy-keys', pairs })).keys),
    policyBarKey: async () => (await ask({ ask: 'policy-bar-key' })).value,
    addressClaimRefusal: async (claim, f) => (await ask({ ask: 'address-claim-refusal', claim, for: f })).refusal,
    openOneOff: async (rec, key) => (await ask({ ask: 'one-off-opened', rec, key })).oneOff,
    startStanding: async (input) => {
      const a = await ask({ ask: 'start-standing', ...input });
      return { standing: a.standing, ...(a.run === undefined ? {} : { run: a.run }) };
    },
    setNonceSecret: async (input) => ({ tx: (await ask({ ask: 'set-nonce-secret', ...input })).tx }),
    writeSecretCopy: async (input) => ({ tx: (await ask({ ask: 'write-secret-copy', ...input })).tx }),
    retire: async (input) => ({ tx: (await ask({ ask: 'retire', ...input })).tx }),
    provingWarmed: async () => { await ask({ ask: 'warm-proving' }); },
  };
}
