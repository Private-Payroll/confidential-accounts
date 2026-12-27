/** Taking an invitation on the invitee's device, sending the service only what is sealed to the company's inbox.
 * Sending an invitation is in `invitation-on-device.ts`. */
import { typedAddressIsShielded } from 'midnight-identity/profile/address-claim';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { payeeCodeFingerprint, seatKeyFingerprint } from 'midnight-identity/profile/fingerprint';
import { type JoinCode, type SignerParts, writeJoinCode } from 'midnight-identity/profile/join-code';
import { type KeysHeld } from 'vaults-core/core/company-key.js';
import { canonical, type Hex, type Sealed } from 'vaults-core/core/crypto.js';
import {
  acceptanceProofOf,
  invitationIdOf,
  type InvitationKind,
  InvitationNotOpened,
  type InvitationOffer,
  type Inviter,
  offerExpiredRefusal,
  openOffer,
  replacedBy,
  type SignedOffer,
  type SignedSeatInvitation,
  SUPER_ADMIN_JOINS_BY_THE_COMMITTEE,
  tokenOfLink
} from 'vaults-core/core/invitation.js';
import type { SealedHandover } from 'vaults-core/core/invite-handover.js';
import { sealToInbox } from 'vaults-core/core/sealed-records.js';
import { type InviteAddressOf, type SeatAddress, seatAddressSignedFor } from 'vaults-core/core/seat-address.js';
import type { WalletKey } from 'vaults-core/core/seat-opening.js';
import type { LeafScheme } from 'vaults-core/core/signer-leaf.js';
import type { PendingSignerPayload } from 'vaults-core/core/types.js';

import { type AcceptedSeat, acceptSeatOnThisDevice, type SeatDoors } from './accept-seat.js';
import { answered, type InvitationSend } from './invitation-refusals.js';
import { type Reissued, replacedFor } from './invitation-refusals.js';
import { seatRequestFingerprint } from './seat-request-fingerprint.js';
import { type InvitationSource, invitationSource } from './service-asks.js';

/** The invitation's own asks, made over `send`. */
const asksOver = (send: InvitationSend): InvitationSource =>
  invitationSource((method, path, body) => send(path, { method, ...(body === undefined ? {} : { body }) }));

/** Whether the service sent an offer at all; `openOffer` is what checks its shape. */
const wasSent = (offer: unknown): offer is Sealed => offer !== undefined;

/** An invitation this device opened: the token its link carried, the offer its inviter signed, and which kind it is. */
interface OpenedInvitation {
  readonly token: Hex;
  readonly signed: SignedOffer;
  readonly expiresAt: string;
  /** The kind the offer's own signed content says it is; a re-issued seat invitation is a signer's. */
  readonly kind: InvitationKind;
}

/** Refuses an offer past the expiry its inviter signed, on this device's clock, whatever the service says. */
const refuseAnExpiredOffer = (offer: InvitationOffer): void => {
  const why = offerExpiredRefusal(offer, Date.now());
  if (why !== null) throw new InvitationNotOpened(why);
};

/** Opens an invitation, believed only when the seat that invited signed the offer for the company it names.
 * Whether that seat is on the account is asked of the chain by the invitee's wallet before anything is signed. */
export async function openInvitationHere(link: string, send: InvitationSend): Promise<OpenedInvitation> {
  return openInvitationThrough(link, asksOver(send));
}

