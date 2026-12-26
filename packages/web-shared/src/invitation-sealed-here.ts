/** The offer an invitation carries, signed, sealed and filed, and the token it is made under. */
import { type Hex } from 'vaults-core/core/crypto.js';
import {
  acceptanceHashOf,
  acceptanceProofOf,
  INVITATION_LIFETIME_MS,
  type InvitationFiling,
  invitationIdOf,
  type InvitationKind,
  type InvitationOffer,
  newInvitationToken,
  sealOffer,
  type SignedOffer,
  signInvitationFiling,
  signOffer,
  utcMomentOf,
  whyThisOfferCannotBeMade
} from 'vaults-core/core/invitation.js';
import { inboxPublicKey as inboxOf } from 'vaults-core/core/sealed-records.js';
import { type signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';

import {
  InvitationNotMade,
  type InvitingCompany,
  type InvitingSeat,
  type Sealing,
  writtenOrRefused
} from './invitation-refusals.js';
import { filedWithItsEntries } from './record-entered-here.js';
import { type CompanyWrites, type RecordWrite } from './records-source.js';

/** The offer an invitation carries, signed whole; its inbox is worked out here, never copied from the service. */
export const offered = (
  company: InvitingCompany,
  seat: InvitingSeat,
  forWhom: InvitationOffer['for'],
  sealing: Sealing
): InvitationOffer => ({
  company: company.id,
  companyName: company.name,
  label: company.label,
  account: company.account,
  inboxPublicKey: inboxOf(sealing.key, company.id),
  expiresAt: Date.now() + INVITATION_LIFETIME_MS,
  madeAt: utcMomentOf(Date.now()),
  for: forWhom,
  /* The inviter's own seat's opening, so the invitee's wallet can tell the seat was made for its key; nothing of any other seat. */
  inviter: { committeeKey: seat.committeeKey, statement: seat.statement, opening: seat.opening }
});

/** Checks the offer as the invitee's device will, signs and seals it, and files it; `record` goes in the same filing. */
export async function filed(
  company: InvitingCompany,
  seat: InvitingSeat,
  kind: InvitationKind,
  forWhom: InvitationOffer['for'],
  sealing: Sealing,
  token: Hex,
  writes: CompanyWrites,
  person?: string,
  record?: ReturnType<typeof signedWithItsEntry>,
  signed?: SignedOffer
): Promise<InvitationFiling> {
  const offer = signed?.offer ?? offered(company, seat, forWhom, sealing);
  const why = whyThisOfferCannotBeMade(offer);
  if (why !== null) throw new InvitationNotMade(why);
  const invitation = signInvitationFiling(
    {
      company: company.id,
      kind,
      id: invitationIdOf(token),
      acceptanceHash: acceptanceHashOf(acceptanceProofOf(token)),
      offer: sealOffer(signed ?? signOffer(offer, seat.signingSecret), token),
      keyEpoch: sealing.epoch,
      ...(person === undefined ? {} : { person })
    },
    seat.signingSecret
  );
  const body = record === undefined ? { invitation } : { person: toCompanyWire(record), invitation };
  const sent = (entering?: RecordWrite['entering']) =>
    writtenOrRefused(writes, company.id, { to: 'invitation', body, ...(entering === undefined ? {} : { entering }) });
  await (record === undefined ? sent() : filedWithItsEntries(seat.entered, [record.entry], sent));
  return invitation;
}

/** The token a new invitation is made with: the one given, which must be a whole token, or a fresh one. */
export const tokenFor = (given: Hex | undefined): Hex => {
  if (given === undefined) return newInvitationToken();
  if (typeof given !== 'string' || !/^[0-9a-f]{64}$/u.test(given)) {
    throw new InvitationNotMade('the token given for its link is not sixty-four lower-case hex characters');
  }
  return given;
};
