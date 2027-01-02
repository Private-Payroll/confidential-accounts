/*
 * A seat invitation: who a seat is for, as the seat that invited them signed it; the salt of the proposal raised for
 * that seat; and the one rule by which a signer is seated.
 */
import { sha256 } from '@noble/hashes/sha2.js';

import { canonical, type Hex, HEX64, HEX128, sign, signingPublicKeyOf, toHex, utf8, verify } from './crypto.js';
import { NothingWasSent } from './nothing-was-sent.js';
import { isReaderRole, isRole, type Role } from './roles.js';
import { seatScopeRefusal, vaultsRefusal } from './seat-rights.js';
import { messageOf } from './what-was-thrown.js';

/**
 * Who a seat is for, as the seat that invited signed it. The payload every signer approves is made from these terms and
 * from nothing else the raiser says, and only a seat's filing key can sign them.
 */
export interface SeatInvitationTerms {
  /** The company's id on this service. */
  readonly company: string;
  /** The invitation's id: its name in its link's path and in the service's table. */
  readonly invitation: Hex;
  /** The sign-in of the person invited. */
  readonly person: string;
  readonly name: string;
  readonly role: Role;
  /**
   * The vaults the seat's rights name, at most four; absent, the seat's rights cover every vault. The seat's scope is
   * its role's rights on these (`scopeOfRole`), which the approvers agree to through the proposal's salt.
   */
  readonly vaults?: readonly Hex[];
  /**
   * The leaf of the seat. A seat added from a code has it in the code. For a person who joined by a link, the seat that
   * raises the proposal names it when it signs the invitation again. Absent on an invitation by address.
   */
  readonly leaf?: Hex;
  /**
   * On an invitation by address, and on one signed again to raise the seat of a person who joined by a link or code:
   * the hiding commitment to the address, its salt and the seat's rights, all hex. The payload is made from these.
   */
  readonly invite?: SeatInvitationAddress;
  /**
   * Only beside `invite`: the proposal raised to seat the address. Its salt is `invitationProposalSalt`, which binds
   * the seat taken with `seatInvited` to this invitation.
   */
  readonly proposal?: Hex;
  /**
   * Only on a re-issue: the invitation it replaces, by id and signature. It verifies only when every other term is
   * exactly the one that seat was proposed with (`replacedBy`).
   */
  readonly replaces?: { readonly invitation: Hex; readonly signedBy: Hex; readonly signature: Hex };
}

/** The address a seat is invited at, as the inviting seat signs it. */
export interface SeatInvitationAddress {
  readonly address: Hex;
  readonly salt: Hex;
  readonly scope: Hex;
  /** The approvals the account needs once the seat is taken, as digits; left out, the threshold in force is kept.
   * The payload binds it, so the seat is taken with exactly the threshold approved. */
  readonly threshold?: string;
}

/** The largest threshold the account stores (`Uint<64>`). */
export const MOST_A_THRESHOLD_CAN_BE = 2n ** 64n - 1n;
const THRESHOLD_DIGITS = /^[1-9][0-9]{0,19}$/u;

/** Why `x` is not a threshold an invitation can set (a whole number from one to the largest the account stores), or null. */
export const invitationThresholdRefusal = (x: unknown): string | null =>
  typeof x === 'string' && THRESHOLD_DIGITS.test(x) && BigInt(x) <= MOST_A_THRESHOLD_CAN_BE
    ? null
    : 'the approvals it sets once the seat is taken are not a whole number of at least one';

/** The threshold an invitation by address sets once its seat is taken, as the digits the proposal binds: '0' keeps the one in force. */
export const thresholdTheInvitationSets = (invite: Pick<SeatInvitationAddress, 'threshold'> | undefined): string =>
  invite?.threshold ?? '0';

/** A seat invitation, signed by the filing key of the seat that invited (`signedBy`). */
export interface SignedSeatInvitation {
  readonly terms: SeatInvitationTerms;
  readonly signedBy: Hex;
  readonly signature: Hex;
}