/** An invitation opened as `openInvitationHere` opens it, its offer asked of `asks`. */
export async function openInvitationThrough(
  link: string,
  asks: Pick<InvitationSource, 'offer'>
): Promise<OpenedInvitation> {
  const token = tokenOfLink(link);
  if (token === null) throw new InvitationNotOpened('it is not a whole invitation link');
  const b = answered(await asks.offer(invitationIdOf(token)), 200);
  const offer = b.offer;
  if (!wasSent(offer) || typeof b.expiresAt !== 'string')
    throw new InvitationNotOpened('the service sent no sealed offer');
  const signed = openOffer(offer, token);
  refuseAnExpiredOffer(signed.offer);
  /* A re-issue is kept by the service as a signer's invitation: it opens nothing on its own and names a seat already held. */
  const kind = signed.offer.for.kind === 'reissue' ? 'signer' : signed.offer.for.kind;
  if (kind !== b.kind) throw new InvitationNotOpened('it is not the kind of invitation the service says it is');
  return { token, signed, expiresAt: b.expiresAt, kind };
}

/** Whether a code is of the kind asked for, which its parts say. */
export const isCodeOf = <K extends JoinCode['parts']['kind']>(
  code: JoinCode,
  kind: K
): code is JoinCode & { parts: Extract<JoinCode['parts'], { kind: K }> } => code.parts.kind === kind;

/** What a payee hands over, whether they accept a link or are added from a pasted code: their code, sealed to the inbox.
 * An admitting device opens one package either way. */
export const payeeHandoverOf = (code: JoinCode, inboxPublicKey: Hex): SealedHandover =>
  sealToInbox(code, inboxPublicKey);

/** A payee accepts, handing over the code their wallet signed, sealed to the inbox key the signed offer names.
 * Refuses a seat's offer and a super admin's; returns the fingerprint they read to whoever admits them. */
export async function acceptAsPayeeHere(
  opened: OpenedInvitation,
  code: JoinCode,
  send: InvitationSend
): Promise<{ readonly fingerprint: string }> {
  const o = opened.signed.offer;
  if (o.for.kind === 'super-admin') throw new Error(SUPER_ADMIN_JOINS_BY_THE_COMMITTEE);
  if (o.for.kind !== 'employee' && o.for.kind !== 'vendor')
    throw new Error('that invitation offers a seat, not pay, so it is not accepted as a payee.');
  refuseAnExpiredOffer(o);
  if (!isCodeOf(code, 'payee') || code.company !== o.label) {
    throw new Error("that code is not a payee's code for the company this invitation is from, so nothing was sent.");
  }
  const typed = o.for.kind === 'employee' ? (o.for as { address?: unknown }).address : undefined;
  if (typeof typed === 'string' && !typedAddressIsShielded(typed)) {
    throw new Error(
      'this invitation was made by the public address you gave, so it is claimed from the wallet that holds that address, with no code to read out. Nothing was sent.'
    );
  }
  if (typeof typed === 'string' && code.parts.address !== typed) {
    throw new Error(
      'this invitation was made by the private address you gave, and the code names another address, so nothing was sent. Hand over a code for the address you gave.'
    );
  }
  answered(
    await asksOver(send).acceptPayee(invitationIdOf(opened.token), {
      acceptance: acceptanceProofOf(opened.token),
      handover: payeeHandoverOf(code, o.inboxPublicKey),
      kind: o.for.kind
    }),
    201
  );
  return { fingerprint: payeeCodeFingerprint(code) };
}

/** The `claim-by-address` ask for a payee added by an unshielded address; the wallet reads the offer itself by the token.
 * Throws for an invitation made any other way; a shielded address is accepted with the wallet's code instead. */
