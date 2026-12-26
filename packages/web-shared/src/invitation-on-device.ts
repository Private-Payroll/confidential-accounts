/** Inviting somebody, and re-issuing an invitation, on the inviting person's own device.
 * Taking one is in `invitation-taken-on-device.ts`. */
import { sealingWith } from 'vaults-core/core/company-key.js';
import { type Hex } from 'vaults-core/core/crypto.js';
import {
  invitationIdOf,
  type InvitationKind,
  invitationLink,
  newInvitationToken,
  seatInvitationRefusal,
  signSeatInvitation,
  SUPER_ADMIN_INVITED_BY_THE_COMMITTEE
} from 'vaults-core/core/invitation.js';

import { filePayeeInvitation, fileVendorInvitation, type VendorByAddressDoors } from './invitation-payee-filed.js';
import {
  InvitationNotMade,
  type InviteOptions,
  type InviteSpecs,
  type InvitingCompany,
  type InvitingSeat,
  type MadeInvitation,
  refuseASeatThatMayNotInvite,
  refuseVaultsBeyondTheSeat,
  type Reissued,
  replacedFor,
  SeatMayNotInvite
} from './invitation-refusals.js';
import { filed } from './invitation-sealed-here.js';
import { fileSignerByAddress, fileSignerInvitation, type SignerByAddressDoors } from './invitation-signer-filed.js';
import { type CompanyWrites } from './records-source.js';

interface Ask<K extends InvitationKind> {
  readonly company: InvitingCompany;
  readonly seat: InvitingSeat;
  readonly spec: InviteSpecs[K];
  readonly origin: string;
  readonly writes: CompanyWrites;
  readonly byAddress: VendorByAddressDoors | SignerByAddressDoors | undefined;
  readonly opts: InviteOptions;
}

const isVendorDoors = (d: Ask<'vendor'>['byAddress']): d is VendorByAddressDoors => d !== undefined && 'vendors' in d;
const isSignerDoors = (d: Ask<'signer'>['byAddress']): d is SignerByAddressDoors => d !== undefined && 'raise' in d;

const MAKERS: { readonly [K in InvitationKind]: (ask: Ask<K>) => Promise<MadeInvitation> } = {
  employee: async ({ company, seat, spec, origin, writes, opts }) => {
    const made = await filePayeeInvitation(company, seat, spec, writes, opts.token);
    return { link: invitationLink(origin, made.token), id: made.id, person: made.person };
  },
  vendor: async ({ company, seat, spec, origin, writes, byAddress, opts }) => {
    const doors = isVendorDoors(byAddress) ? byAddress : undefined;
    const made = await fileVendorInvitation(company, seat, spec, writes, doors, opts.token);
    return { link: invitationLink(origin, made.token), id: made.id, person: made.person };
  },
  signer: async ({ company, seat, spec, origin, writes, byAddress, opts }) => {
    const { address } = spec;
    if (address !== undefined) {
      if (!isSignerDoors(byAddress))
        throw new InvitationNotMade('this page cannot raise a seat offered by address: reload the page');
      return fileSignerByAddress(company, seat, { ...spec, address }, origin, writes, byAddress, opts);
    }
    const made = await fileSignerInvitation(company, seat, spec, writes, undefined, opts.token);
    return { link: invitationLink(origin, made.token), id: made.id };
  },
  'super-admin': async () => {
    throw new InvitationNotMade(SUPER_ADMIN_INVITED_BY_THE_COMMITTEE);
  }
};

/** Invites an employee, a vendor or a signer from this device; `opts` carries the caller's token or a kept attempt.
 * Refuses, before anything is sent, a seat that may not invite, a super admin and what the invitee's device would refuse. */
export async function inviteHere<K extends InvitationKind>(
  company: InvitingCompany,
  seat: InvitingSeat,
  kind: K,
  spec: InviteSpecs[K],
  origin: string,
  writes: CompanyWrites,
  byAddress?: K extends 'vendor' ? VendorByAddressDoors : SignerByAddressDoors,
  opts: InviteOptions = {}
): Promise<MadeInvitation> {
  if (opts.resume !== undefined && (kind !== 'signer' || spec.address === undefined)) {
    throw new InvitationNotMade(
      'only a seat offered by address is taken up again from the invitation this device kept'
    );
  }
  if (!Object.hasOwn(MAKERS, kind)) {
    throw new InvitationNotMade(
      'it is none of the four kinds of invitation (an employee, a vendor, a signer or a super admin): choose one'
    );
  }
  return MAKERS[kind]({ company, seat, spec, origin, writes, byAddress, opts });
}

/** Signs a seated person's invitation again, every approved term kept, with this seat as their inviter.
 * Returns the link and the name the invitation itself carries, which is the one to show beside it. */
export async function reissueInvitationHere(
  company: InvitingCompany,
  seat: InvitingSeat,
  reissued: Reissued,
  origin: string,
  writes: CompanyWrites,
  own: { readonly token?: Hex } = {}
): Promise<MadeInvitation & { readonly name: string }> {
  refuseASeatThatMayNotInvite(seat);
  if (!reissued.onTheChain.some((x) => x.toLowerCase() === seat.statement.seat.toLowerCase())) {
    throw new SeatMayNotInvite(
      "Your seat is not one the company's account holds now, so the person's wallet would not take you as " +
        'their inviter. Send it again from the device of a signer whose seat the account holds.'
    );
  }
  const original = replacedFor(reissued.proposals, company.id, company.viewingKey, reissued.leaf);
  const t = original?.terms;
  if (
    original === null ||
    t === undefined ||
    seatInvitationRefusal(original) !== null ||
    t.company !== company.id ||
    t.leaf?.toLowerCase() !== reissued.leaf.toLowerCase()
  ) {
    throw new SeatMayNotInvite(
      'The proposal that seated this person does not carry an invitation a signer made for them, so it cannot be sent again. Invite them again.'
    );
  }
  const leaf = t.leaf;
  if (!reissued.onTheChain.some((x) => x.toLowerCase() === leaf.toLowerCase())) {
    throw new SeatMayNotInvite(
      "The seat that invitation names is not one the company's account holds now, so it is not re-issued: " +
        'somebody waiting for a seat is withdrawn and invited again instead.'
    );
  }
  refuseVaultsBeyondTheSeat(seat, t.vaults);
  const sealing = sealingWith(company.viewingKey, company.keyEpoch);
  const token = own.token ?? newInvitationToken();
  /*
   * Every term the signers approved - the person, name, role, vaults, seat, address and proposal - and the invitation
   * it replaces, for every member's device to hold it to: only the invitation's id is new.
   */
  const { replaces: _none, ...approved } = t;
  const invited = signSeatInvitation(
    {
      ...approved,
      invitation: invitationIdOf(token),
      replaces: { invitation: t.invitation, signedBy: original.signedBy, signature: original.signature }
    },
    seat.signingSecret
  );
  const invitation = await filed(
    company,
    seat,
    'signer',
    { kind: 'reissue', name: t.name, role: t.role, invited },
    sealing,
    token,
    writes
  );
  return { link: invitationLink(origin, token), id: invitation.id, name: t.name };
}

/** Withdrawing somebody waiting for a seat is kept in its own file. */
export { withdrawWaitingSignerHere } from './waiting-signer-withdrawn.js';
