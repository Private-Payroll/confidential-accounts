/* An invitation made on the inviting seat's device: one random token split into a lookup id, an offer key and an
 * acceptance proof, and an offer signed by the inviting seat; pure, so the service and the page both import it. */
import { sha256 } from '@noble/hashes/sha2.js';
import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';
import { directoryEntrySignedBy, type DirectoryEntryStatement } from 'midnight-identity/profile/records-key';

import type { AssetId } from './assets.js';
import { isCalendarDate, isUtcMoment } from './calendar-days.js';
import {
  canonical,
  type Hex,
  HEX64,
  HEX128,
  parseCanonical,
  randomBytes,
  seal,
  type Sealed,
  sign,
  signingPublicKeyOf,
  toHex,
  unseal,
  utf8,
  verify
} from './crypto.js';
import type { Role } from './roles.js';
import { seatInvitationRefusal, type SignedSeatInvitation } from './seat-invitation.js';
import { type SeatOpening, seatOpeningRefusal } from './seat-opening.js';

/** How long an invitation can be accepted for, from when it is filed. */
export const INVITATION_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ the token */

/** A new invitation token: 32 random bytes, drawn and kept on the inviting device. */
export const newInvitationToken = (): Hex => toHex(randomBytes(32));

const derived = (what: string, token: string): Hex => {
  if (!HEX64.test(token)) throw new Error('that is not an invitation token, so nothing can be worked out from it.');
  return toHex(sha256(utf8(`confidential-accounts/invitation/${what}:${token}`)));
};

/** The invitation's name in its link's path and in the service's table. */
export const invitationIdOf = (token: Hex): Hex => derived('id', token);
/** The key the offer is sealed under. Never leaves the link's fragment. */
export const offerKeyOf = (token: Hex): Hex => derived('offer', token);
/** What the invitee's device sends to accept. */
export const acceptanceProofOf = (token: Hex): Hex => derived('accept', token);
/** What the service keeps of the acceptance proof: its hash, which accepts nothing. */
export const acceptanceHashOf = (proof: Hex): Hex => {
  if (!HEX64.test(proof)) throw new Error('that is not an acceptance proof.');
  return toHex(sha256(utf8(`confidential-accounts/invitation/accept-hash:${proof}`)));
};

/** The link the inviter sends: the lookup id in the path, the token in the fragment. */
export const invitationLink = (origin: string, token: Hex): string =>
  `${origin.replace(/\/+$/u, '')}/join/${invitationIdOf(token)}#${token}`;

/** The token a link carries, or null when it is not an invitation link or its path and fragment disagree. */
export const tokenOfLink = (link: string): Hex | null => {
  const m = /\/join\/([0-9a-f]{64})#([0-9a-f]{64})\s*$/u.exec(link.trim());
  if (m === null) return null;
  return invitationIdOf(m[2]!) === m[1] ? m[2]! : null;
};

/* ------------------------------------------------------------------ the offer */

/** The four kinds of invitation: an employee and a vendor are paid, a signer is seated, a super admin joins the
 * committee; the kind is the one thing the service is told, the offer itself stays sealed. */
export const INVITATION_KINDS = ['employee', 'vendor', 'signer', 'super-admin'] as const;
export type InvitationKind = (typeof INVITATION_KINDS)[number];

/** The kinds whose invitee hands over where they are paid, and is accepted on one route. */
export const PAYEE_KINDS: readonly InvitationKind[] = ['employee', 'vendor'];

/** An employee works full-time or part-time. A contractor is a vendor, never an employee. */
export const EMPLOYEE_CLASSIFICATIONS = ['full-time', 'part-time'] as const;
export type EmployeeClassification = (typeof EMPLOYEE_CLASSIFICATIONS)[number];

/** An employee's and a vendor's ids, drawn on the inviting device; the two lists never share an id. */
export const EMPLOYEE_ID = /^emp_[0-9a-f]{20}$/u;
export const VENDOR_ID = /^ven_[0-9a-f]{20}$/u;

export { isCalendarDate, isUtcMoment, utcMomentOf } from './calendar-days.js';

/** What an employee is offered: the person record, their pay, the start date and, for a fixed term, the end date;
 * an offer made before classification, end date and address existed carries none of them and still opens. */
