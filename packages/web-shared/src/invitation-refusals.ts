/** What an invitation is asked with and refused by, on the inviting device. Nothing here signs: the page loads it. */
import { type AccountAddress, type CompanyLabel } from 'midnight-identity/profile/company-label';
import { type AssetId } from 'vaults-core/core/assets.js';
import { type KeysHeld } from 'vaults-core/core/company-key.js';
import { type Hex } from 'vaults-core/core/crypto.js';
import {
  type EmployeeClassification,
  type Inviter,
  type SignedOffer,
  type SignedSeatInvitation
} from 'vaults-core/core/invitation.js';
import { seatInvitationIn } from 'vaults-core/core/proposal-filing.js';
import { NO_VAULT_COUNTED, vaultsOfferedRefusal } from 'vaults-core/core/seat-rights.js';
import { type SealedProposal } from 'vaults-core/core/types.js';
import { type Role } from 'vaults-core/core/types.js';
import { type SeatRights } from 'vaults-core/core/vault-approvers.js';
import { type VendorTerms } from 'vaults-core/core/vendor-record.js';
import { type NetworkName } from 'vaults-core/midnight/network.js';
import { mayInvite } from 'vaults-core/midnight/seat-directory.js';

import { type RecordsEntered } from './record-entered-here.js';
import { type CompanyWrites, type RecordWrite } from './records-source.js';

export const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null;

/** How this device reaches the service: a path and a JSON body, an answer with its status. */
export type InvitationSend = (
  path: string,
  init: { readonly method: 'GET' | 'POST' | 'PUT'; readonly body?: string }
) => Promise<{ readonly status: number; readonly body: unknown }>;

/** The company an invitation is made for, as this device opened it. */
export interface InvitingCompany {
  readonly id: string;
  readonly name: string;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  /** The key epoch a bare key seals at; the company's keys seal at the epoch in force. */
  readonly keyEpoch: number;
  /** The company's keys as this device holds them (`companyKeyHere`); a bare key is the one key of a company never changed. */
  readonly viewingKey: KeysHeld;
}

/** This device's seat: its filing key, the directory entry its wallet signed, and its own seat's opening. */
export interface InvitingSeat extends Inviter {
  readonly signingSecret: Hex;
  /** The one filing call, bound to this company and this seat: a person record filed here is entered in the company's records. */
  readonly entered: RecordsEntered;
  /** This seat as the device's own read of the directory holds it; without it nothing is offered or withdrawn.
   * Every member's device refuses what a seat that may not invite signs; a payee's invitation does not ask it. */
  readonly held?: { readonly role: Role | null; readonly retired: boolean; readonly rights: SeatRights };
}

/** An invitation made: the link to send the person, and the ids the service knows it by. */
export interface MadeInvitation {
  readonly link: string;
  readonly id: Hex;
  /** An employee's or a vendor's: the id of the record it is for. */
  readonly person?: string;
}

/** Thrown when the service refused to keep what this device made; its words are in the message. */
export class InvitationRefused extends Error {
  constructor(
    readonly status: number,
    readonly refused: string | null,
    said: string
  ) {
    super(said);
    this.name = 'InvitationRefused';
  }
}

export const answered = (r: { status: number; body: unknown }, ok: number): Record<string, unknown> => {
  const b = isRecord(r.body) ? r.body : {};
  if (r.status !== ok) {
    throw new InvitationRefused(
      r.status,
      typeof b.refused === 'string' ? b.refused : null,
      typeof b.error === 'string'
        ? b.error
        : `the service answered ${r.status} and said nothing, so nothing is known to have been kept.`
    );
  }
  return b;
};

/** One write of the company's, a refusal by the service thrown as `InvitationRefused`; anything else as it came. */
export const writtenOrRefused = async (writes: CompanyWrites, company: string, w: RecordWrite): Promise<unknown> => {
  try {
    return await writes(company, w);
  } catch (e) {
    if (!isRecord(e) || typeof e.status !== 'number') throw e;
    throw new InvitationRefused(
      e.status,
      typeof e.refused === 'string' ? e.refused : null,
      typeof e.error === 'string'
        ? e.error
        : `the service answered ${e.status} and said nothing, so nothing is known to have been kept.`
    );
  }
};

/** Thrown, before anything is signed or sent, by a seat that may not invite, re-issue or withdraw. */
export class SeatMayNotInvite extends Error {
  constructor(why: string) {
    super(`${why} Nothing was signed or sent.`);
    this.name = 'SeatMayNotInvite';
  }
}

/** Refuses, with nothing signed, vaults beyond this seat's own; `instead` says what else clears it. */
export const refuseVaultsBeyondTheSeat = (
  seat: Pick<InvitingSeat, 'held'>,
  vaults: readonly Hex[] | undefined,
  instead = ''
): void => {
  const why = vaultsOfferedRefusal(seat.held?.rights ?? NO_VAULT_COUNTED, vaults);
  if (why !== null) throw new SeatMayNotInvite(`This invitation was not made: ${why}${instead}.`);
};

