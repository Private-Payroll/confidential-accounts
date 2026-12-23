/**
 * What crosses between the page and the vault worker: every ask, every answer and the shapes they carry, each state and
 * key as base64 of its bytes. Types only.
 */
import type { VaultCallOnChain } from 'vaults-core/midnight/note-index.js';
import type { PayKeyWrapsRead } from 'vaults-core/midnight/pay-key-wraps.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { OwnChainCopy } from 'vaults-core/midnight/secret-copies-on-the-chain.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import type { PaymentsFitAnswer } from 'vaults-core/midnight/vault-notes.js';

import type { SuperAdminAnswer, SuperAdminAsk } from './super-admin-asks.js';
import type { EventOnTheWire, NoteOnTheWire, PaymentConfirmation, TransactionRead } from './vault-builder.js';
import type { StepOnTheWire, VaultRebuildAsked, VaultRebuilt } from './vault-rebuild-wire.js';
import type { RetireAsk } from './vault-retire-built.js';
import type { SecretRunOnTheWire } from './vault-secret-built.js';
import type { StartStandingOnTheWire } from './vault-worker-start.js';

export type { SecretRunOnTheWire } from './vault-secret-built.js';
export type { StartStandingOnTheWire };
export type { VaultRebuildAsked, VaultRebuilt } from './vault-rebuild-wire.js';

import type { AddressClaimFor, UnshieldedAddressClaim } from 'midnight-identity/profile/address-claim';
import type { BatchHolders } from 'vaults-core/midnight/record-manifest.js';
import type { PolicyOpeningOnTheWire } from 'vaults-core/midnight/spending-policy-record.js';

import type { AnchorPlacement } from './anchor-call-builder.js';
import type {
  AnchorsOnChain,
  GovernedCallOrder,
  HeadStepAsked,
  OpenedRound,
  ProposalIdentity,
  RoundChangeOnTheWire,
  RoundOnChain,
  SealToSeatInput,
  SignerMaterial,
  SpendingPolicyKeys,
  VouchedRunOnTheWire
} from './governed-call-builder.js';
import type { RunChargeStanding, RunToChargeOnTheWire, RunTreeOnTheWire } from './run-charge-builder.js';

/** An invitee's call taking an invited seat, as a wallet asks its worker for it: the chain's state as base64. */
/** One vault and currency whose spending policy keys are asked, and with `policy` (and a run's `total`) what it commits to and needs. */
export interface SpendingPolicyKeysAsked {
  readonly vault: string;
  readonly asset: string;
  readonly assetBlinding: string;
  readonly policy?: PolicyOpeningOnTheWire;
  readonly total?: string;
}

/** One pair's keys as the worker made them, or why they could not be made: one pair's refusal is never another's. */
export type SpendingPolicyKeysMade = { readonly keys: SpendingPolicyKeys } | { readonly refused: string };

export interface InvitedSeatOnTheWire {
  readonly account: string;
  readonly proposal: string;
  readonly material: { readonly signingSecret: string; readonly blinding: string; readonly scope: string };
  readonly invite: { readonly coinSecretKey: string; readonly addressSalt: string };
  readonly proposalSalt: string;
  readonly intoVacatedSlot: boolean;
  /** The threshold the invitation sets once the seat is taken, as digits; "0" keeps the one in force. */
  readonly newThreshold: string;
  /** The new seat's sealing key, as hex: published by the call that seats it. */
  readonly sealingKey: string;
  readonly chain: { readonly accountState: string; readonly parameters: string };
}

/** One `sealToSeat` call's wrap to a seat, built and proved with the writing seat's own material. */
export type SealToSeatOnTheWire = Omit<SealToSeatInput, 'chain' | 'sealingKey'> & {
  readonly wrap: NonNullable<SealToSeatInput['wrap']>;
  readonly chain: AccountCallChainOnTheWire;
};

export type { AccountCallChainOnTheWire, PayoutChainOnTheWire } from 'vaults-core/midnight/one-block-read.js';
import type { AccountCallChainOnTheWire, PayoutChainOnTheWire } from 'vaults-core/midnight/one-block-read.js';
export interface SigningKeyOnTheWire {
  readonly tag: string;
  readonly value: string;
}
/** A new deposit's coin and sender scalar, with the two counts the vault's leaver check compares, as one block shows. */
export interface DepositCoinOnTheWire {
  readonly coin: CoinOnTheWire;
  readonly sender: string;
  /** The account's removal count the vault's current secret was made under. */
  readonly secretMadeAt: number;
  /** The account's removal count now. */
  readonly removals: number;
}

