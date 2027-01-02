/** The records the service keeps (users, accounts, proposals, the roster, invitations, runs, vaults), as held and as opened. */
import type { AddressClaim } from 'midnight-identity/profile/address-claim';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import type { JoinCode } from 'midnight-identity/profile/join-code';
import type { DirectoryEntryStatement } from 'midnight-identity/profile/records-key';

import type { Payee } from '../midnight/payee-address.js';
import type { PaymentFacts } from '../midnight/payout-tree.js';
import type { PayRecord } from '../midnight/run-keys.js';
import type { SkipRegister } from '../midnight/run-skips.js';
import type { AssetId, LedgerForm } from './assets.js';
import type { Hex, Sealed } from './crypto.js';
import type { InvitationKind } from './invitation.js';
import type { AddressSource } from './ledger.js';
import type { WiringName } from './provenance.js';
import type { Role } from './roles.js';
export type { Role, SignerRole } from './roles.js';
import type { PendingSigner } from './pending-signer.js';
export type { PendingSigner, PendingSignerPayload } from './pending-signer.js';

/*
 * Every amount here is a `bigint` in its asset's smallest unit and always sits beside its `AssetId`. Never add amounts
 * of two assets.
 */

/** A person, global across accounts; a Signer row points back here, so one user can belong to several companies. */
export interface User {
  id: string;
  /**
   * Null for a person who signed in with their wallet, because they were never asked for an email. An empty string
   * would make two such people compare as equal.
   */
  email: string | null;
  name: string;
  /** The user's signing and wrapping secrets, sealed under a key we cannot derive. */
  keyBundle: Sealed | null;
  /** How many times the bundle was replaced whole, kept outside the ciphertext so two devices' writes cannot erase each other. */
  keyBundleVersion?: number;
  /**
   * `sha256` of the wallet address that answered a sign-in (`walletKeyOf`); absent on accounts made before wallet sign-in.
   * One row per address, never merged: two of one person's addresses must stay unlinkable here.
   */
  walletKey?: string | null;
  createdAt: string;
}

export interface Signer {
  id: string;
  /** The signer's blinded leaf in the on-chain signer tree, made on their own device; null on signers of an earlier shape. */
  leafCommitment: Hex | null;
  /** Links this account membership to a user. Null for seeded or legacy signers. */
  userId: string | null;
  name: string;
  /** A pending signer accepted an invite but has no viewing key wrapped to them yet, so they see nothing. */
  status: 'active' | 'pending';
  /** ed25519, used to authorise proposals */
  signingPublicKey: Hex;
  /** x25519, used to receive the wrapped account viewing key */
  wrappingPublicKey: Hex;
  /** A role on an entry the service's own account code writes and reads; a device reads a seat's role from the directory. */
  role?: Role;
  /**
   * The two vault public keys this signer gave, signed with this entry's signing key; absent until given.
   * `recordsKeyStatement` is their wallet's own signature over the records key and the seat `recordsKeySeat`.
   */
  vaultKeys?: {
    committeeKey: { tag: string; value: string };
    recordsKey: Hex;
    signature: Hex;
    recordsKeyStatement?: Hex | null;
    recordsKeySeat?: Hex | null;
  } | null;
  /** The directory entry this signer's wallet signed for their seat, kept until the company's directory holds one. */
  directoryEntry?: {
    committeeKey: { tag: string; value: string };
    statement: DirectoryEntryStatement;
  } | null;
  /**
   * The coin key of the private address this seat was invited at, recorded when a seat taken by address is admitted.
   * Every device refuses to seat that wallet twice, which would let it approve twice; absent for any other seat.
   */
  coinPublicKey?: Hex;
  /* No blinding here: whoever holds a blinding and a leaf can tell which person the leaf is. */
}

/** The viewing key, sealed to one signer. Only that signer can open it. */
export interface WrappedViewingKey extends Sealed {
  signerId: string;
  ephemeral: Hex;
}