export interface EmployeeOffer {
  readonly kind: 'employee';
  /** The id of the person record the invitation is for. */
  readonly person: string;
  readonly name: string;
  readonly title: string;
  readonly email: string | null;
  readonly asset: AssetId;
  readonly baseAmount: bigint;
  /** A calendar date, as year-month-day. */
  readonly startDate: string;
  /** For a fixed-term employee, the calendar date they end, on or after the start date. */
  readonly endDate?: string;
  readonly classification?: EmployeeClassification;
  /** The address the inviter typed, when the person was added by their address; what was typed, read in full when they claim it. */
  readonly address?: string;
}

/** What a vendor is offered: a place on the vendor list from a start date, and an end date for monthly payments that
 * stop; paid on the terms of their vendor entry, so no salary and no classification. */
export interface VendorOffer {
  readonly kind: 'vendor';
  /** The id of the vendor entry the invitation is for (`ven_` and twenty hex digits). */
  readonly person: string;
  readonly name: string;
  readonly email: string | null;
  readonly startDate: string;
  readonly endDate?: string;
  readonly address?: string;
}

/** What a super admin is offered: a key on the company's committee, approved by the super admins on the chain, so it
 * is opened but never accepted as a seat or as pay. */
export interface SuperAdminOffer {
  readonly kind: 'super-admin';
  readonly name: string;
  readonly address?: string;
}

/**
 * Why no seat makes or files a super admin's invitation: a super admin is a key on the committee, invited by the
 * super admins themselves under the committee's own rules, and that way of inviting is not built yet.
 */
export const SUPER_ADMIN_INVITED_BY_THE_COMMITTEE =
  "a super admin is invited by the company's super admins under the committee's own rules, " +
  "not by a signer's seat, and that way of inviting is not built yet";

/** Why a super admin's invitation is not accepted on the signers' or the payees' path. */
export const SUPER_ADMIN_JOINS_BY_THE_COMMITTEE =
  "a super admin joins under the committee's own rules: the company's super admins add " +
  'their key on the chain with their own proposal, approved at their own threshold, so this invitation is not accepted here and nothing was sent.';

/** What a signer is offered: a seat, with the secret their keys are proved by. */
export interface SignerOffer {
  readonly kind: 'signer';
  readonly name: string;
  readonly role: Role;
  /** The secret the invitee's device proves its new keys with (`seat-invite-proof.ts`). */
  readonly seat: { readonly nonce: Hex; readonly secret: Hex };
  /** Who the seat is for, as the seat that invited signed it; the joiner's device copies it into the seat request. */
  readonly invited: SignedSeatInvitation;
  /** Only on a seat offered by address: the typed address and the salt of the proposal raised to seat it, all the
   * invitee's wallet needs to take the seat; the inviting device keeps the link. */
  readonly byAddress?: { readonly address: string; readonly proposalSalt: Hex };
}

/** An invitation signed again, by a seat the chain holds now, for a seat the chain already holds: same person, name,
 * role and leaf, for a person whose inviter left; it offers no new seat, so it carries no secret. */
export interface ReissueOffer {
  readonly kind: 'reissue';
  readonly name: string;
  readonly role: Role;
  readonly invited: SignedSeatInvitation;
}

/** The seat that invited: its wallet key, the directory entry its wallet signed and its own seat's opening; nothing
 * of any other seat. */
export interface Inviter {
  readonly committeeKey: { readonly tag: string; readonly value: string };
  readonly statement: DirectoryEntryStatement;
  readonly opening: SeatOpening;
}

/** An invitation's offer, as its invitee reads it. */
export interface InvitationOffer {
  /** The company's id on this service. */
  readonly company: string;
  readonly companyName: string;
  readonly label: CompanyLabel;
  /** The company's account on the chain, as the inviter's entry binds it. */
  readonly account: AccountAddress;
  /** The key the invitee seals what they hand over to. */
  readonly inboxPublicKey: Hex;
  /** When the offer stops being answered, in milliseconds since 1970, signed with the rest: the invitee's device
   * refuses it after that, whatever the service says. */
  readonly expiresAt: number;
  /** When the inviting seat made the offer, as one UTC moment, signed with the rest so a timeline never rests on the
   * service's clock; an offer from before it carries none and still opens. */
  readonly madeAt?: string;
  readonly for: EmployeeOffer | VendorOffer | SignerOffer | SuperAdminOffer | ReissueOffer;
  readonly inviter: Inviter;
}

