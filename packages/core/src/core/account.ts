/** The company account's rules: who may act on it, and opening what the service keeps of it. */
import type { SealedCompanyRecord } from '../midnight/sealed-record-wire.js';
import { answerOpenedWith } from './answer-opened.js';
import type { AssetId, LedgerForm } from './assets.js';
import { keyOf, type KeysHeld, openedWithAnyKey } from './company-key.js';
import type { Hex } from './crypto.js';
import { type SignedSeatInvitation } from './invitation.js';
import { openRoster, ROSTER_ID, type RosterSecrets } from './roster-record.js';
import { openRecord } from './sealed-records.js';
import type {
  Account,
  ApprovalOutcome,
  ApprovalUnknown,
  PendingSignerPayload,
  Policy,
  Proposal,
  SealedAccount,
  Signer
} from './types.js';

/** The address a signer is invited at, as the inviter commits to it, and the rights the seat will carry. */
export interface SignerInvite {
  /** The hiding commitment to the invitee's coin public key (`inviteAddressOf`). */
  readonly address: Hex;
  /** The seat's rights as its leaf will carry them; every right on every vault when absent. */
  readonly scope?: Hex;
  /** The invitation a seat that may invite signed for this address, salt and rights; no device approves the proposal without it. */
  readonly invited?: SignedSeatInvitation;
}

export type { SignerSpec } from './founding-parts.js';

/** Returned once, at creation, and never persisted server side. */
export interface SignerSecrets {
  signerId: string;
  name: string;
  signingSecret: Hex;
  wrappingSecret: Hex;
  /** Without it the signer can neither reproduce their leaf nor prove membership on the contract. */
  blinding: Hex;
  /** The scope the seat's leaf was made with; the circuit reads it from the device's private state. */
  scope: Hex;
}

/** `blocked` is this service's own ceiling; `approval` is the chain's answer, passed in and never computed here. */
export interface PolicyVerdict {
  blocked: boolean;
  reason?: string;
  approval: ApprovalOutcome;
}

/** Why the chain's count of approvals for a round is not known where the ceiling is checked. */
export type ChainApprovals = { state: 'unknown'; why: ApprovalUnknown };

export {
  companyAtItsFounding,
  defaultPolicy,
  GENESIS_KEY_EPOCH,
  isAccountId,
  isSignerId,
  newAccountId,
  newSignerId,
  newStateBlinding,
  sealAccount,
  sealState,
  seatAtFounding
} from './founding-parts.js';
import type { PolicySecrets } from './founding-parts.js';

/** A company's signers: from its roster record once it has one, from the account record's envelope until then. */
const rosterOf = (rec: SealedAccount, roster: SealedCompanyRecord | null, viewingKey: KeysHeld): RosterSecrets => {
  if (roster !== null) {
    if (roster.company !== rec.id || roster.kind !== 'roster' || roster.id !== ROSTER_ID) {
      throw new Error("the roster served with this company is another company's, so its signers cannot be read.");
    }
    return openRoster(roster, keyOf(viewingKey, roster.keyEpoch));
  }
  if (rec.sealedRoster === undefined)
    throw new Error("this company's signers could not be found, so they cannot be read.");
  return openedWithAnyKey(viewingKey, (key) => openRecord<RosterSecrets>('roster', rec.id, rec.sealedRoster!, key));
};

/**
 * Opens a stored account with the company's keys, each envelope under the key of its epoch.
 * A pending signer's request this device does not believe is left out.
 */
export function openAccount(
  rec: SealedAccount & { readonly roster?: SealedCompanyRecord | null },
  viewingKey: KeysHeld,
  /** The company's roster record, newest version; the one served with the account when not given. */
  roster: SealedCompanyRecord | null = rec.roster ?? null
): Account {
  const { name, signers } = rosterOf(rec, roster, viewingKey);
  const { policy: stored, recovery } = openedWithAnyKey(viewingKey, (key) =>
    openRecord<PolicySecrets>('policy', rec.id, rec.sealedPolicy, key)
  );
  /* Rebuilt field by field rather than passed through, so a field an old envelope still carries is dropped on the next write. */
  const policy: Policy = {
    limitsByRole: stored.limitsByRole ?? {}
  };
  /* A request sealed to an inbox this company does not hold is left out; the rest of the company still reads. */
  const pending: Signer[] = rec.pendingSigners.flatMap((p) => {
    let q: PendingSignerPayload;
    try {
      q = answerOpenedWith<PendingSignerPayload>(viewingKey, p.sealed, rec.id).value;
    } catch {
      return [];
    }
    return [
      {
        id: p.id,
        userId: p.userId,
        name: q.name,
        role: q.role,
        status: 'pending',
        signingPublicKey: q.signingPublicKey,
        wrappingPublicKey: q.wrappingPublicKey,
        leafCommitment: q.leafCommitment
      } as Signer
    ];
  });
  return {
    id: rec.id,
    createdAt: rec.createdAt,
    name,
    signers: [...signers, ...pending],
    policy,
    recovery,
    wrappedKeys: rec.wrappedKeys,
    /* Public, never sealed, and carried so `sealAccount` can write it back. */
    contractAddress: rec.contractAddress ?? null,
    addressSource: rec.addressSource ?? null,
    companyLabel: rec.companyLabel ?? null,
    /* Public, never sealed, and carried so `sealAccount` can write it back. */
    wiring: rec.wiring ?? null
  };
}

/** One payroll round as the proposal records describe it. */
export interface PayrollRound {
  id: string;
  /** The run this proposal was raised for. */
  runId: string;
  /** The token of the leg it is for. */
  asset: AssetId;
  /** The form of the leg it is for. Absent on a round written down before it was kept, read as private. */
  form?: LedgerForm;
  status: Proposal['status'];
  /** Set once the chain has been seen to hold it. Absent is not confirmed, never not raised. */
  raisedAt?: string;
  chainId: Hex;
  /** Present on a retry: the leg positions it pays. Absent on a leg's own round. */
  retry?: number[];
}