/** Refuses unless this device's seat is one not retired whose role may file a proposal. */
export const refuseASeatThatMayNotInvite = (seat: Pick<InvitingSeat, 'held'>): void => {
  if (seat.held === undefined) {
    throw new SeatMayNotInvite(
      "This device has not read your seat's role from the company's directory, so it invites and withdraws nobody. Reload the page."
    );
  }
  if (seat.held.retired)
    throw new SeatMayNotInvite('Your seat has been retired from this company, so it invites and withdraws nobody.');
  if (!mayInvite({ role: seat.held.role })) {
    throw new SeatMayNotInvite(
      'Your role on this company may not file a proposal, so it invites and withdraws nobody. Ask a signer whose role may.'
    );
  }
};

/** The company's key an invitation is made under, refused while the key is being changed. */
export type Sealing = { readonly key: Hex; readonly epoch: number };

/** Thrown before anything is sent, for what is not an invitation this device may make; its words say what to change. */
export class InvitationNotMade extends Error {
  constructor(why: string) {
    super(`this invitation was not made: ${why}. Nothing was signed or sent.`);
    this.name = 'InvitationNotMade';
  }
}

/** Who an employee is, what they are paid and when they work, as the person inviting them enters it. */
export interface EmployeeSpec {
  readonly name: string;
  readonly email: string | null;
  readonly title: string;
  readonly asset: AssetId;
  readonly baseAmount: bigint;
  /** A calendar date, year-month-day. */
  readonly startDate: string;
  /** For a fixed-term employee, the calendar date they end. */
  readonly endDate?: string;
  readonly classification: EmployeeClassification;
  /** The address the inviter typed, when adding the person by their address. */
  readonly address?: string;
}

/** Who a vendor is, from and until when, how they are paid and on which network; no salary or classification. */
export interface VendorSpec {
  readonly name: string;
  readonly email: string | null;
  readonly startDate: string;
  readonly endDate?: string;
  readonly address?: string;
  readonly terms: VendorTerms;
  readonly network: NetworkName;
}

/** Who a signer's invitation is for: the name and role offered, and the sign-in of the person invited. */
export interface SignerSpec {
  readonly name: string;
  readonly role: Role;
  /** The sign-in of the person invited, for an invitation answered by link; one made by address names nobody's yet. */
  readonly person: string;
  /** The shielded address typed, for a seat offered by address: the proposal is raised for it before anybody accepts. */
  readonly address?: string;
  /** The vaults the seat's rights name, at most four; every vault when left out. Its rights are its role's on them. */
  readonly vaults?: readonly Hex[];
  /** For a seat offered by address: the approvals needed once it is taken, as digits; left out, none change.
   * The signed invitation names it and the proposal binds it. */
  readonly threshold?: string;
}

/** Who a super admin's invitation is for: defined with the other kinds, though no seat makes one. */
interface SuperAdminSpec {
  readonly name: string;
  readonly address?: string;
}

/** What each kind of invitation is made from. */
export interface InviteSpecs {
  readonly employee: EmployeeSpec;
  readonly vendor: VendorSpec;
  readonly signer: SignerSpec;
  readonly 'super-admin': SuperAdminSpec;
}

/** A seat offered by address as this device keeps it before raising, so nothing the seating needs is only the service's. */
export interface KeptSeatInvitation {
  readonly company: string;
  readonly id: string;
  readonly token: Hex;
  readonly link: string;
  readonly offer: SignedOffer;
}

/** The token the caller's link carries, and the invitation kept before an earlier attempt, taken up again. */
export interface InviteOptions {
  readonly token?: Hex;
  readonly resume?: KeptSeatInvitation;
}

/** Who an invitation is re-issued for, the proposals carrying the one it replaces, and the seats the chain holds. */
export interface Reissued {
  /** The seat the chain holds that the invitation is re-issued for. */
  readonly leaf: Hex;
  /** The company's proposals: the one that seated the leaf carries the invitation it replaces, read by that leaf. */
  readonly proposals: readonly (Pick<SealedProposal, 'accountId' | 'sealed'> &
    Partial<Pick<SealedProposal, 'keyEpoch'>>)[];
  /** Every seat the company's account holds now, as this person's own wallet read it. */
  readonly onTheChain: readonly string[];
}

/** The invitation the proposal seating `leaf` carried, unless it is itself a re-issue. */
export const replacedFor = (
  proposals: Reissued['proposals'],
  accountId: string,
  viewingKey: KeysHeld,
  leaf: string
): SignedSeatInvitation | null => {
  const original = seatInvitationIn(proposals, accountId, viewingKey, leaf);
  return original === null || original.terms.replaces !== undefined ? null : original;
};