export interface SignedOffer {
  readonly offer: InvitationOffer;
  /** By the inviter's filing key, over the offer. */
  readonly signature: Hex;
}

const OFFER_DOMAIN = 'confidential-accounts/invitation-offer/v1';
const offerMessage = (offer: InvitationOffer): string => canonical({ domain: OFFER_DOMAIN, offer });

/** The offer, signed on the inviting device by the filing key its directory entry names. */
export const signOffer = (offer: InvitationOffer, signingSecret: Hex): SignedOffer => {
  if (signingPublicKeyOf(signingSecret) !== offer.inviter.statement.signingKey) {
    throw new Error(
      "this device's filing key is not the one its directory entry names, so the invitation was not made."
    );
  }
  return { offer, signature: sign(offerMessage(offer), signingSecret) };
};

/* The address a person was added by, carried as the inviter typed it, one unbroken string; the claiming device reads
 * it in full against the person's own wallet. */
const ADDRESS_TYPED = /^\S{1,512}$/u;

const addressRefusal = (address: unknown): string | null =>
  address === undefined || (typeof address === 'string' && ADDRESS_TYPED.test(address))
    ? null
    : 'the address it names is not one: enter the address the person gave you in full, or leave it out';

const datesRefusal = (startDate: unknown, endDate: unknown): string | null => {
  if (!isCalendarDate(startDate))
    return 'its start date is not a calendar date such as 2026-07-01: enter it as year, month and day';
  if (endDate === undefined) return null;
  if (!isCalendarDate(endDate))
    return 'its end date is not a calendar date such as 2026-07-01: enter it as year, month and day, or leave it out';
  return endDate < startDate
    ? 'its end date is before its start date: set an end date on or after the start date'
    : null;
};

const CONTRACTOR = 'a contractor is added as a vendor, not as an employee: invite them as a vendor';

/* What an offer offers, checked alike before signing and on opening; later fields are checked only when present,
 * so an older offer still opens. */
const whatIsOfferedRefusal = (o: InvitationOffer): string | null => {
  if ('madeAt' in o && !isUtcMoment(o.madeAt)) {
    return 'it says when it was made in a form that is not one UTC moment such as 2026-06-20T15:00:00Z: make the invitation again';
  }
  const f = o.for as InvitationOffer['for'] | undefined;
  const s = o.inviter.statement;
  switch (f?.kind) {
    case 'signer':
    case 'reissue': {
      if (f.kind === 'signer' && (!HEX64.test(String(f.seat?.nonce)) || !HEX64.test(String(f.seat?.secret)))) {
        return 'it offers a seat without the secret to prove one with';
      }
      /* Who the seat is for, signed by the same seat that signed the offer, for the same company, name and role. */
      const invited = seatInvitationRefusal(f.invited);
      if (invited !== null) return `it does not say who the seat is for (${invited})`;
      const t = f.invited.terms;
      if (f.invited.signedBy !== s.signingKey || t.company !== o.company || t.name !== f.name || t.role !== f.role) {
        return 'who the seat is for was not signed by the seat that invited, for this offer';
      }
      const byAddress = f.kind === 'signer' ? f.byAddress : undefined;
      if (byAddress !== undefined) {
        if (
          typeof byAddress !== 'object' ||
          byAddress === null ||
          Object.keys(byAddress).sort().join(',') !== 'address,proposalSalt' ||
          !HEX64.test(String(byAddress.proposalSalt)) ||
          addressRefusal(byAddress.address) !== null ||
          byAddress.address === undefined ||
          t.invite === undefined ||
          t.proposal === undefined
        ) {
          return "it offers a seat by address without the address, the proposal raised for it and the address's commitment";
        }
      }
      return null;
    }
    case 'employee': {
      if (typeof f.person !== 'string' || typeof f.baseAmount !== 'bigint')
        return "it does not name the employee's record and their pay";
      const c = (f as { classification?: unknown }).classification;
      if (typeof c === 'string' && c.trim().toLowerCase() === 'contractor') return CONTRACTOR;
      if (c !== undefined && !EMPLOYEE_CLASSIFICATIONS.some((k) => k === c)) {
        return 'it classifies the employee as something other than full-time or part-time: choose full-time or part-time';
      }
      return datesRefusal(f.startDate, f.endDate) ?? addressRefusal(f.address);
    }
    case 'vendor': {
      if ('baseAmount' in f || 'salary' in f || 'asset' in f) {
        return "a vendor's invitation carries no salary: a vendor is paid on the terms of their vendor entry, so leave the salary out, or invite them as an employee";
      }
      if ('classification' in f) {
        return "a vendor's invitation carries no full-time or part-time classification: that is an employee's, so leave it out, or invite them as an employee";
      }
      if (
        Object.keys(f).some((k) => !['kind', 'person', 'name', 'email', 'startDate', 'endDate', 'address'].includes(k))
      ) {
        return "it carries something a vendor's invitation does not: make the invitation again";
      }
      if (
        typeof f.person !== 'string' ||
        !VENDOR_ID.test(f.person) ||
        typeof f.name !== 'string' ||
        f.name === '' ||
        (f.email !== null && typeof f.email !== 'string')
      ) {
        return "it does not name the vendor entry, the vendor's name and their email: make the invitation again";
      }
      return datesRefusal(f.startDate, f.endDate) ?? addressRefusal(f.address);
    }
    case 'super-admin': {
      if (
        Object.keys(f).some((k) => !['kind', 'name', 'address'].includes(k)) ||
        typeof f.name !== 'string' ||
        f.name === ''
      ) {
        return 'it does not name the super admin it invites, and only that: make the invitation again';
      }
      return addressRefusal(f.address);
    }
    default:
      return 'it offers none of the four kinds of invitation (an employee, a vendor, a signer or a super admin): ask whoever invited you for a new invitation';
  }
};