const SEAT_INVITATION_DOMAIN = 'confidential-accounts/seat-invitation/v1';
const PERSON = /^[A-Za-z0-9_-]{1,64}$/u;
export const seatInvitationMessage = (terms: SeatInvitationTerms): string =>
  canonical({ domain: SEAT_INVITATION_DOMAIN, terms });

/** The terms as a signature covers them: every hex value in lower case, and no field that is not a known term. */
const termsAsSigned = (terms: SeatInvitationTerms): SeatInvitationTerms => ({
  company: terms.company,
  invitation: terms.invitation.toLowerCase() as Hex,
  person: terms.person,
  name: terms.name,
  role: terms.role,
  ...(terms.vaults === undefined ? {} : { vaults: terms.vaults.map((v) => v.toLowerCase() as Hex) }),
  ...(terms.leaf === undefined ? {} : { leaf: terms.leaf.toLowerCase() as Hex }),
  ...(terms.invite === undefined
    ? {}
    : {
        invite: {
          address: terms.invite.address.toLowerCase() as Hex,
          salt: terms.invite.salt.toLowerCase() as Hex,
          scope: terms.invite.scope.toLowerCase() as Hex,
          ...(terms.invite.threshold === undefined ? {} : { threshold: terms.invite.threshold })
        }
      }),
  ...(terms.proposal === undefined ? {} : { proposal: terms.proposal.toLowerCase() as Hex }),
  ...(terms.replaces === undefined
    ? {}
    : {
        replaces: {
          invitation: terms.replaces.invitation.toLowerCase() as Hex,
          signedBy: terms.replaces.signedBy.toLowerCase() as Hex,
          signature: terms.replaces.signature.toLowerCase() as Hex
        }
      })
});

const seatInvitationTermsRefusal = (t: Partial<SeatInvitationTerms> | null | undefined): string | null => {
  if (typeof t !== 'object' || t === null) return 'it names nobody';
  /* An invitation by address carries one more field beside any of the shapes signed before it. */
  const keys = Object.keys(t)
    .filter((k) => k !== 'invite' && k !== 'proposal' && k !== 'vaults')
    .sort()
    .join(',');
  if ('proposal' in t && (!('invite' in t) || !HEX64.test(String(t.proposal))))
    return 'the proposal it names is not one raised to seat the address it invites';
  if (
    keys !== 'company,invitation,name,person,role' &&
    keys !== 'company,invitation,leaf,name,person,role' &&
    keys !== 'company,invitation,leaf,name,person,replaces,role'
  ) {
    return 'it carries something a seat invitation does not';
  }
  if ('invite' in t) {
    const a = t.invite as Partial<SeatInvitationAddress> | null | undefined;
    const named = typeof a === 'object' && a !== null ? Object.keys(a).sort().join(',') : '';
    if (
      typeof a !== 'object' ||
      a === null ||
      (named !== 'address,salt,scope' && named !== 'address,salt,scope,threshold') ||
      !HEX64.test(String(a.address)) ||
      !HEX64.test(String(a.salt)) ||
      !HEX64.test(String(a.scope))
    ) {
      return 'the address, salt or rights it names for the person are missing or not in the form a seat invitation needs';
    }
    /* A threshold it names is one the account can set; '0' is never written, since leaving it out keeps the one in force. */
    if ('threshold' in a) {
      const why = invitationThresholdRefusal(a.threshold);
      if (why !== null) return why;
    }
  }
  if (t.replaces !== undefined) {
    const r = t.replaces as Partial<NonNullable<SeatInvitationTerms['replaces']>> | null;
    if (
      typeof r !== 'object' ||
      r === null ||
      Object.keys(r).sort().join(',') !== 'invitation,signature,signedBy' ||
      !HEX64.test(String(r.invitation)) ||
      !HEX64.test(String(r.signedBy)) ||
      !HEX128.test(String(r.signature))
    ) {
      return 'the invitation it replaces is not named by its id and signature';
    }
  }
  if (
    typeof t.company !== 'string' ||
    t.company === '' ||
    typeof t.name !== 'string' ||
    typeof t.role !== 'string' ||
    String(t.role) === ''
  ) {
    return 'it does not name the company, the name and the role';
  }
  if (!isRole(t.role)) return 'the role it names is not one a seat of a company can hold';
  if (typeof t.person !== 'string' || !PERSON.test(t.person))
    return 'it does not name the sign-in of the person invited';
  if (!HEX64.test(String(t.invitation))) return 'it does not name its invitation';
  if (t.leaf !== undefined && !HEX64.test(String(t.leaf)))
    return 'the seat it names is not written in the form a seat has';
  if (isReaderRole(t.role)) return seatScopeRefusal(t.role, undefined, '');
  const vaults = vaultsRefusal(t.vaults);
  if (vaults !== null) return vaults;
  return t.invite === undefined ? null : seatScopeRefusal(t.role, t.vaults, String(t.invite.scope));
};