export interface CoinOnTheWire {
  readonly nonce: string;
  readonly token: string;
  readonly value: string;
}
/** What a deposit is made of before its coin is chosen. */
type MoneyWire = Omit<CoinOnTheWire, 'nonce'>;
export type OrderOnTheWire = Omit<PrivatePaymentOrderOnTheWire, 'payments'>;
/**
 * Which transaction created a note: `found`; `refused`, its events do not show this note made there and asking again will
 * not change that; or `unreadable`, and asking again may answer it.
 */
export type CreatingTransactionAnswer =
  | { readonly state: 'found'; readonly createdIn: string }
  | { readonly state: 'refused' }
  | { readonly state: 'unreadable' };
/** Whether the chain holds an account, the newest block's time (ms) as the indexer names it, and the newest time to live (ms) of the transactions asked about, or null when one could not be read. */
export interface AccountPresenceOnTheWire {
  held: boolean;
  blockHeight: number;
  blockTime: number;
  ttl: number | null;
}

export type VaultAsk =
  | { id: number; network: string; ask: 'deploy'; account: string }
  /* A vault held by the company's committee from its first transaction, and the reading of its deploy before it is
     adopted: held by exactly that committee, this build's circuits, nothing written. */
  | { id: number; network: string; ask: 'born-held-vault'; account: string; holders: Committee }
  | {
      id: number;
      network: string;
      ask: 'vault-as-deployed';
      vault: string;
      account: string;
      holders: Committee;
      again?: boolean;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  | {
      id: number;
      network: string;
      ask: 'handover';
      vault: string;
      counter: string;
      temporaryKey: SigningKeyOnTheWire;
      to: Committee;
    }
  | { id: number; network: string; ask: 'deposit-coin'; vault: string; money: MoneyWire; chain: PayoutChainOnTheWire }
  | {
      id: number;
      network: string;
      ask: 'deposit';
      vault: string;
      account: string;
      coin: CoinOnTheWire;
      sender: string;
      reference: string;
      chain: PayoutChainOnTheWire;
    }
  | {
      id: number;
      network: string;
      ask: 'public-deposit';
      vault: string;
      token: string;
      amount: string;
      state: string;
      parameters: string;
    }
  | { id: number; network: string; ask: 'commitments'; vault: string; coin: CoinOnTheWire }
  | { id: number; network: string; ask: 'step-kept'; vault: string; secret: string; step: StepOnTheWire }
  | ({ id: number; network: string; ask: 'vault-rebuilt' } & VaultRebuildAsked)
  | {
      id: number;
      network: string;
      ask: 'vault-on-chain';
      vault: string;
      account?: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  /* Many vaults read together: their states, and the account's, in one request for each 256. */
  | {
      id: number;
      network: string;
      ask: 'vaults-on-chain';
      vaults: string[];
      account?: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  /* What a step out of the vault is built on, and the events it is judged by, read here at the indexer the wallet names. */
  | {
      id: number;
      network: string;
      ask: 'chain-at-one-block';
      vault: string;
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  | {
      id: number;
      network: string;
      ask: 'events-of';
      transactionHash: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  | {
      id: number;
      network: string;
      ask: 'created-by';
      vault: string;
      commitment: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  | {
      id: number;
      network: string;
      ask: 'vault-call-on-chain';
      vault: string;
      entryPoints: string[];
      transaction: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  | { id: number; network: string; ask: 'transaction-read'; transaction: string }
  | { id: number; network: string; ask: 'own-seat'; material: SignerMaterial }
  | { id: number; network: string; ask: 'warm-proving' }
  | { id: number; network: string; ask: 'secret-is-the-vaults'; vault: string; state: string; secret: string }
  | {
      id: number;
      network: string;
      ask: 'own-chain-copy';
      vault: string;
      state: string;
      reader: string;
      of: 'commitment' | 'copies-written';
    }
  | {
      id: number;
      network: string;
      ask: 'secret-set-at';
      vault: string;
      account: string;
      commitment: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  | {
      id: number;
      network: string;
      ask: 'notes-for-payment';
      notes: readonly NoteOnTheWire[];
      token: string;
      amount: string;
    }
  | {
      id: number;
      network: string;
      ask: 'payments-fit';
      notes: readonly NoteOnTheWire[];
      payments: readonly { token: string; amount: string }[];
    }
  | {
      id: number;
      network: string;
      ask: 'after-payment';
      notes: readonly NoteOnTheWire[];
      spent: string;
      further?: readonly string[];
      amount: string;
      change: NoteOnTheWire | null;
      createdIn: string | null;
    }
  | {
      id: number;
      network: string;
      ask: 'confirm-payment';
      vault: string;
      transactionHash: string;
      change: NoteOnTheWire | null;
      events: readonly EventOnTheWire[];
      merge?: true;
    }
  | {
      id: number;
      network: string;
      ask: 'creating-transaction';
      vault: string;
      commitment: string;
      transactionHash: string;
      events: readonly EventOnTheWire[];
    }
  | {
      id: number;
      network: string;
      ask: 'payout';
      vault: string;
      account: string;
      order: OrderOnTheWire;
      payment: PrivatePaymentOnTheWire;
      note: NoteOnTheWire;
      events: readonly EventOnTheWire[];
      further?: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
      chain: PayoutChainOnTheWire;
      /** The vault's current nonce secret, opened on this device, for this one payment. */
      secret: string;
    }
  | {
      id: number;
      network: string;
      ask: 'merge';
      vault: string;
      notes: readonly { readonly note: NoteOnTheWire; readonly events: readonly EventOnTheWire[] }[];
      chain: PayoutChainOnTheWire;
      /** The vault's current nonce secret, opened on this device, for this one merge. */
      secret: string;
    }
  /* A vault's start, or a secret run replacing its secret over `previous`: the secret the page opened, and `earlier`, the
     ones it holds for the vault, are handed to the worker on the same device, which keeps none. */
  | {
      id: number;
      network: string;
      ask: 'start-standing';
      vault: string;
      account: string;
      accountState: string;
      vaultState: string;
      secret?: string;
      readers?: readonly string[];
      now: string;
      window?: { opensAt: string; closesAt: string };
      seat?: string;
      previous?: string;
      earlier?: readonly string[];
      again?: string;
    }
  | {
      id: number;
      network: string;
      ask: 'set-nonce-secret';
      vault: string;
      account: string;
      run: SecretRunOnTheWire;
      secret: string;
      earlier?: string;
      proposal: string;
      opensAt: string;
      closesAt: string;
      chain: PayoutChainOnTheWire;
    }
  | RetireAsk
  | {
      id: number;
      network: string;
      ask: 'write-secret-copy';
      vault: string;
      run: SecretRunOnTheWire;
      place: number;
      state: string;
      parameters: string;
    }
  | {
      id: number;
      network: string;
      ask: 'payout-publicly';
      vault: string;
      account: string;
      order: OrderOnTheWire;
      payment: PrivatePaymentOnTheWire;
      chain: PayoutChainOnTheWire;
    }
  /*
   * A proposal's identity, made in the worker by the account's own functions from the change and its salt: a change of
   * seats, thresholds, policies or a vault retired, a vault adopted, or the pay-record key committed.
   */
  | {
      id: number;
      network: string;
      ask: 'proposal-identity';
      change: RoundChangeOnTheWire;
      salt: string;
    }
  | {
      id: number;
      network: string;
      ask: 'vouched-run-identity';
      run: VouchedRunOnTheWire;
    }
  | { id: number; network: string; ask: 'company-wide' }
  | { id: number; network: string; ask: 'policy-bar-key' }
  | { id: number; network: string; ask: 'retired-seat-keys'; seats: readonly string[] }
  | { id: number; network: string; ask: 'sealing-keys'; accountState: string; seats: readonly string[] }
  | { id: number; network: string; ask: 'pay-key-wraps'; accountState: string }
  | { id: number; network: string; ask: 'pay-key-commitment'; key: string }
  | { id: number; network: string; ask: 'pay-key-linked-from'; link: string; key: string }
  /*
   * **A WALLET'S SIGNED CLAIM OF AN UNSHIELDED ADDRESS, CHECKED WITH THE
   * LEDGER** (`signedClaimRefusal`), for a page whose own code loads none.
   */
  | { id: number; network: string; ask: 'address-claim-refusal'; claim: UnshieldedAddressClaim; for: AddressClaimFor }
  /* A one-off payment's record opened with the company's key, for a page that loads no address decoder; the answer carries
     its payment leaf, built here from the record's secrets, and none of the secrets. */
  | { id: number; network: string; ask: 'one-off-opened'; rec: SealedCompanyRecord; key: string }
  /* The keys of every vault and currency asked, made in one message and answered in one, each pair on its own. */
  | { id: number; network: string; ask: 'spending-policy-keys'; pairs: readonly SpendingPolicyKeysAsked[] }
  | {
      id: number;
      network: string;
      ask: 'governed-call';
      account: string;
      order: GovernedCallOrder;
      material: SignerMaterial;
      chain: AccountCallChainOnTheWire;
      opened: OpenedRound;
    }
  | {
      id: number;
      network: string;
      ask: 'clear-run';
      account: string;
      run: RunToChargeOnTheWire;
      runs: readonly RunTreeOnTheWire[];
      chain: { accountState: string; parameters: string };
    }
  | {
      id: number;
      network: string;
      ask: 'expired-close';
      account: string;
      proposal: string;
      chain: { accountState: string; parameters: string };
    }
  | { id: number; network: string; ask: 'run-charged'; accountState: string; proposal: string }
  /* The head the latest recovery carried out wrote, read off one state of the account by its own reader and key. */
  | { id: number; network: string; ask: 'last-recovery'; accountState: string }
  | {
      id: number;
      network: string;
      ask: 'anchor-heads';
      after: readonly HeadStepAsked[];
      holders?: readonly BatchHolders[];
    }
  /* The tag this signer's seat anchors under in the account, by the account's own functions. */
  | { id: number; network: string; ask: 'anchor-tag'; account: string; material: SignerMaterial }
  /* What each seat's opening opens and the tag it anchors under, and this signer's own, by the account's own functions. */
  | {
      id: number;
      network: string;
      ask: 'seat-openings';
      account: string;
      openings: readonly { publicKey: string; scope: string; blinding: string }[];
      own?: SignerMaterial;
    }
  /* Every head the account's history shows, one per block, read in the worker at the indexer the wallet names. */
  | {
      id: number;
      network: string;
      ask: 'anchors-on-chain';
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  /* Where each proposal asked about stands, read in the worker from the account's history at the indexer the wallet names. */
  | {
      id: number;
      network: string;
      ask: 'rounds-on-chain';
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
      chainIds: readonly string[];
      seat?: string;
    }
  /* Which of the leaves asked about the account records paid, read in the worker from its history's latest state at the indexer the wallet names. */
  | {
      id: number;
      network: string;
      ask: 'paid-leaves';
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
      leaves: readonly string[];
    }
  /* Every run open now that a removal has outrun, read in the worker from the account's history at the indexer the wallet names. */
  | {
      id: number;
      network: string;
      ask: 'runs-outrun';
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  | ({ id: number; network: string; ask: 'seat-invited' } & Omit<InvitedSeatOnTheWire, never>)
  | ({ id: number; network: string; ask: 'seal-to-seat' } & SealToSeatOnTheWire)
  | {
      id: number;
      network: string;
      ask: 'invited-seats';
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
      proposals: readonly string[];
    }
  | {
      id: number;
      network: string;
      ask: 'anchor';
      account: string;
      material: SignerMaterial;
      chain: AccountCallChainOnTheWire;
      previous: string;
      batch: string;
      held: Pick<BatchHolders, 'approvals' | 'signerRoot'>;
    }
  /* A recovery of the record anchor under its approved proposal: as an anchor, resuming from a head its quorum approved. */
  | {
      id: number;
      network: string;
      ask: 'recover-anchor';
      account: string;
      material: SignerMaterial;
      chain: AccountCallChainOnTheWire;
      previous: string;
      batch: string;
      held: Pick<BatchHolders, 'approvals' | 'signerRoot'>;
      resumesFrom: string;
      latest: string;
      lastRecovery: string;
      proposal: string;
      proposalSalt: string;
    }
  /* What a call to the account alone is built on, at one block, read in the worker at the indexer the wallet names. */
  | {
      id: number;
      network: string;
      ask: 'account-call-chain';
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
    }
  /* Whether the indexer the wallet names holds a contract at the account, the chain's newest block time with it, and the newest time to live of the kept transactions. */
  | {
      id: number;
      network: string;
      ask: 'account-presence';
      account: string;
      indexer: { indexerUri: string; indexerWsUri: string };
      transactions: string[];
    }
  /* A change of the super admins: the chain's reads and the ledger's part, asked of the worker so the ledger loads only there. */
  | SuperAdminAsk;

type Answered<A extends VaultAsk['ask'], T> = { id: number; ok: true; ask: A } & T;

/**
 * A one-off payment as the worker opens it, as much as a page reads, with its payment leaf built here as the wallet builds
 * it to pay (null without the vault's details circuits); the secrets never leave the worker.
 */
export interface OneOffOnTheWire {
  readonly vault: string;
  readonly asset: string;
  readonly token: string;
  readonly amount: string;
  readonly reason: string;
  readonly payee: { readonly ref: string | null; readonly name: string | null; readonly address: string };
  readonly proposal: { readonly id: string; readonly chainId: string };
  readonly leaf: string | null;
}

/** What each seat's opening opens and the tag it anchors under, and this signer's own (`seatOpeningsIn`). */
export interface SeatOpeningsAnswer {
  readonly openings: readonly { readonly leaf: string | null; readonly tag: string | null }[];
  readonly own?: { readonly publicKey: string; readonly leaf: string; readonly tag: string };
}

export type VaultAnswer =
  | Answered<'deploy', { vault: string; temporaryKey: SigningKeyOnTheWire; tx: string }>
  | Answered<'born-held-vault', { vault: string; tx: string }>
  | Answered<'vault-as-deployed', { refusal: string | null }>
  | Answered<'handover', { tx: string }>
  | Answered<'deposit-coin', DepositCoinOnTheWire>
  | Answered<'deposit', { tx: string }>
  | Answered<'public-deposit', { tx: string }>
  | Answered<'commitments', { output: string; held: string }>
  | Answered<'step-kept', { kept: NoteOnTheWire | null }>
  | Answered<'vault-rebuilt', VaultRebuilt>
  | Answered<'vault-on-chain', { read: VaultOnChainOnTheWire }>
  | Answered<'vaults-on-chain', { reads: { vault: string; read: VaultOnChainOnTheWire }[] }>
  | Answered<'chain-at-one-block', { chain: PayoutChainOnTheWire | null }>
  | Answered<'events-of', { events: EventOnTheWire[] }>
  | Answered<'created-by', { found: { transactionHash: string; events: EventOnTheWire[] } | null }>
  | Answered<'vault-call-on-chain', { seen: VaultCallOnChain }>
  | Answered<'transaction-read', { read: TransactionRead | null }>
  | Answered<'own-seat', { seat: string }>
  | Answered<'warm-proving', unknown>
  | Answered<'secret-is-the-vaults', { matches: boolean }>
  | Answered<'own-chain-copy', { copy: OwnChainCopy }>
  | Answered<'secret-set-at', { removals: number }>
  | Answered<'notes-for-payment', { notes: NoteOnTheWire[] }>
  | Answered<'payments-fit', { answer: PaymentsFitAnswer }>
  | Answered<'after-payment', { notes: NoteOnTheWire[] }>
  | Answered<'confirm-payment', { confirmation: PaymentConfirmation }>
  | Answered<'creating-transaction', { answer: CreatingTransactionAnswer }>
  | Answered<'payout', { tx: string; spent: string; change: NoteOnTheWire | null }>
  | Answered<'merge', { tx: string; spent: string[]; kept: NoteOnTheWire }>
  | Answered<'payout-publicly', { tx: string }>
  | Answered<'governed-call', { tx: string }>
  | Answered<'clear-run', { tx: string | null; spent: string | null }>
  | Answered<'expired-close', { tx: string }>
  | Answered<'run-charged', { standing: RunChargeStanding }>
  | Answered<'last-recovery', { head: string }>
  | Answered<'anchor-heads', { after: string[]; seats: (string[] | null)[]; holderSeats: (string[] | null)[] }>
  | Answered<'anchor-tag', { tag: string }>
  | Answered<'seat-openings', SeatOpeningsAnswer>
  | Answered<'anchors-on-chain', AnchorsOnChain>
  | Answered<'rounds-on-chain', { rounds: Record<string, RoundOnChain> }>
  | Answered<'paid-leaves', { paid: Record<string, boolean> }>
  | Answered<'runs-outrun', { runs: Record<string, number> }>
  | Answered<'invited-seats', { seats: Record<string, string | null> }>
  | Answered<'seat-invited', { tx: string }>
  | Answered<'seal-to-seat', { tx: string }>
  | Answered<'anchor', { tx: string }>
  | Answered<'recover-anchor', { tx: string; placement: AnchorPlacement }>
  | Answered<'account-call-chain', { chain: AccountCallChainOnTheWire | null }>
  | Answered<'account-presence', { presence: AccountPresenceOnTheWire }>
  | Answered<'proposal-identity', { identity: ProposalIdentity }>
  | Answered<'vouched-run-identity', { chainId: string | null }>
  | Answered<'company-wide', { value: string }>
  | Answered<'spending-policy-keys', { keys: readonly SpendingPolicyKeysMade[] }>
  | Answered<'policy-bar-key', { value: string }>
  | Answered<'retired-seat-keys', { keys: string[] }>
  | Answered<'sealing-keys', { keys: readonly (string | null)[] }>
  | Answered<'pay-key-wraps', { wraps: PayKeyWrapsRead }>
  | Answered<'pay-key-commitment', { value: string }>
  | Answered<'pay-key-linked-from', { value: string }>
  | Answered<'address-claim-refusal', { refusal: string | null }>
  | Answered<'one-off-opened', { oneOff: OneOffOnTheWire }>
  | Answered<'start-standing', { standing: StartStandingOnTheWire; run?: SecretRunOnTheWire }>
  | Answered<'set-nonce-secret', { tx: string }>
  | Answered<'write-secret-copy', { tx: string }>
  | Answered<'retire', { tx: string }>
  | SuperAdminAnswer
  | { id: number; ok: false; error: string; name?: string; kind?: string; nothingWasSent?: true };

type Without<T> = T extends unknown ? Omit<T, 'id' | 'network'> : never;
export type VaultRequest = Without<VaultAsk>;

/**
 * A vault as the chain holds it, as this device read it; a field not laid out as this build's vault is absent, never
 * read as empty, and money moves only when `circuits` and `accountCircuits` are both present and null.
 */
export type VaultOnChainOnTheWire =
  | { readonly onChain: false }
  | {
      readonly onChain: true;
      readonly state: string;
      /** The commitments of the notes it holds, 64 hex each; absent where the state is not laid out as this build's vault. */
      readonly notes?: readonly string[];
      /** The secret's commitment the vault holds, and its split journal (nullifier, masked amount): read only with `notes`. */
      readonly nonceCommitment?: string;
      readonly splitJournal?: readonly (readonly [string, string])[];
      readonly notesFromThisBuild: boolean;
      /** Why `notes` is absent. */
      readonly notesWhy?: string;
      /** The commitment of every note the chain ever created for it. */
      readonly everCreated: readonly string[];
      /** The company account it is pinned to. */
      readonly account: string | null;
      /** Whether its first secret is set and every sealed copy written. */
      readonly started: boolean;
      /** What it holds in public money, read off its state; absent, with why, when that could not be read. */
      readonly publicBalances?: readonly { readonly token: string; readonly amount: string }[];
      readonly publicBalancesWhy?: string;
      /** Whether the vault marked itself retired, so it takes no deposit; absent off a ledger of another shape. */
      readonly retired?: boolean;
      /** Null when every vault circuit is this build's, else which is not. */
      readonly circuits?: { readonly why: string; readonly circuit: string | null } | null;
      /** The same of the company account the ask named; absent when it named none. */
      readonly accountCircuits?: { readonly why: string; readonly circuit: string | null } | null;
    };