/** Why an offer is not one its inviter signed, or null: signed by the filing key the inviter's entry names, that entry
 * signed for this company; whether the seat is on the account is the chain's to say. */
export const whyThisOfferIsNotSigned = (signed: SignedOffer): string | null => {
  const o = signed?.offer;
  if (typeof o !== 'object' || o === null || typeof signed.signature !== 'string' || !HEX128.test(signed.signature)) {
    return 'it is not a signed invitation';
  }
  if (
    readCompanyLabel(o.label) === null ||
    readAccountAddress(o.account) === null ||
    !HEX64.test(String(o.inboxPublicKey))
  ) {
    return "it does not name a company's label, account and key";
  }
  if (!Number.isSafeInteger(o.expiresAt) || o.expiresAt <= 0) return 'it does not say until when it may be answered';
  const s = o.inviter?.statement;
  if (typeof s !== 'object' || s === null || s.account !== o.account)
    return 'the seat that invited is not on the account it names';
  if (!directoryEntrySignedBy(o.label, o.account, o.inviter.committeeKey, s))
    return 'the seat that invited did not sign its entry for this company';
  if (seatOpeningRefusal(o.inviter.opening) !== null)
    return "the seat that invited did not hand over its own seat's opening";
  if (!verify(offerMessage(o), signed.signature, s.signingKey)) return 'the seat that invited did not sign this offer';
  return whatIsOfferedRefusal(o);
};

/** Why this device may not sign this offer as a new invitation, or null: checked as the invitee's device will, and a
 * new offer also names when it was made and, for an employee, full-time or part-time. */
export const whyThisOfferCannotBeMade = (o: InvitationOffer): string | null => {
  if (!isUtcMoment(o.madeAt)) return 'it does not say, as one UTC moment, when it was made';
  const c = o.for.kind === 'employee' ? (o.for as { classification?: unknown }).classification : null;
  if (typeof c === 'string' && c.trim().toLowerCase() === 'contractor') return CONTRACTOR;
  if (o.for.kind === 'employee' && c === undefined)
    return 'an employee is invited as full-time or part-time: choose one';
  if (o.for.kind === 'employee' && !EMPLOYEE_ID.test(String(o.for.person)))
    return "an employee's invitation names an employee's id, and this one does not: make it again";
  return whatIsOfferedRefusal(o);
};

/** Why an offer may no longer be answered at `now`, by the expiry its inviter signed, or null. */
export const offerExpiredRefusal = (offer: Pick<InvitationOffer, 'expiresAt'>, now: number): string | null =>
  now < offer.expiresAt
    ? null
    : `it has expired: the seat that invited signed it to be answered only until ${new Date(offer.expiresAt).toISOString()}`;