/**
 * Why this is not a seat invitation signed by the filing key it names, or null when it is. Whether that key belongs to
 * a believed seat is for the reader to check in its own directory.
 */
export const seatInvitationRefusal = (x: unknown): string | null => {
  if (typeof x !== 'object' || x === null || Object.keys(x).sort().join(',') !== 'signature,signedBy,terms')
    return 'it is not a signed seat invitation';
  const s = x as Partial<SignedSeatInvitation>;
  const why = seatInvitationTermsRefusal(s.terms);
  if (why !== null) return why;
  if (!HEX64.test(String(s.signedBy)) || !HEX128.test(String(s.signature))) return 'it is not signed by a filing key';
  return verify(seatInvitationMessage(s.terms!), s.signature!, s.signedBy!) ? null : 'the key it names did not sign it';
};

/**
 * The invitation a re-issue replaces, as its seat signed it, or null. The reader checks whether it verifies and whether
 * a seat of the company signed it.
 */
export const replacedBy = (reissue: SignedSeatInvitation): SignedSeatInvitation | null => {
  const r = reissue.terms.replaces;
  if (r === undefined) return null;
  const { replaces: _replaced, ...terms } = reissue.terms;
  return { terms: { ...terms, invitation: r.invitation }, signedBy: r.signedBy, signature: r.signature };
};

/** A seat invitation, signed on the inviting device by the filing key its directory entry names. */
export const signSeatInvitation = (terms: SeatInvitationTerms, signingSecret: Hex): SignedSeatInvitation => {
  const t = termsAsSigned(terms);
  const why = seatInvitationTermsRefusal(t);
  if (why !== null)
    throw new NothingWasSent(
      `that is not a seat invitation this device can sign, so the invitation was not made: ${why}. Nothing was sent. Invite the person again; if it happens again, tell the company's other signers.`
    );
  return {
    terms: t,
    signedBy: signingPublicKeyOf(signingSecret),
    signature: sign(seatInvitationMessage(t), signingSecret)
  };
};

const PROPOSAL_SALT_DOMAIN = 'confidential-accounts/seat-invitation-proposal-salt/v1';

/**
 * The salt of the proposal raised to seat an invited signer: the digest of the invitation's terms (all but `proposal`)
 * and of its filing key. The proposal therefore commits to the whole invitation, and no other invitation can name it.
 */
export const invitationProposalSalt = (invited: Pick<SignedSeatInvitation, 'terms' | 'signedBy'>): Hex => {
  const { proposal: _named, ...terms } = termsAsSigned(invited.terms);
  return toHex(
    sha256(utf8(canonical({ domain: PROPOSAL_SALT_DOMAIN, terms, signedBy: invited.signedBy.toLowerCase() })))
  );
};

/** The change a proposal to seat an address makes on the account: the address's commitment, its rights and any threshold it sets. */
export interface SeatByAddressChange {
  readonly kind: 'add-signer';
  readonly address: string;
  readonly scope: string;
  readonly threshold?: string;
}