interface SpendingLimit {
  /** null means no per-transaction ceiling */
  perTransaction: bigint | null;
  /** null means no ceiling over the window */
  perPeriod: bigint | null;
  periodDays: number;
}

/** A figure keyed by asset, since one ceiling means nothing across assets; an asset with no entry has no limit. */
export type PerAsset<T> = Partial<Record<AssetId, T>>;

/**
 * The company's policy for an account, as this service keeps it: none of it is authority, and the threshold is the
 * chain's. `limitsByRole` is a ceiling each signer's device applies; neither this service nor the chain does.
 */
export interface Policy {
  /** A per-role, per-asset ceiling each signer's device applies when it raises or checks a run; unknown to the contract. */
  limitsByRole: Partial<Record<Role, PerAsset<SpendingLimit>>>;
}

export interface Account {
  id: string;
  name: string;
  signers: Signer[];
  policy: Policy;
  wrappedKeys: WrappedViewingKey[];
  /** Recovery quorum may differ from the signer set. */
  recovery: { signerIds: string[]; threshold: number };
  createdAt: string;
  /**
   * The company's public address on the chain, null when it is not on a chain. It is a field here so that
   * `sealAccount`, which rebuilds the record, cannot drop it.
   */
  contractAddress?: string | null;
  /** The company's label (`co_` and 64 hex), from which every signer's wallet derives its keys; public, written once. */
  companyLabel?: CompanyLabel | null;
  /** Where `contractAddress` came from, carried so `sealAccount`'s rebuild cannot drop it. */
  addressSource?: AddressSource | null;
  /**
   * Which ledger wrote this record. It is a field here for the same reason; a record without it counts as not known.
   */
  wiring?: WiringName | null;
}

/**
 * An account as the server holds it: names, roles, leaves, limits and the recovery quorum live only inside `sealed`.
 * The readable fields are routing, public chain facts, opaque member ids, the wrapped keys and the inbox public key.
 */
export interface SealedAccount {
  id: string;
  createdAt: string;
  /** Which viewing key sealed this. Advances on rotation. */
  keyEpoch: number;
  /** Public on chain. Written from the sealed roster, which is the one copy. */
  signerCount: number;
  /** Opaque ids of active signers who are also users, which `membership` reads. */
  memberUserIds: string[];
  pendingSigners: PendingSigner[];
  wrappedKeys: WrappedViewingKey[];
  /** x25519 public half; the secret is derived from the viewing key. */
  inboxPublicKey: Hex;
  /** The company name and signers, sealed under the roster subkey; absent once its signers are its `roster` record. */
  sealedRoster?: Sealed;
  /** The policy and recovery quorum, under their own subkey, so a reader of limits learns nothing of who works here. */
  sealedPolicy: Sealed;
  /** The company's account contract address, written from what the ledger reports; kept here because the simulation forgets. */
  contractAddress?: string | null;
  /** The company's label, from which every signer's wallet derives its keys; public, written once, refused if taken. */
  companyLabel?: CompanyLabel | null;
  /**
   * Whether a chain assigned that address or this process invented it; a simulated one has a real one's shape.
   * Absent means not known, and not known is never read as a chain's.
   */
  addressSource?: AddressSource | null;
  /** Which ledger wrote this record, written once; absent means not known, never read as a chain's. */
  wiring?: WiringName | null;
}

/* `'deposit'` stays though nothing writes it now: a log that has ever held one must still be readable. */
export type EntryKind = 'deposit' | 'withdrawal' | 'payroll' | 'transfer';

/** A line in the shielded ledger. Never leaves the account unencrypted. */
export interface ShieldedEntry {
  id: string;
  kind: EntryKind;
  /** Which asset moved. An amount without one cannot be read. */
  asset: AssetId;
  /** In `asset`'s smallest unit. */
  amount: bigint;
  counterparty: string;
  memo: string;
  at: string;
  /** Set when the entry belongs to a payroll run. */
  runId?: string;
  /** Set when the entry is readable by a specific outside party (an employee). */
  recipientId?: string;
}

