/** The proof that a waiting signer's keys came from the person invited: an HMAC under a secret made from the company key for this one
 * invitation, covering the request's keys, sign-in and invitation id, checked on every signer's device before a seat is raised. */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { canonical, fromHex, type Hex, randomBytes, toHex, utf8 } from './crypto.js';

const HEX64 = /^[0-9a-f]{64}$/;

/** What an invitee's device sends beside its keys. The secret is not in it. */
export interface SeatProof {
  nonce: Hex;
  proof: Hex;
}

/** The public parts an invitee sends, which the proof covers. */
export interface SeatKeys {
  signingPublicKey: Hex;
  wrappingPublicKey: Hex;
  leafCommitment: Hex;
}

/** What the invitation's offer carries for the invitee, sealed under the link's token. */
export interface SeatInvitation {
  accountId: string;
  nonce: Hex;
  secret: Hex;
}

/** The invitation's secret, from the company key and the invitation's id. Only a holder of that key can work it out. */
export function invitationSecret(
  viewingKey: Hex,
  accountId: string,
  nonce: Hex,
  name: string,
  role: string,
  invitationId: Hex
): Hex {
  return toHex(
    hmac(
      sha256,
      fromHex(viewingKey),
      utf8(
        canonical({
          purpose: 'signer-invitation',
          accountId,
          nonce,
          name,
          role,
          invitation: invitationId.toLowerCase()
        })
      )
    )
  );
}

/** A new invitation's nonce and secret, made on the inviting signer's device once the invitation's id is known. */
export function newSeatInvitation(
  viewingKey: Hex,
  accountId: string,
  name: string,
  role: string,
  invitationId: Hex
): SeatInvitation {
  const nonce = toHex(randomBytes(32));
  return { accountId, nonce, secret: invitationSecret(viewingKey, accountId, nonce, name, role, invitationId) };
}

/** Who the keys are for and under which invitation: the sign-in the request is sealed for, and the invitation's id. */
export interface SeatProofFor {
  readonly person: string;
  readonly invitationId: Hex;
}

const proofOver = (secret: Hex, accountId: string, keys: SeatKeys, bound: SeatProofFor): Hex =>
  toHex(
    hmac(
      sha256,
      fromHex(secret),
      utf8(
        canonical({
          purpose: 'signer-invitation-keys',
          accountId,
          person: bound.person,
          invitation: bound.invitationId.toLowerCase(),
          signingPublicKey: keys.signingPublicKey.toLowerCase(),
          wrappingPublicKey: keys.wrappingPublicKey.toLowerCase(),
          leafCommitment: keys.leafCommitment.toLowerCase()
        })
      )
    )
  );

/** Made on the invitee's device, over exactly the keys it sends, the sign-in they are for and the invitation they answer. */
export function proveSeatKeys(invitation: SeatInvitation, keys: SeatKeys, bound: SeatProofFor): SeatProof {
  return { nonce: invitation.nonce, proof: proofOver(invitation.secret, invitation.accountId, keys, bound) };
}

/** A waiting signer whose keys do not carry the invitee's proof. */
export class SeatKeyNotFromTheInvitee extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'SeatKeyNotFromTheInvitee';
  }
}

const sameHex = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

/** The sign-in and the invitation id a waiting request names (its own `person`, and the invitation id in the terms the inviting
 * seat signed); null when either is missing, so a request that names neither is refused, never trusted. */
const boundIn = (waiting: { readonly person?: unknown; readonly invited?: unknown }): SeatProofFor | null => {
  const person = waiting.person;
  const { invited } = waiting;
  const terms = typeof invited === 'object' && invited !== null && 'terms' in invited ? invited.terms : undefined;
  const invitationId =
    typeof terms === 'object' && terms !== null && 'invitation' in terms ? terms.invitation : undefined;
  if (
    typeof person !== 'string' ||
    person === '' ||
    typeof invitationId !== 'string' ||
    !HEX64.test(invitationId.toLowerCase())
  )
    return null;
  return { person, invitationId: invitationId.toLowerCase() as Hex };
};

/** Checked on every signer's device before a seat is raised, approved or carried out: the proof, under the invitation's secret made
 * with `viewingKey` (the key whose inbox opened the request), covers its keys, sign-in and invitation id; else `SeatKeyNotFromTheInvitee`. */
export function refuseASeatKeyNotFromTheInvitee(
  viewingKey: Hex,
  accountId: string,
  waiting: SeatKeys & { name: string; role: string; seatProof?: unknown; person?: unknown; invited?: unknown }
): void {
  const given = waiting.seatProof;
  const refused =
    "This person's keys could not be confirmed as coming from the person you invited. They may have " +
    "been swapped, or the company's keys changed after the invitation was sent. Access was not granted and nothing " +
    'was sent. Do not give this person access: withdraw this request and invite them again.';
  const bound = boundIn(waiting);
  if (
    typeof given !== 'object' ||
    given === null ||
    !('nonce' in given) ||
    !('proof' in given) ||
    typeof given.nonce !== 'string' ||
    typeof given.proof !== 'string' ||
    !HEX64.test(given.nonce) ||
    !HEX64.test(given.proof.toLowerCase()) ||
    bound === null
  ) {
    throw new SeatKeyNotFromTheInvitee(refused);
  }
  const secret = invitationSecret(viewingKey, accountId, given.nonce, waiting.name, waiting.role, bound.invitationId);
  if (!sameHex(proofOver(secret, accountId, waiting, bound), given.proof.toLowerCase())) {
    throw new SeatKeyNotFromTheInvitee(refused);
  }
}