/** Thrown for a link that opens no offer, or one its inviter did not sign. */
export class InvitationNotOpened extends Error {
  readonly nothingWasSent = true as const;
  constructor(why: string) {
    super(`this invitation could not be opened: ${why}. Nothing was sent. Ask whoever invited you for a new link.`);
    this.name = 'InvitationNotOpened';
  }
}

/** The signed offer, sealed under the token's offer key. */
export const sealOffer = (signed: SignedOffer, token: Hex): Sealed => seal(canonical(signed), offerKeyOf(token));

/** The offer a link opens, checked as its inviter's, or `InvitationNotOpened`. */
export const openOffer = (sealed: Sealed, token: Hex): SignedOffer => {
  let signed: SignedOffer;
  try {
    signed = parseCanonical<SignedOffer>(unseal(sealed, offerKeyOf(token)));
  } catch {
    throw new InvitationNotOpened('the link does not open the offer it names');
  }
  const why = whyThisOfferIsNotSigned(signed);
  if (why !== null) throw new InvitationNotOpened(why);
  /* A link's seat is for the invitation the link names, and names no leaf: the joiner's device has not made one yet. */
  const f = signed.offer.for;
  if (
    f.kind === 'signer' &&
    (f.invited.terms.invitation !== invitationIdOf(token) || f.invited.terms.leaf !== undefined)
  ) {
    throw new InvitationNotOpened('who the seat is for was signed for another invitation than this link');
  }
  /* A re-issue is for a seat the chain already holds, so it names that seat's leaf, under the invitation the link names. */
  if (
    f.kind === 'reissue' &&
    (f.invited.terms.invitation !== invitationIdOf(token) || f.invited.terms.leaf === undefined)
  ) {
    throw new InvitationNotOpened(
      'the invitation it re-issues was signed for another invitation than this link, or for no seat'
    );
  }
  return signed;
};

/* ------------------------------------------------------------------ using it */

/** Why a stored invitation cannot be opened or accepted now, each a sentence its reader can act on. */
export const INVITATION_REFUSAL = {
  'not-found':
    'there is no invitation at this link. Check you have the whole link, or ask whoever invited you for a new one.',
  withdrawn:
    'this invitation has been withdrawn by the company that sent it, so there is no offer here any more. Nothing you do with this link can change anything. If you were expecting to join, ask whoever sent it to you.',
  expired:
    'this invitation has expired, so the offer it carried can no longer be opened or accepted. Nothing has been sent and nothing has changed. Ask whoever invited you to send a new invitation. The same link cannot be opened again.',
  used: 'this invitation has already been accepted, so it cannot be accepted again. If that was not you, tell whoever invited you now.',
  'not-accepted':
    'what was sent does not accept this invitation. Open the whole link again on the device you are joining from.'
} as const;
export type InvitationRefusal = keyof typeof INVITATION_REFUSAL;

/** Why `invite` cannot be opened or accepted at `now` as one of `kinds`, or null when it can. */
export const whyThisInvitationIsClosed = (
  invite: { kind: string; revokedAt?: string; acceptedAt?: string; expiresAt?: string } | null,
  kinds: readonly InvitationKind[],
  now: number
): InvitationRefusal | null => {
  if (invite === null || !kinds.some((k) => k === invite.kind)) return 'not-found';
  if (invite.revokedAt) return 'withdrawn';
  if (!invite.expiresAt || Date.parse(invite.expiresAt) <= now) return 'expired';
  if (invite.acceptedAt) return 'used';
  return null;
};

/** Whether `proof` accepts an invitation whose stored hash is `hash`. */
export const acceptsTheInvitation = (proof: unknown, hash: string | undefined): boolean =>
  typeof proof === 'string' && HEX64.test(proof) && typeof hash === 'string' && acceptanceHashOf(proof) === hash;

/* ------------------------------------------------------------------ one person, one seat request */

/** Whether `person` is already a member or named on a waiting seat request: the service's store refuses a second
 * acceptance by it; the directory and every approving device decide. */