/** What the account has done, sealed under the viewing key; it holds no money, so there is no balance. */
export interface ShieldedState {
  entries: ShieldedEntry[];
}

/** The blinding factors behind a `ShieldedState`'s commitments, sealed beside it: only what cannot be recomputed. */
export interface StateBlinding {
  /**
   * The account's asset blinding, constant for the account's life.
   * A key rotation must not change it: every approved change commitment names its asset under it.
   */
  assetBlinding: Hex;
  /**
   * The company's first pay key (epoch 0), from which that epoch's nonces and payout seed are made. Each later epoch's
   * key is on the chain. A month paid under one key is still found under that key at every later approval and payment.
   */
  payRecordKey?: Hex;
}

export type ProposalKind =
  | 'transfer'
  | 'payroll'
  | 'add-signer'
  | 'remove-signer'
  | 'set-threshold'
  /** One vault's own threshold, its own kind as it is not a change to the account's. */
  | 'set-vault-threshold'
  /** A vault's spending policy for one currency, and the approvals any change to a spending policy needs. */
  | 'set-spending-policy'
  | 'set-policy-bar'
  /** A new vault's adoption into the company's account, and its first secret: raised by the device setting the vault up. */
  | 'adopt-vault'
  | 'vault-secret'
  /** The company's account committed to its pay-record key, raised by the founding seat's device. */
  | 'pay-key'
  /** A vault taken out of the company's account, whatever it holds: it takes no deposit again, and nothing is paid from it until it is adopted again. */
  | 'retire-vault';
