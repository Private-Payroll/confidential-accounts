/** Making and filing a signer's invitation, for a link or for an address raised on the chain first. */
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';
import { sealingWith } from 'vaults-core/core/company-key.js';
import { type Hex, randomBytes, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import {
  invitationIdOf,
  invitationLink,
  type InvitationOffer,
  invitationProposalSalt,
  invitationThresholdRefusal,
  type Inviter,
  offerExpiredRefusal,
  type ProposalIdentityOf,
  seatByAddressChangeOf,
  type SeatInvitationAddress,
  type SignedSeatInvitation,
  signOffer,
  signSeatInvitation,
  whyThisOfferCannotBeMade
} from 'vaults-core/core/invitation.js';
import { isSignerRole } from 'vaults-core/core/roles.js';
import { inboxPublicKey as inboxOf } from 'vaults-core/core/sealed-records.js';
import { invitationSecret, newSeatInvitation, type SeatInvitation } from 'vaults-core/core/seat-invite-proof.js';
import { scopeOfRole, seatScopeRefusal, vaultsRefusal } from 'vaults-core/core/seat-rights.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type NetworkName } from 'vaults-core/midnight/network.js';

import { firstAskRefusal } from './invitation-asked-again.js';
import {
  InvitationNotMade,
  type InviteOptions,
  type InvitingCompany,
  type InvitingSeat,
  type KeptSeatInvitation,
  type MadeInvitation,
  refuseASeatThatMayNotInvite,
  refuseVaultsBeyondTheSeat,
  type Sealing,
  type SignerSpec
} from './invitation-refusals.js';
import { filed, offered, tokenFor } from './invitation-sealed-here.js';
import { type CompanyWrites } from './records-source.js';

/** What raising a seat offered by address needs: the network, the commitments, the checks, the keeping and the raise.
 * `held` says why an address's wallet may not be invited again, and null when it may. */
export interface SignerByAddressDoors {
  readonly keep: (kept: KeptSeatInvitation) => Promise<void>;
  readonly network: NetworkName;
  readonly commitments: { inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex };
  readonly held: (coinPublicKey: Hex, except?: string) => Promise<string | null>;
  readonly identity: ProposalIdentityOf;
  readonly raise: (input: {
    readonly invited: SignedSeatInvitation;
    readonly proposalSalt: string;
    readonly name: string;
    readonly inviter: Inviter;
    readonly coinPublicKey: Hex;
  }) => Promise<unknown>;
}

/** A raised seat whose offer could not be filed: the link still reaches the person. */
export class InvitationRaisedNotFiled extends Error {
  constructor(
    readonly link: string,
    why: string
  ) {
    super(
      `the proposal to seat this address was raised, and the invitation was not filed: ${why}. Give the person this link yourself: it is the only copy.`
    );
    this.name = 'InvitationRaisedNotFiled';
  }
}

/** A signer's invitation made and filed; the token and the seat's secret stay on this device.
 * Who it is for is signed by this seat and sealed in the offer; `leaf` is the one a pasted code carries. */
export async function fileSignerInvitation(
  company: InvitingCompany,
  seat: InvitingSeat,
  signer: SignerSpec,
  writes: CompanyWrites,
  leaf?: Hex,
  given?: Hex
): Promise<{ token: Hex; id: Hex; proved: SeatInvitation; invited: SignedSeatInvitation; sealing: Sealing }> {
  refuseASeatThatMayNotInvite(seat);
  refuseVaultsBeyondTheSeat(seat, signer.vaults);
  const sealing = sealingWith(company.viewingKey, company.keyEpoch);
  const token = tokenFor(given);
  const proved = newSeatInvitation(sealing.key, company.id, signer.name, signer.role, invitationIdOf(token));
  const invited = signSeatInvitation(
    {
      company: company.id,
      invitation: invitationIdOf(token),
      person: signer.person,
      name: signer.name,
      role: signer.role,
      ...(signer.vaults === undefined ? {} : { vaults: signer.vaults }),
      ...(leaf === undefined ? {} : { leaf })
    },
    seat.signingSecret
  );
  const invitation = await filed(
    company,
    seat,
    'signer',
    {
      kind: 'signer',
      name: signer.name,
      role: signer.role,
      seat: { nonce: proved.nonce, secret: proved.secret },
      invited
    },
    sealing,
    token,
    writes
  );
  return { token, id: invitation.id, proved, invited, sealing };
}

/** The scope a seat offered at this role on these vaults commits to; refused for a role no signer holds. */
const rightsScopeOffered = (signer: Pick<SignerSpec, 'role' | 'vaults'>): Hex => {
  if (!isSignerRole(signer.role))
    throw new InvitationNotMade(seatScopeRefusal(signer.role, signer.vaults, '') ?? 'that role holds no seat');
  const why = vaultsRefusal(signer.vaults);
  if (why !== null) throw new InvitationNotMade(why);
  return scopeOfRole(signer.role, signer.vaults);
};

/** The coin key of a private address typed, refused when it is not one on this network. */
const coinKeyOf = (address: string, network: NetworkName): Hex => {
  try {
    return String(checkShieldedAddress(address, network).coinPublicKey).toLowerCase();
  } catch (e) {
    throw new InvitationNotMade(`the address is not a private address on this network (${messageOf(e)})`);
  }
};

/** The kept invitation, only when it is this company's, this link's and address's, the same ask and unexpired. */
function keptSeatToTakeUp(
  company: InvitingCompany,
  signer: SignerSpec & { readonly address: string },
  opts: InviteOptions
) {
  const kept = opts.resume!;
  const offer = kept.offer.offer;
  const forWhom = offer.for;
  if (
    kept.company !== company.id ||
    offer.company !== company.id ||
    kept.id !== invitationIdOf(kept.token) ||
    (opts.token !== undefined && opts.token !== kept.token)
  ) {
    throw new InvitationNotMade('the invitation kept on this device to take up again is not this one');
  }
  if (
    forWhom.kind !== 'signer' ||
    forWhom.byAddress === undefined ||
    forWhom.invited.terms.invite === undefined ||
    forWhom.invited.terms.proposal === undefined ||
    forWhom.byAddress.address.toLowerCase() !== signer.address.toLowerCase()
  ) {
    throw new InvitationNotMade(
      'the invitation kept on this device to take up again is not a seat offered at this address'
    );
  }
  const differs = firstAskRefusal(forWhom, 'signer', signer);
  if (differs !== null) throw new InvitationNotMade(differs);
  if (offerExpiredRefusal(offer, Date.now()) !== null) {
    throw new InvitationNotMade(
      'the invitation kept on this device has expired, so its proposal is not raised again: withdraw it if ' +
        'its proposal is still open, and invite the person again'
    );
  }
  const { proposal } = forWhom.invited.terms;
  return { kept, offer, forWhom, byAddress: forWhom.byAddress, proposal };
}

/**
 * Takes up a kept invitation again: raises and files it, and signs it anew when the company's key has changed since.
 */
async function resumeSignerByAddress(
  company: InvitingCompany,
  seat: InvitingSeat,
  signer: SignerSpec & { readonly address: string },
  coinPublicKey: Hex,
  writes: CompanyWrites,
  doors: SignerByAddressDoors,
  opts: InviteOptions
): Promise<MadeInvitation> {
  const { kept, offer, forWhom, byAddress, proposal } = keptSeatToTakeUp(company, signer, opts);
  const held = await doors.held(coinPublicKey, proposal);
  if (held !== null) throw new InvitationNotMade(held);
  const sealing = sealingWith(company.viewingKey, company.keyEpoch);
  const inbox = inboxOf(sealing.key, company.id);
  const secret = invitationSecret(
    sealing.key,
    company.id,
    forWhom.seat.nonce,
    forWhom.name,
    forWhom.role,
    invitationIdOf(kept.token)
  );
  let resumed = kept;
  if (offer.inboxPublicKey !== inbox || forWhom.seat.secret !== secret) {
    resumed = {
      ...kept,
      offer: signOffer(
        { ...offer, inboxPublicKey: inbox, for: { ...forWhom, seat: { nonce: forWhom.seat.nonce, secret } } },
        seat.signingSecret
      )
    };
    await doors.keep(resumed);
  }
  await doors.raise({
    invited: forWhom.invited,
    proposalSalt: byAddress.proposalSalt,
    name: forWhom.name,
    inviter: offer.inviter,
    coinPublicKey
  });
  try {
    const invitation = await filed(
      company,
      seat,
      'signer',
      forWhom,
      sealing,
      kept.token,
      writes,
      undefined,
      undefined,
      resumed.offer
    );
    return { link: kept.link, id: invitation.id };
  } catch (e) {
    throw new InvitationRaisedNotFiled(kept.link, messageOf(e));
  }
}

/**
 * Invites a signer by a typed address: the invitation is kept first, then raised on the chain, and only then filed. It
 * names the address's commitment, the rights and the proposal, so the invitee's own wallet takes the seat.
 */
export async function fileSignerByAddress(
  company: InvitingCompany,
  seat: InvitingSeat,
  signer: SignerSpec & { readonly address: string },
  origin: string,
  writes: CompanyWrites,
  doors: SignerByAddressDoors,
  opts: InviteOptions = {}
): Promise<MadeInvitation> {
  refuseASeatThatMayNotInvite(seat);
  const coinPublicKey = coinKeyOf(signer.address, doors.network);
  if (opts.resume !== undefined)
    return resumeSignerByAddress(company, seat, signer, coinPublicKey, writes, doors, opts);
  const held = await doors.held(coinPublicKey);
  if (held !== null) throw new InvitationNotMade(held);
  const addressSalt = toHex(randomBytes(32));
  const scope = rightsScopeOffered(signer);
  const threshold = signer.threshold;
  if (threshold !== undefined && invitationThresholdRefusal(threshold) !== null) {
    throw new InvitationNotMade(
      'the approvals needed once the seat is taken must be a whole number of at least one: leave it out to keep the number in force'
    );
  }
  const invite: SeatInvitationAddress = {
    address: doors.commitments.inviteAddressOf(coinPublicKey, addressSalt).toLowerCase() as Hex,
    salt: addressSalt,
    scope,
    ...(threshold === undefined ? {} : { threshold })
  };
  const token = tokenFor(opts.token);
  const terms = {
    company: company.id,
    invitation: invitationIdOf(token),
    person: `adr_${toHex(randomBytes(10))}`,
    name: signer.name,
    role: signer.role,
    ...(signer.vaults === undefined ? {} : { vaults: signer.vaults }),
    invite
  };
  const proposalSalt = invitationProposalSalt({ terms, signedBy: signingPublicKeyOf(seat.signingSecret) });
  const { chainId } = await doors.identity(seatByAddressChangeOf(invite), proposalSalt);
  const sealing = sealingWith(company.viewingKey, company.keyEpoch);
  const proved = newSeatInvitation(sealing.key, company.id, signer.name, signer.role, terms.invitation);
  const invited = signSeatInvitation({ ...terms, proposal: chainId.toLowerCase() as Hex }, seat.signingSecret);
  const inviter: Inviter = { committeeKey: seat.committeeKey, statement: seat.statement, opening: seat.opening };
  const forWhom: InvitationOffer['for'] = {
    kind: 'signer',
    name: signer.name,
    role: signer.role,
    seat: { nonce: proved.nonce, secret: proved.secret },
    invited,
    byAddress: { address: signer.address, proposalSalt }
  };
  const unsigned = offered(company, seat, forWhom, sealing);
  const why = whyThisOfferCannotBeMade(unsigned);
  if (why !== null) throw new InvitationNotMade(why);
  const offer = signOffer(unsigned, seat.signingSecret);
  const link = invitationLink(origin, token);
  await doors.keep({ company: company.id, id: invitationIdOf(token), token, link, offer });
  await doors.raise({ invited, proposalSalt, name: signer.name, inviter, coinPublicKey });
  try {
    const invitation = await filed(
      company,
      seat,
      'signer',
      forWhom,
      sealing,
      token,
      writes,
      undefined,
      undefined,
      offer
    );
    return { link, id: invitation.id };
  } catch (e) {
    throw new InvitationRaisedNotFiled(link, messageOf(e));
  }
}