export const alreadyOnTheCompany = (
  company: {
    readonly memberUserIds: readonly string[];
    readonly pendingSigners: readonly { readonly userId: string | null }[];
  },
  person: string
): boolean => company.memberUserIds.includes(person) || company.pendingSigners.some((p) => p.userId === person);

/* ------------------------------------------------------------------ withdrawing a waiting signer */

/** Somebody waiting for a seat, withdrawn: the company, the seat request and the invitation it answered, signed by a
 * seat's filing key (`signedBy`); whether that seat's role may withdraw is the signing device's to refuse. */
export interface WaitingSignerWithdrawal {
  readonly company: string;
  /** The seat request's id, as the service filed it. */
  readonly signerId: string;
  /** The invitation the request answered: its link reads as withdrawn from then on. */
  readonly invitation: Hex;
  /** The leaf the request is for: a request whose leaf the chain holds is never withdrawn. */
  readonly leaf: Hex;
  readonly signedBy: Hex;
  readonly signature: Hex;
}

const WITHDRAWAL_DOMAIN = 'confidential-accounts/waiting-signer-withdrawn/v1';
const SIGNER_ID = /^sgn_[A-Za-z0-9_-]{1,64}$/u;
const withdrawalMessage = (w: Pick<WaitingSignerWithdrawal, 'company' | 'signerId' | 'invitation' | 'leaf'>): string =>
  canonical({
    domain: WITHDRAWAL_DOMAIN,
    company: w.company,
    signerId: w.signerId,
    invitation: w.invitation.toLowerCase(),
    leaf: w.leaf.toLowerCase()
  });

/** A withdrawal of the seat request `signerId`, signed on a seat's device by its filing key. */
export const signWithdrawal = (
  terms: Pick<WaitingSignerWithdrawal, 'company' | 'signerId' | 'invitation' | 'leaf'>,
  signingSecret: Hex
): WaitingSignerWithdrawal => {
  const t = {
    company: terms.company,
    signerId: terms.signerId,
    invitation: terms.invitation.toLowerCase() as Hex,
    leaf: terms.leaf.toLowerCase() as Hex
  };
  return { ...t, signedBy: signingPublicKeyOf(signingSecret), signature: sign(withdrawalMessage(t), signingSecret) };
};

/** Why this is not a withdrawal of a seat request of `company` signed by the filing key it names, or null. */
export const withdrawalRefusal = (x: unknown, company: string): string | null => {
  if (
    typeof x !== 'object' ||
    x === null ||
    Object.keys(x).sort().join(',') !== 'company,invitation,leaf,signature,signedBy,signerId'
  ) {
    return 'it is not a signed withdrawal';
  }
  const w = x as Partial<WaitingSignerWithdrawal>;
  if (w.company !== company) return 'it is for another company';
  if (
    typeof w.signerId !== 'string' ||
    !SIGNER_ID.test(w.signerId) ||
    !HEX64.test(String(w.invitation)) ||
    !HEX64.test(String(w.leaf))
  ) {
    return 'it does not name a seat request, the invitation it answered and the leaf it is for';
  }
  if (!HEX64.test(String(w.signedBy)) || !HEX128.test(String(w.signature))) return 'it is not signed by a filing key';
  return verify(
    withdrawalMessage({ company, signerId: w.signerId, invitation: String(w.invitation), leaf: String(w.leaf) }),
    w.signature!,
    w.signedBy!
  )
    ? null
    : 'the key it names did not sign it';
};

/* An invitation as the inviting device files it is kept in its own file. */
export {
  type InvitationFiling,
  signInvitationFiling,
  verifiedInvitationFiler,
  whyThisIsNotAnInvitation
} from './invitation-filing.js';

/* A seat invitation is kept in its own file. */
export {
  approvedInvitationOf,
  approvedInvitationRefusal,
  invitationProposalSalt,
  invitationThresholdRefusal,
  type NotApproved,
  type ProposalIdentityOf,
  proposalItsSaltMakes,
  proposalsTheirSaltsMake,
  replacedBy,
  type SeatByAddressChange,
  seatByAddressChangeOf,
  type SeatInvitationAddress,
  seatInvitationMessage,
  seatInvitationRefusal,
  type SeatInvitationTerms,
  type SignedSeatInvitation,
  signSeatInvitation,
  thresholdTheInvitationSets
} from './seat-invitation.js';