/** `cancelled` means the proposal was withdrawn; `rejected` means it was judged and turned down. */
export const PROPOSAL_STATUSES = ['open', 'approved', 'executed', 'rejected', 'blocked', 'cancelled'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export interface Approval {
  signerId: string;
  signature: Hex;
  at: string;
}

/**
 * Why there is no answer from the ledger: `not-yet-proposed` (the proposal was never sent), `no-status` (the ledger
 * gave nothing for the account), or `not-open` (it answered, and this proposal was not among the open ones).
 */
export type ApprovalUnknown = 'not-yet-proposed' | 'no-status' | 'not-open';

/**
 * What the chain says about a proposal's approvals, or that it is not known. A proposal that was not found is not the
 * same as one short of approvals. `approvals` and `threshold` come from the ledger, where they are public.
 */
export type ApprovalOutcome =
  | { state: 'satisfied'; approvals: number; threshold: number }
  | { state: 'short'; approvals: number; threshold: number }
  | { state: 'unknown'; why: ApprovalUnknown };

export interface Proposal {
  id: string;
  accountId: string;
  /** What the chain calls this proposal: its blinded id, which every approval binds to; `id` is only our routing handle. */
  chainId: Hex;
  /**
   * The vault this proposal concerns, or `noVault()`. It is part of `chainId`, so it decides how many approvals are
   * needed. It is sealed because the contract also hides it until a payment is recorded against the proposal.
   */
  vault: Hex;
  kind: ProposalKind;
  /** Public: what everyone can see. Amounts live in the sealed part. */
  summary: string;
  /** Sealed under the account viewing key. */
  sealedPayload: Sealed;
  /** Public: the proposal's CONTENT. Binds kind and payload, NOT the account. */
  digest: Hex;
  proposedBy: string;
  /** The approval signatures we hold; the chain's count decides, and it can differ from `length`. */
  approvals: Approval[];
  status: ProposalStatus;
  /** What the ledger said about this proposal when last asked. It keeps "not known" apart from "short of approvals". */
  approvalRound?: ApprovalOutcome;
  /** Why the company's own ceiling stopped it, if it did; the chain knows nothing of that ceiling. */
  blockedReason?: string;
  createdAt: string;
  executedAt?: string;
  /** Reference returned by the ledger on settlement. */
  txRef?: string;
}

/**
 * A proposal as the server holds it: who, what and how much are sealed, since the chain hides who approved.
 * Readable: the routing ids, the status, the digest, the chain id and the public txRef.
 */
export interface SealedProposal {
  id: string;
  accountId: string;
  status: ProposalStatus;
  createdAt: string;
  executedAt?: string;
  /** Already a hash, and what the chain's own commitment is taken over. */
  digest: Hex;
  /** The blinded id the contract knows this proposal by. */
  chainId: Hex;
  /** Public on chain the moment it settles. */
  txRef?: string;
  /** How many approvals, without saying whose. Mirrors the chain's own count. */
  approvalCount: number;
  /** When the chain was first seen to hold this proposal; public, so outside the envelope, where a keyless relay can write it. */
  raisedAt?: string;
  keyEpoch: number;
  /** The seat that filed this proposal, by its signature, checked against the directory on filing and by every reader. */
  filedBy?: { publicKey: Hex; signature: Hex };
  /**
   * What a payroll proposal filed from a device commits to paying: a hash made with its sealed salt, covered by the
   * filer's signature.
   */
  pays?: Hex;
  /** kind, summary, sealedPayload, proposedBy, approvals[], blockedReason. */
  sealed: Sealed;
  /** Which ledger wrote this record, written once; absent means not known, never read as a chain's. */
  wiring?: WiringName | null;
}

/** A person on the payroll, held at account level rather than inside a run. */
export interface RosterEmployee {
  id: string;
  accountId: string;
  name: string;
  /** Null for somebody with no email; never an empty string, which would make two different people compare as one. */
  email: string | null;
  title: string;
  /** The one asset they are paid in; there are no exchange rates in this product, so there is no second currency field. */
  asset: AssetId;
  /**
   * The monthly gross they were hired at, in `asset`'s smallest unit (£5,000.00 is `500000n`); never changed after version 1.
   * A run pays from the salary history (`payLinesOf`), whose first line is this amount on a record filed before it.
   */
  baseAmount: bigint;
  /** The calendar day they start, as `YYYY-MM-DD`, never converted between timezones. */
  startDate: string;
  /** The calendar day a fixed term ends, when it was offered with one. */
  endDate?: string | null;
  /** The calendar day they leave, set or changed after they joined. */
  leavingDate?: string | null;
  /** The salary history, one line per change, appended to and never rewritten. Absent on a record filed before it was kept. */
  pay?: PayLine[];
  /** The classification history, the same way: their classification on a day is the line in force then. */
  classifications?: ClassificationLine[];
  /** The signing key of the seat that filed this version, which every reader checks is the version's filer. */
  madeBy?: Hex;
  /** When this version was made, as one UTC moment read off the filing device's clock and signed with it. */
  madeAt?: string;
  /** Pending means they have not generated a key yet, so nothing can be sealed to them. */
  status: 'active' | 'pending' | 'leaver';
  /** Null until the employee's own device generates one and sends the public half. Kept inside the seal with the rest. */
  wrappingPublicKey: Hex | null;
  /** The label of the company their payslip key was derived for; every slip sealed to them names it. Absent on older records. */
  payslipKeyFrom?: string | null;
  /** Who handed the address over and who accepted it onto the roster, sealed: the trace of setting where they are paid. */
  handedOverBy: string | null;
  admittedBy: string | null;
  admittedAt: string | null;
  /**
   * The code the payee's own wallet signed for where they are paid, carried by every later version.
   * Every reader checks the address and payslip key against it (`whyNotPayable`); without a match they are never payable.
   */
  payeeCode?: JoinCode | null;
  /** Whether the person who raised this invite is the one who redeemed it: recorded for a reviewer, never a refusal. */
  selfRaised: boolean;
  /**
   * Where their money goes, made by the employee's own device or wallet and never typed by an operator; null is not payable.
   * Sealed: it says which on-chain identity a company pays, which the shielded chain does not reveal.
   */
  address: Payee | null;
  /**
   * The address typed when they were added by address. While version 1 holds it, devices pay them only there:
   * unshielded only with their signed `addressClaim`, shielded once its fingerprint is matched.
   */
  invitedAddress?: string | null;
  /** The claim their wallet signed of an unshielded `invitedAddress` when they were admitted: what every device checks. */
  addressClaim?: AddressClaim | null;
}

/**
 * One line of a payee's salary history: `amount` from the calendar day `from`, never converted between timezones.
 * `madeBy` and `madeAt` are null only on the line read from a record filed before the history was kept.
 */
export interface PayLine {
  amount: bigint;
  from: string;
  madeBy: Hex | null;
  madeAt: string | null;
}

/** One line of an employee's classification history, kept the way `PayLine` is. Contractors are vendors, never a classification. */
export interface ClassificationLine {
  classification: 'full-time' | 'part-time';
  from: string;
  madeBy: Hex | null;
  madeAt: string | null;
}

/**
 * A roster entry as the server holds it: name, email, title, salary and payslip key are sealed, never readable here.
 * Readable: `id` to address it and `accountId` to find it without opening every record.
 */
export interface SealedEmployee {
  id: string;
  accountId: string;
  /** The employee's drop box, sealed to a key only a viewing-key holder derives; an admin folds it in and empties it. */
  inbox: ({ ephemeral: Hex } & Sealed) | null;
  /** Operational, and needed to filter a run without opening every record. */
  status: 'active' | 'pending' | 'leaver';
  /** Which viewing key sealed this. Advances on rotation. */
  keyEpoch: number;
  /** name, email, title, salary, currency, startDate. Nothing else. */
  sealed: Sealed;
}

/** An invitation to join an account; it carries no secret, as the invitee makes their own keys and sends only public halves. */
export interface Invite {
  /** The hash of the invite token, never the token: whoever takes the database can neither use an invite nor open its offer. */
  token: string;
  accountId: string;
  /** Which of the four kinds of invitation it is; the only thing about the offer the service is told. */
  kind: InvitationKind;
  /** A signer invite's name and email; an employee invite carries neither, as they live sealed on the roster entry. */
  name?: string;
  email?: string;
  /** signer invites */
  role?: Role;
  createdAt: string;
  /** Who minted this token, so an operator who delivered it is seen if they also redeem it; null on older or seeded invites. */
  createdBy?: string | null;
  /** The filing key the inviting seat signed with, so a request filed on it is checked against that seat. */
  createdByKey?: string | null;
  /**
   * The epoch of the company key the invitation was made under. It is kept here and not judged. Each member's device
   * refuses an answer sealed to an older inbox key, unless the change of key listed that answer as still waiting.
   */
  keyEpoch?: number;
  /** When this offer stops being one; an invite without it is refused where it is read, never treated as unlimited. */
  expiresAt?: string;
  /** When an admin took the invitation back; the link then sets no address. */
  revokedAt?: string;
  acceptedAt?: string;
  /**
   * The seat requests filed after the invitation expired, for a seat the chain already held: the leaf, the sign-in and
   * the request's id. The same sign-in asking again gets its first id; nobody else's request can take its place.
   */
  lateSeatRequests?: readonly { readonly leaf: string; readonly userId: string; readonly id: string }[];
  /** The roster entry this points at, the one copy of everything private; who redeemed it is sealed in the drop box. */
  subjectId?: string;
  /** What the person is offered, sealed under a key from the raw token, which only they hold; emptied once redeemed. */
  offer?: Sealed | null;
  /** What the payee handed over on accepting, sealed to the company's inbox key; emptied when an admin admits it. */
  handover?: ({ ephemeral: Hex } & Sealed) | null;
  /** The hash of the secret that accepts an invitation, for one its inviter's device made. Absent on others. */
  acceptanceHash?: Hex;
}

/** One leg of a payroll run, `<token>:<form>`: one token in one form, approved on its own. */
export type RunLeg = string;

export interface Employee {
  id: string;
  name: string;
  /**
   * The key this person's payslip is sealed to, so their line is readable only by them. `null` for a vendor added
   * by address who has not claimed their place yet: they are paid at the address typed, and get no payslip.
   */
  wrappingPublicKey: Hex | null;
  /**
   * Where this person's payslip sits in the run's `payslips`, or `null` for none, sealed because a payslip must not
   * show whose it is. A signer's device seals their receipt by it. Absent on a run drawn before it was kept.
   */
  slip?: number | null;
  /** The digest of this person's payslip, which their payment's blinding is folded with; absent when they get none. */
  payslipDigest?: Hex;
  /** What actually moves for this person on this run, and in what. */
  asset: AssetId;
  amount: bigint;
  /** The leg this person is paid on, set by their address when the run was drawn; absent (read as private) on older runs. */
  form?: LedgerForm;
  /** Where this person is paid, as their payslip names it; absent with no roster entry and on older runs. */
  paidTo?: string;
}

/** Where a payroll run stands: drawn, proposed to the signers, or settled. */
export const RUN_STATUSES = ['draft', 'proposed', 'settled'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface PayrollRun {
  id: string;
  accountId: string;
  period: string;
  employees: Employee[];
  /**
   * The payslips, each sealed under a fresh key that is wrapped to its person's x25519 key, so not even the signers can
   * open one. They sit outside the run's seal and hold only ciphertext; the sealed `Employee.slip` says whose each is.
   */
  payslips: {
    wrapped: { ephemeral: Hex } & Sealed;
    slip: Sealed;
    /**
     * What this person's payment is recorded against, sealed to them like the payslip. Until their leg is raised it is
     * a stand-in of the same length.
     */
    receipt?: { wrapped: { ephemeral: Hex } & Sealed; sealed: Sealed };
  }[];
  /** A subtotal per token, never one total: a sum across tokens has no unit, so nothing may collapse it. */
  totals: Record<AssetId, bigint>;
  status: RunStatus;
  /** One proposal per leg, as a change commitment names one asset key and one run pays one form. */
  proposalIds: Record<RunLeg, string>;
  /** What each leg was raised against, per leg as each is its own approval over its own tree; absent until proposed. */
  payout?: Record<RunLeg, RunPayout>;
  /**
   * Who this run left out on purpose, and who decided it, sealed; absent, never empty, when nobody was. Its indices
   * point into `RunSkips.people`, not a leg's payout leaves, so `registerFor` refuses it as input for `runStatus`.
   */
  skips?: RunSkips;
  settledAt?: string;
}

/** One person a run did not pay and why, their name frozen as it was on that payday. */
export interface RunSkip {
  employeeId: string;
  name: string;
  /**
   * Why they were not paid, each state kept apart: `them` (nothing handed over), `us` (drop box waiting on an admin),
   * `not chosen` (left out by whoever drew the run), `outside their dates` (the period misses their dates).
   */
  waiting: 'them' | 'us' | 'not chosen' | 'outside their dates';
}

/** A run's skip record: the people and the decision log over them, one field as neither half reads alone. */
export interface RunSkips {
  /** The people left out, in the order `decisions` indexes them. Never reordered. */
  people: RunSkip[];
  /** `run-skips.ts`'s own append-only log. Indices are into `people`. */
  decisions: SkipRegister;
}

/** One approved leg's payout material: what the chain opened the run with, kept as the chain holds only its hash. */
export interface RunPayout {
  /** The sum tree's root over this leg's payout leaves. What the signers approved. */
  root: Hex;
  /** How many leaves. Bound into the payload beside the root. */
  payees: bigint;
  /** Seconds since the Unix epoch, because block time is compared against it. */
  opensAt: bigint;
  closesAt: bigint;
  /** The vault that will pay this leg. Folded into the proposal's identity. */
  vault: Hex;
  /** The approvals the leg's total needs under its vault's policy, bound into its identity. Absent is zero. */
  required?: bigint;
  /** The leaves, in tree order, sealed: with them anybody could read off the public payment record who has been paid. */
  leaves: Hex[];
  /**
   * Who this leg pays, in what token and how much, as approved. They are copied here because the roster changes, and
   * changed facts would make every payment refused.
   */
  facts: PaymentFacts[];
  /** What each payment of the leg is for (person, month, kind of pay, occurrence), so a rebuild never reads a moved roster. */
  records?: PayRecord[];
  /** The identifier the leg's per-payee secrets came from, stored so a changed composing rule cannot strand an approved run. */
  runId: string;
  /**
   * The chain epoch of the pay key this leg was raised under, from which its payout seed and nonces are made. Rebuilt
   * under another epoch's key, every payment of the approved run is refused, and the refusal does not say why.
   */
  payKeyEpoch: number;
  /**
   * The company's account address when this leg was raised, where its payments are recorded and its receipts point; per
   * leg, because the account can move. Absent on legs raised before receipts were kept, whose receipts name no payment.
   */
  company?: string | null;
}

/**
 * A payroll run as the server holds it: the people and totals are sealed, as they are a second copy of the salaries.
 * `payslips` stay outside, already sealed to each employee and deliberately not openable with the viewing key.
 */
export interface SealedRun {
  id: string;
  accountId: string;
  /** Operational: needed to find a run and to refuse a duplicate period. */
  period: string;
  status: RunStatus;
  /**
   * Kept outside the envelope as ids that say nothing of the payments. Which asset each leg pays stays sealed with the
   * numbers.
   */
  proposalIds?: string[];
  settledAt?: string;
  payslips: PayrollRun['payslips'];
  keyEpoch: number;
  /** employees[], totals and the per-asset proposal map. The numbers. */
  sealed: Sealed;
  /** Which ledger wrote this record, written once; absent means not known, never read as a chain's. */
  wiring?: WiringName | null;
  /** The seat that filed this version of the run from its device: its key and signature (`run-filing.ts`). */
  filedBy?: { publicKey: string; signature: string };
}

/**
 * One refused approval at a proposal's door, kept so a replay is visible: the seat named, the moment, and `replayOf`.
 * Sealed like the approvals beside it; the signature bytes are not stored again.
 */
export interface RefusedApproval {
  /** The seat the request named. Not proof the holder of that seat sent it. */
  signerId: string;
  at: string;
  /** The `chainId` of the proposal these exact bytes stand as an approval of; its absence proves nothing. */
  replayOf?: Hex;
}

/** More fields of `Proposal`, merged with the declaration above. */
export interface Proposal {
  /** Refused approval attempts against this proposal; undefined until the first, never an empty record. */
  refusedApprovals?: { count: number; recent: RefusedApproval[] };
  /** When this service established the proposal is on chain; undefined means not confirmed, never not raised. */
  raisedAt?: string;
  /**
   * The proposer's role at propose time, which this proposal's ceiling is evaluated against.
   * Written down because a removal deletes the proposer's signer row; undefined on older proposals.
   */
  proposerRole?: Role;
}

/**
 * Another attempt at paying some of a leg's people, kept on that leg and raised under the newest pay key. People keep
 * their leaves only under the leg's own key, so approving devices first read what was paid under every earlier one.
 */
interface RunRetry {
  /**
   * Which of the leg's people this attempt pays: positions in the leg's own
   * recorded leaves, in the order the attempt named them.
   */
  originalIndices: number[];
  /** The root of this attempt's own tree over only the people it names, at the leaves the leg gave them. */
  root: Hex;
  /** How many people the attempt names, which its own tree holds. */
  payees: bigint;
  /** Seconds since the Unix epoch, because block time is compared against it. */
  opensAt: bigint;
  closesAt: bigint;
  /** The vault that will pay this attempt. */
  vault: Hex;
  /** The approvals the attempt's own total needs under its vault's policy, bound into its identity. Absent is zero. */
  required?: bigint;
  /** The chain epoch of the pay key this attempt was raised under: the leg's, or a newer one after a rotation. */
  payKeyEpoch: number;
  /** This attempt's own leaves, in its tree's order: the leg's for these people under the leg's key, new ones under a newer key. */
  leaves: Hex[];
  /** The proposal this attempt was raised as; absent between writing it down and the raise returning. */
  proposalId?: string;
  proposedBy: string;
  at: string;
}

export interface RunPayout {
  /** Every further attempt at this leg, oldest first; absent until the first and never shortened. */
  retries?: RunRetry[];
}

/**
 * The record of a run drawn up knowing that it repeats another, and of who decided it, sealed with its people. A repeat
 * is refused unless the runs it repeats and the reason are named, and is read again when the run is raised.
 */
export interface RunRepeatRecord {
  /** The runs this one knowingly repeats, by id, and any round on chain the records could not account for, by its id there. */
  of: string[];
  reason: string;
  by: string;
  at: string;
  /**
   * How many completed payments on the chain the records could not account for when the repeat was confirmed. A raise
   * is refused when there are now more.
   */
  chainPayments?: number;
  /** The people paid a second time for the month as a numbered extra, with their occurrence (1, 2, ...); absent when none. */
  extra?: Record<string, number>;
}

export interface PayrollRun {
  /** Absent on every run that repeats nothing. */
  repeats?: RunRepeatRecord;
  /**
   * Which of the company's two lists this run pays, sealed with its people: the employees, by payroll, or the vendors
   * paid monthly. A run pays one list only. Absent on a run drawn before runs named their list, read as the employees.
   */
  list?: RunList;
}

/** The two lists a company pays from: its employees, and its vendors (contractors among them). */
export type RunList = 'employees' | 'vendors';

/** A vault a member's wallet made, as the service recorded it; whose it is and who holds it are read from the chain. */
export interface CompanyVault {
  accountId: string;
  vault: Hex;
  /** When the service recorded it, which is after it was made. */
  recordedAt: string;
}

/**
 * What a company's account must be created from, recorded before any deploy exists.
 * The deploy the founding signer's device builds is read against these, never against anything it carries itself.
 */
export interface AccountOpeningRecord {
  accountId: string;
  foundingKey: { tag: string; value: string };
  /** The founding signer's seat, as sixty-four lower-case hex characters. */
  foundingLeaf: string;
  companyLabel: string;
  /** The account's constructor commitment, as the founding device made it from the company's first pay key. */
  payKeyCommitment: string;
}

/**
 * A company account deploy from its founding signer's browser, recorded before sending so a retry sends the same bytes.
 * Once the account is finished the bytes give way to their sha256, which a resuming device's repeat is compared against.
 */
export interface AccountDeploy {
  accountId: string;
  /** The account's contract address: the hash of the deploy below. */
  address: Hex;
  /** The founding signer's committee key the deploy is held by, at threshold 1 and counter 0. */
  foundingKey: { tag: string; value: string };
  /** The deploy, proven, as base64; empty once the account is finished and only its digest is kept. */
  deploy: string;
  /** Each later step, an insert of the account's remaining circuits signed by that key, as base64, in step order; empty
   * once finished. */
  inserts: string[];
  /** The sha256 of the deploy's base64 text, as hex, kept in place of the bytes once the account is finished. */
  deployDigest?: string;
  /** The sha256 of each later step's base64 text, as hex, kept in place of the bytes once the account is finished. */
  insertDigests?: string[];
  recordedAt: string;
}