/** The change an invitation by address asks the account to make, as its proposal binds it. */
export const seatByAddressChangeOf = (invite: SeatInvitationAddress): SeatByAddressChange => ({
  kind: 'add-signer',
  address: invite.address.toLowerCase(),
  scope: invite.scope.toLowerCase(),
  ...(invite.threshold === undefined ? {} : { threshold: invite.threshold })
});

/** A proposal's identity on the chain, from its change and its salt, as the account's own functions make it on this device. */
export type ProposalIdentityOf = (change: SeatByAddressChange, salt: string) => Promise<{ readonly chainId: string }>;

/** The invitation a seat was approved under: for a re-issue, the one it replaces (`replacedBy`); otherwise the invitation itself. */
export const approvedInvitationOf = (invited: SignedSeatInvitation): SignedSeatInvitation =>
  replacedBy(invited) ?? invited;

/** Why a signer invitation is not the one its approvers agreed to (`approvedInvitationRefusal`). */
export type NotApproved = 'not-raised' | 'not-its-salt' | 'not-its-proposal' | 'another-leaf';

/**
 * Why a signer is not seated under `invited`, or null: checks the address and proposal it names, the proposal its own
 * salt makes, and the leaf the chain shows was taken. Every device that raises, approves or admits runs this.
 */
export const approvedInvitationRefusal = (
  invited: SignedSeatInvitation,
  made: { readonly chainId: string | null; readonly salt?: string } | null,
  seat?: { readonly leaf: string; readonly took: string | null }
): NotApproved | null => {
  const t = invited.terms;
  if (t.invite === undefined || t.proposal === undefined) return 'not-raised';
  if (made !== null) {
    if (made.salt !== undefined && String(made.salt).toLowerCase() !== invitationProposalSalt(invited))
      return 'not-its-salt';
    if (made.chainId === null || String(made.chainId).toLowerCase() !== t.proposal.toLowerCase())
      return 'not-its-proposal';
  }
  if (seat === undefined) return null;
  const took = seat.took === null ? null : seat.took.toLowerCase();
  return took === null || took !== seat.leaf.toLowerCase() || (t.leaf !== undefined && t.leaf.toLowerCase() !== took)
    ? 'another-leaf'
    : null;
};

/** The proposal a signer invitation's own salt makes, worked out with `identity`; null for one naming no address. */
export const proposalItsSaltMakes = async (
  invited: SignedSeatInvitation,
  identity: ProposalIdentityOf
): Promise<string | null> => {
  const t = invited.terms;
  if (t.invite === undefined) return null;
  return String(
    (await identity(seatByAddressChangeOf(t.invite), invitationProposalSalt(invited))).chainId
  ).toLowerCase();
};

/**
 * The proposal each signer invitation's salt makes, worked out in advance so it is read without waiting. Null for an
 * invitation not asked about or whose signature does not hold. A failure to work one out is thrown.
 */
export const proposalsTheirSaltsMake = async (
  invitations: readonly SignedSeatInvitation[],
  identity: ProposalIdentityOf | undefined
): Promise<(invited: SignedSeatInvitation) => string | null> => {
  const keyOf = (i: SignedSeatInvitation): string =>
    canonical({ terms: i.terms, signedBy: String(i.signedBy).toLowerCase() });
  const asked = [
    ...new Map(invitations.filter((i) => seatInvitationRefusal(i) === null).map((i) => [keyOf(i), i])).values()
  ];
  const made = new Map<string, string | null>();
  if (identity !== undefined && asked.length > 0) {
    const ids = await Promise.all(asked.map((i) => proposalItsSaltMakes(i, identity))).catch((e: unknown) => {
      throw new Error(
        `the proposal a signer invitation names could not be worked out on this device (${messageOf(e)}), ` +
          'so no seat taken on one is believed. Reload the page',
        { cause: e }
      );
    });
    asked.forEach((i, n) => made.set(keyOf(i), ids[n] ?? null));
  }
  return (invited) => made.get(keyOf(invited)) ?? null;
};
