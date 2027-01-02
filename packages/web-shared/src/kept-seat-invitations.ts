import { canonical } from 'vaults-core/core/crypto.js';
import { type SignedOffer, whyThisOfferIsNotSigned } from 'vaults-core/core/invitation.js';

import type { KeptSeatInvitation } from './invitation-refusals.js';
import type { Keyring } from './keyring-blob.js';

/** The offer with what a new company key changes taken out: the inbox key and the seat proof's secret. */
const apartFromTheKey = (signed: SignedOffer): string => {
  const o = signed.offer;
  const nonce = o.for.kind === 'signer' ? o.for.seat?.nonce : undefined;
  return canonical({ ...o, inboxPublicKey: null, for: { ...o.for, seat: { nonce } } });
};

/**
 * Whether `now` is `was` signed again for a new company key: every field is the same except the key and the signature,
 * and that signature verifies for the seat that invited.
 */
const signedAgain = (was: KeptSeatInvitation, now: KeptSeatInvitation): boolean =>
  was.token === now.token &&
  was.link === now.link &&
  was.company === now.company &&
  was.offer.offer.for.kind === 'signer' &&
  now.offer.offer.for.kind === 'signer' &&
  was.offer.offer.inboxPublicKey !== now.offer.offer.inboxPublicKey &&
  apartFromTheKey(was.offer) === apartFromTheKey(now.offer) &&
  whyThisOfferIsNotSigned(now.offer) === null;

/** The keyring with a seat offered by address kept under its invitation's id, expired ones let go.
 * Never writes over another one kept there, unless it is the same invitation signed again for a new inbox key. */
export function withSeatInvitationKept(k: Keyring, kept: KeptSeatInvitation, now: number): Keyring {
  const held = k.seatInvitationsKept ?? {};
  const was = held[kept.id];
  if (was !== undefined && was.offer.signature !== kept.offer.signature && !signedAgain(was, kept)) {
    throw new Error(
      'these saved keys already keep another invitation under this id, so it is not written over. Nothing was changed.'
    );
  }
  const live = Object.fromEntries(
    Object.entries(held).filter(([id, x]) => id !== kept.id && x.offer.offer.expiresAt > now)
  );
  return { ...k, seatInvitationsKept: { ...live, [kept.id]: kept } };
}

/** The keyring without the kept invitations under these ids. */
export function withoutSeatInvitationsKept(k: Keyring, ids: readonly string[]): Keyring {
  const left = Object.fromEntries(Object.entries(k.seatInvitationsKept ?? {}).filter(([id]) => !ids.includes(id)));
  return { ...k, seatInvitationsKept: left };
}

interface KeptByAddress {
  /** The one live kept invitation for the address, or null. */
  readonly kept: KeptSeatInvitation | null;
  /** In words, when more than one is live: what the person does to go on. */
  readonly refused: string | null;
  /** The ids of kept invitations for the address that are no longer open, for the caller to let go of. */
  readonly passedOver: readonly string[];
}

/**
 * The one live invitation kept for `address`, found without the page's token: not expired, and one `open` still
 * accepts. When there are several it refuses, because nobody can tell which one the person meant.
 */
export async function keptSeatInvitationForAddress(
  k: Keyring,
  company: string,
  address: string,
  now: number,
  open: (kept: KeptSeatInvitation) => Promise<boolean>
): Promise<KeptByAddress> {
  const at = address.trim().toLowerCase();
  const live: KeptSeatInvitation[] = [];
  const passedOver: string[] = [];
  for (const x of Object.values(k.seatInvitationsKept ?? {})) {
    const forWhom = x.offer.offer.for;
    if (
      x.company !== company ||
      x.offer.offer.expiresAt <= now ||
      forWhom.kind !== 'signer' ||
      forWhom.byAddress?.address.toLowerCase() !== at
    )
      continue;
    if (await open(x)) live.push(x);
    else passedOver.push(x.id);
  }
  if (live.length > 1) {
    return {
      kept: null,
      passedOver,
      refused:
        'there is more than one invitation kept on this device for this address, so it cannot be told which to take up again: ' +
        "withdraw the proposals of all but one of them from the company's open proposals, then press again"
    };
  }
  return { kept: live[0] ?? null, refused: null, passedOver };
}
