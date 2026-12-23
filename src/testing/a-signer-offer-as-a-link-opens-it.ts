import type { InvitationOffer, SignerOffer } from 'vaults-core/core/invitation.js';

/** The seat an offer is for; throws when the offer is for another kind. */
export const signerOfferOf = (offered: InvitationOffer['for']): SignerOffer => {
  if (offered.kind !== 'signer') throw new Error(`the offer is for ${offered.kind}, not a seat`);
  return offered;
};