export function claimIntentOf(
  opened: OpenedInvitation
): { readonly name: 'claim-by-address' } & Readonly<Record<string, string>> {
  const o = opened.signed.offer;
  refuseAnExpiredOffer(o);
  if (o.for.kind !== 'employee' && o.for.kind !== 'vendor')
    throw new Error('that invitation offers a seat, not pay, so it is not claimed as a payee.');
  const address = (o.for as { address?: unknown }).address;
  if (typeof address !== 'string') {
    throw new Error(
      "this invitation was not made by an address, so it is accepted with your wallet's code and the fingerprint read out."
    );
  }
  if (typedAddressIsShielded(address)) {
    throw new Error(
      "this invitation was made by a private address, so it is accepted with your wallet's code for that address and the fingerprint read out."
    );
  }
  return Object.freeze({
    name: 'claim-by-address' as const,
    company: o.label,
    account: String(o.account),
    record: o.company,
    token: opened.token,
    address
  });
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null;

/** The company a signer's invitation was filed to, as the service holds it; null when it holds none. */
type FiledTo = { readonly id: string; readonly label: string | null; readonly account: string | null } | null;

/** Why no seat is made for an offer naming another company than the one its seat request would be filed to, or null. */
const offerNotForTheCompanyRefusal = (o: SignedOffer['offer'], filedTo: FiledTo): string | null =>
  filedTo !== null &&
  filedTo.id === o.company &&
  filedTo.label === o.label &&
  typeof filedTo.account === 'string' &&
  filedTo.account.toLowerCase() === String(o.account).toLowerCase()
    ? null
    : 'this invitation names another company account or label than the company its seat request would be filed to, so no seat was made ' +
      'and nothing was sent. Ask the person who invited you for a new invitation.';

/** The company the service says this invitation was filed to, asked with the proof only the link gives. */
const filedToOf = async (opened: OpenedInvitation, send: InvitationSend): Promise<FiledTo> => {
  const b = answered(
    await asksOver(send).filedTo(invitationIdOf(opened.token), { acceptance: acceptanceProofOf(opened.token) }),
    200
  );
  const c = b.company;
  return isRecord(c) && typeof c.id === 'string'
    ? {
        id: c.id,
        label: typeof c.label === 'string' ? c.label : null,
        account: typeof c.account === 'string' ? c.account : null
      }
    : null;
};

/** Why a seat request is not sent when the wallet's address for it does not check, and what clears it. */
const WALLET_SIGNED_NO_ADDRESS =
  'your wallet did not sign, for this seat, an address made from its own coin key, so no seat ' +
  'request was sent. No wallet signs that address yet; that comes with joining by a link in the wallet. Ask whoever invited you ' +
  'to invite you by your private address instead.';

/** Why no code is made when the wallet's address for the seat does not check, and what clears it. */
const WALLET_SIGNED_NO_ADDRESS_IN_A_CODE =
  'your wallet did not sign, for this seat, an address made from its own coin key, so no code ' +
  'was made. No wallet adds that address to a code yet; that comes with joining by a code in the wallet. Ask the company to ' +
  'invite you by your private address instead.';

/** A signer accepts: seat keys are made here and the request, sealed to the inbox, carries the wallet's signed address.
 * Refused before anything is sent for pay, a super admin, another sign-in, another company or an unsigned address. */
export async function acceptAsSignerHere(
  opened: OpenedInvitation,
  commitments: LeafScheme & { readonly inviteAddressOf: InviteAddressOf },
  doors: Omit<SeatDoors, 'publish'>,
  send: InvitationSend,
  /** The sign-in accepting it: sealed into the request, and held to the member the company would make of it when it is seated. */
  person: string,
  /** The person's own wallet key for the company, asked of their wallet with the offer's label and account. */
  walletKey: (company: {
    readonly accountId: string;
    readonly label: CompanyLabel;
    readonly account: AccountAddress;
  }) => Promise<WalletKey>,
  /** The address the person's wallet takes the seat with, signed under `walletKey`; the chain seats whoever holds it. */
  seatAddress: (company: { readonly accountId: string }, leaf: Hex) => Promise<SeatAddress>
): Promise<AcceptedSeat & { readonly fingerprint: string }> {
  const o = opened.signed.offer;
  if (o.for.kind === 'super-admin') throw new Error(SUPER_ADMIN_JOINS_BY_THE_COMMITTEE);
  if (o.for.kind !== 'signer')
    throw new Error('that invitation offers pay, not a seat, so it is not accepted as a signer.');
  refuseAnExpiredOffer(o);
  /* A seat goes to the person invited: a link opened under another sign-in makes no seat and sends nothing. */
  if (o.for.invited.terms.person !== person) {
    throw new Error(
      'this invitation is for somebody else, so no seat was made and nothing was sent. Sign in as the person it ' +
        'was sent to, or ask whoever invited you for an invitation of your own.'
    );
  }
  const notThisCompany = offerNotForTheCompanyRefusal(o, await filedToOf(opened, send));
  if (notThisCompany !== null) throw new Error(notThisCompany);
  const key = await walletKey({ accountId: o.company, label: o.label, account: o.account });
  const offer = o.for;
  let fingerprint = '';
  const seated = await acceptSeatOnThisDevice(
    o.company,
    commitments,
    {
      ...doors,
      /* The inviter's signed entry is kept with the material, for this person's first records-key ask. */
      /* And who the seat is for, kept until this person's own directory entry carries it. */
      seal: (seat) => doors.seal({ ...seat, invitedBy: o.inviter, invited: offer.invited }),
      publish: async (payload) => {
        /* Who the seat is for, as the seat that invited signed it, travels with the keys for every approving device to check. */
        const signed = seatAddressSignedFor(
          await seatAddress({ accountId: o.company }, payload.leafCommitment),
          key,
          o.company,
          payload.leafCommitment,
          (c, salt) => commitments.inviteAddressOf(c, salt)
        );
        if (typeof signed === 'string') throw new Error(WALLET_SIGNED_NO_ADDRESS);
        const waiting: PendingSignerPayload = {
          name: offer.name,
          role: offer.role,
          ...payload,
          person,
          invited: offer.invited,
          seatAddress: signed
        };
        fingerprint = seatRequestFingerprint(waiting);
        const b = answered(
          await asksOver(send).acceptSigner(invitationIdOf(opened.token), {
            acceptance: acceptanceProofOf(opened.token),
            waiting: sealToInbox(waiting, o.inboxPublicKey)
          }),
          201
        );
        if (typeof b.id !== 'string')
          throw new Error('the service did not say which seat request it filed, so this device cannot finish it.');
        return { id: b.id };
      }
    },
    key,
    {
      accountId: o.company,
      nonce: offer.seat.nonce,
      secret: offer.seat.secret,
      person,
      invitationId: offer.invited.terms.invitation
    },
    offer.invited.terms
  );
  return { ...seated, fingerprint };
}

/* ------------------------------------------------------------------ codes */

/** A signer's code made on their own device: the same seat keys, signed by their wallet instead of filed as a request.
 * Whoever pastes the code files the seat request; the fingerprint returned is read out to them. */
export async function makeSignerCodeHere(
  accountId: string,
  commitments: LeafScheme & { readonly inviteAddressOf: InviteAddressOf },
  doors: Omit<SeatDoors, 'publish' | 'promote'>,
  sign: (parts: SignerParts) => Promise<JoinCode>,
  /** The person's own wallet key for the company, as their wallet gave it: the key the seat's leaf commits to. */
  walletKey: WalletKey,
  /** The address the person's own wallet takes the seat with, made from its coin key and signed for the company and the leaf (`signSeatAddress`). */
  seatAddress: (company: { readonly accountId: string }, leaf: Hex) => Promise<SeatAddress>
): Promise<{ readonly code: string; readonly fingerprint: string }> {
  let made: JoinCode | null = null;
  await acceptSeatOnThisDevice(
    accountId,
    commitments,
    {
      ...doors,
      publish: async (payload) => {
        const signed = await sign({
          kind: 'signer',
          signingPublicKey: payload.signingPublicKey,
          wrappingPublicKey: payload.wrappingPublicKey,
          leafCommitment: payload.leafCommitment
        });
        /* The leaf's opening and the address ride beside the signature: each proves itself against the leaf the wallet signed. */
        const address = seatAddressSignedFor(
          await seatAddress({ accountId }, payload.leafCommitment),
          walletKey,
          accountId,
          payload.leafCommitment,
          (c, salt) => commitments.inviteAddressOf(c, salt)
        );
        if (typeof address === 'string') throw new Error(WALLET_SIGNED_NO_ADDRESS_IN_A_CODE);
        made = { ...signed, opening: payload.opening, seatAddress: address };
        return { id: null };
      },
      promote: async () => {
        throw new Error('a seat made for a code is bound to its seat once that seat is filed, not here.');
      }
    },
    walletKey
  );
  const code = made as JoinCode | null;
  if (code === null || code.parts.kind !== 'signer')
    throw new Error('the wallet made no code, so there is nothing to give.');
  return { code: writeJoinCode(code), fingerprint: seatKeyFingerprint(code.parts) };
}

/* ------------------------------------------------------------------ an inviter who left */

/** The inviter handed to a person's wallet: the kept or carried one whose seat the account holds now, else the kept one.
 * So an inviter who left is passed over, and a person added from a code is handed who raised their proposal. */
export const inviterForTheWallet = (
  kept: Inviter | undefined,
  carried: Inviter | null,
  onTheChain: readonly string[]
): Inviter | undefined => {
  const held = (x: Inviter | null | undefined): x is Inviter =>
    x != null &&
    typeof x.statement?.seat === 'string' &&
    onTheChain.some((s) => s.toLowerCase() === x.statement.seat.toLowerCase());
  if (held(kept)) return kept;
  if (held(carried)) return carried;
  return kept ?? carried ?? undefined;
};

/** Keeps a re-issued invitation, only for this person and seat, and only while its signer's seat is on the account.
 * Nothing is sent; what is kept serves the person's next records-key ask and directory entry. */
export async function takeTheReissueHere(
  opened: OpenedInvitation,
  mine: { readonly accountId: string; readonly person: string; readonly seat: string; readonly companyKeys: KeysHeld },
  /** The company's proposals: the one that seated this device's seat carries the invitation the re-issue must replace. */
  proposals: Reissued['proposals'],
  /** The seats the chain holds now, as this device reads it. */
  onTheChain: readonly string[],
  keep: (reissued: { readonly inviter: Inviter; readonly invited: SignedSeatInvitation }) => Promise<void>
): Promise<void> {
  const o = opened.signed.offer;
  if (o.for.kind !== 'reissue')
    throw new Error('that invitation does not re-issue an invitation for a seat, so nothing was kept.');
  const t = o.for.invited.terms;
  if (o.company !== mine.accountId || t.person !== mine.person) {
    throw new Error(
      'that re-issued invitation is for somebody else, or another company, so nothing was kept. Sign in as the person it was sent to.'
    );
  }
  if (t.leaf?.toLowerCase() !== mine.seat.toLowerCase()) {
    throw new Error(
      'that re-issued invitation names another seat than the one this device holds for you, so nothing was kept.'
    );
  }
  /* Only exactly the invitation your seat was proposed under, signed again: the same person, name, role and seat. */
  const original = replacedFor(proposals, mine.accountId, mine.companyKeys, mine.seat);
  const replaced = replacedBy(o.for.invited);
  if (original === null || replaced === null || canonical(replaced) !== canonical(original)) {
    throw new Error(
      'that re-issued invitation is not the one your seat was proposed under, for the same name and role, so nothing was kept. ' +
        'Ask the signer who sent it to re-issue it again.'
    );
  }
  if (!onTheChain.some((x) => x.toLowerCase() === o.inviter.statement.seat.toLowerCase())) {
    throw new Error(
      "the signer who sent this re-issued invitation no longer holds a seat on the company's account, so nothing was kept. " +
        'Ask a signer whose seat the account holds to send it again.'
    );
  }
  await keep({ inviter: o.inviter, invited: o.for.invited });
}
