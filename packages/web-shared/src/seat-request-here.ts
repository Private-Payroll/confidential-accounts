/** A seat request held to the invitation behind it, as an approving device checks it before it approves the leaf. */

import { answerOpenedWith } from '../../../src/core/answer-opened.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import { canonical, type Hex } from '../../../src/core/crypto.js';
import {
  approvedInvitationRefusal,
  type ProposalIdentityOf,
  proposalItsSaltMakes,
  seatInvitationRefusal,
  type SignedSeatInvitation
} from '../../../src/core/invitation.js';
import { type AddSignerByAddress, addSignerByAddressIn } from '../../../src/core/proposal-filing.js';
import { type DirectoryWitness, type RosterWitnesses } from '../../../src/core/roster-record.js';
import { refuseASeatKeyNotFromTheInvitee, SeatKeyNotFromTheInvitee } from '../../../src/core/seat-invite-proof.js';
import { seatOpeningRefusal, walletKeyProvedBy } from '../../../src/core/seat-opening.js';
import type {
  Account,
  PendingSigner,
  PendingSignerPayload,
  SealedAccount,
  SealedProposal,
  Signer
} from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { refusedBeforeSending } from './hand-over.js';
import { inviterRefusalOf, signedByASeatHeld } from './invitation-signed-by-a-seat.js';
import { proposalRefusalHere } from './proposal-believed-here.js';
import type { RosterReads } from './roster-here.js';
import { seatsTakenAsked } from './seat-not-read-on-the-chain.js';
import { refuseASeatWhoseFingerprintIsNotTheJoiners } from './seat-request-fingerprint.js';
import { type DirectoryHere, judgeIn, listedHere } from './vault-page-doors.js';

/** What an approving device reads to hold a seat request to the invitation behind it. */
export interface SeatingReads {
  /** The seats this device's own read of the company's directory believes (`provedSeatsOf`). */
  readonly seats: readonly DirectoryWitness[];
  /** Every seat the company's account holds now, as the person's own wallet read it for the same read. */
  readonly onTheChain: readonly string[];
  /** The leaf each opening makes, worked out in this device's vault worker. Never the service's word. */
  readonly leaves: RosterReads['leaves'];
  /** The seat each invitation by address took, from the account's own history (`seatsInvitedIn`). Absent, it is a read not made (`seatsTakenAsked`). */
  readonly invitedSeats?: RosterReads['invitedSeats'];
}

/** Whether an invitation was made by address: it names the proposal raised for the address, and no leaf. */
export const madeByAddress = (invited: SignedSeatInvitation | undefined): boolean =>
  invited !== undefined &&
  invited.terms.leaf === undefined &&
  invited.terms.invite !== undefined &&
  invited.terms.proposal !== undefined;

/** Whether `leaf` is one of the seats the company's account holds now, as this device's own wallet read it. */
const onTheChain = (leaf: string, reads: Pick<SeatingReads, 'onTheChain'>): boolean =>
  reads.onTheChain.some((x) => x.toLowerCase() === leaf.toLowerCase());

/** Thrown with the sentence an approving device shows; nothing was raised, approved, carried out or filed. */
export const notTheInvited = (why: string): SeatKeyNotFromTheInvitee =>
  refusedBeforeSending(
    new SeatKeyNotFromTheInvitee(
      `${why} Nothing was sent. Do not give this person access: ask a seated signer to invite them again.`
    )
  );

/**
 * Thrown when the service gave a person waiting for a seat an id another roster entry carries: filing under it would put
 * that signer's keys at the joiner's seat. Nothing is signed or filed.
 */
export class WaitingIdTaken extends Error {
  constructor() {
    super(
      'The service named the person waiting with the id of another signer on this company, so nobody was admitted. Nothing ' +
        "was signed or sent. Do not give this person access: tell the company's other signers."
    );
    this.name = 'WaitingIdTaken';
  }
}

/** Whether an entry of `signers` other than the request waiting for `leaf` carries `signerId`. The service chooses the id, so it is never trusted to be free. */
export const waitingIdTakenIn = (
  signers: readonly Pick<Signer, 'id' | 'leafCommitment'>[],
  signerId: string,
  leaf: string
): boolean => signers.some((s) => s.id === signerId && (s.leafCommitment ?? '').toLowerCase() !== leaf.toLowerCase());

/**
 * Why one seat request is not held fast to its invitation, in the sentence an approving device shows, or null; the one
 * rule for approving a leaf and for a seat being waited for. Throws when a seat taken by address cannot be checked.
 */
export const invitationRefusalHere = async (
  sealed: SealedAccount,
  box: Pick<PendingSigner, 'userId'>,
  payload: PendingSignerPayload,
  reads: SeatingReads
): Promise<string | null> => {
  const invited = payload.invited;
  if (seatInvitationRefusal(invited) !== null || invited === undefined) {
    return 'This seat request does not carry who the seat is for, signed by the seat that invited them, so nobody is seated from it.';
  }
  const t = invited.terms;
  if (t.company !== sealed.id || t.name !== payload.name || t.role !== payload.role) {
    return 'This seat request asks for another company, name or role than its invitation gave, so nobody is seated from it.';
  }
  const notInviting = inviterRefusalOf(invited, reads.seats, onTheChain(payload.leafCommitment, reads));
  if (notInviting !== null) {
    return notInviting === 'may-not-invite'
      ? 'The seat that signed this invitation has a role that may not file a proposal, so it invites nobody, and nobody is seated from it.'
      : 'The seat that signed this invitation is not one this device believes is seated, so nobody is seated from it.';
  }
  if (madeByAddress(invited)) {
    /* Made by address: nobody's sign-in was known, and the seat is the one the chain shows the invitation's own proposal took. */
    const proposal = t.proposal!.toLowerCase();
    const took = (await seatsTakenAsked(reads.invitedSeats, [proposal]))[proposal] ?? null;
    if (approvedInvitationRefusal(invited, null, { leaf: payload.leafCommitment, took }) !== null) {
      return "The seat in this request is not the one the network shows this invitation's proposal took, so nobody is seated from it.";
    }
  } else {
    if (payload.person !== t.person || box.userId !== t.person) {
      return 'This seat request is not for the person the invitation names, so nobody is seated from it.';
    }
    if (t.leaf !== undefined && t.leaf.toLowerCase() !== payload.leafCommitment.toLowerCase()) {
      return 'The keys in this seat request are not the ones the code its invitation was made for carried, so nobody is seated from it.';
    }
  }
  if (seatOpeningRefusal(payload.opening) !== null) {
    return 'This seat request does not show which wallet its keys were made for, so nobody is seated from it.';
  }
  const [made] = await reads.leaves([payload.opening!]);
  if (walletKeyProvedBy(payload.opening, payload.leafCommitment.toLowerCase(), () => made ?? null) === null) {
    return 'The keys in this seat request are not made for the wallet it names, so nobody is seated from it.';
  }
  return null;
};

/**
 * Refuses, before any device approves the leaf, a seat request not held fast to its invitation, its person and this leaf,
 * or answering the same invitation or person as another believed request. Trusts nothing the service says about who waits.
 * @throws {SeatKeyNotFromTheInvitee} with the sentence an approving device shows.
 */
export async function refuseASeatNotForTheInvited(
  sealed: SealedAccount,
  viewingKey: KeysHeld,
  box: Pick<PendingSigner, 'id' | 'userId'>,
  payload: PendingSignerPayload,
  reads: SeatingReads
): Promise<void> {
  const why = await invitationRefusalHere(sealed, box, payload, reads);
  if (why !== null) throw notTheInvited(why);
  const t = payload.invited!.terms;
  for (const other of sealed.pendingSigners ?? []) {
    if (other.id === box.id) continue;
    let theirs: PendingSignerPayload;
    try {
      /* Only a request this device believes counts: one sealed to an old inbox and not named waiting blocks nobody. */
      theirs = answerOpenedWith<PendingSignerPayload>(viewingKey, other.sealed, sealed.id).value;
    } catch {
      continue;
    }
    /* Anybody can seal a request to the inbox; only a seat's signature makes it count. */
    if (seatInvitationRefusal(theirs.invited) !== null || !signedByASeatHeld(theirs.invited!, reads.seats)) continue;
    /* A request that fails its own checks is seated by no device, so it stops no other. */
    if ((await invitationRefusalHere(sealed, other, theirs, reads)) !== null) continue;
    if (theirs.invited!.terms.invitation === t.invitation) {
      throw notTheInvited('Another seat request answers the same invitation, so this device seats neither.');
    }
    /* One person waits for one seat: two requests for them, under two invitations, are one person's two votes. */
    if (theirs.invited!.terms.person === t.person) {
      throw notTheInvited(
        'Another seat request is waiting for the same person, so this device seats neither. Withdraw the one ' +
          'that should not be seated first.'
      );
    }
  }
  /* A person holds one seat not retired: one this device believes already holds a seat is not seated again. */
  const leaf = payload.leafCommitment.toLowerCase();
  if (reads.seats.some((x) => !x.retired && x.person === t.person && x.seat.toLowerCase() !== leaf)) {
    throw notTheInvited(
      'The person this seat request is for already holds a seat on this company, so nobody is seated from it.'
    );
  }
}

/**
 * Who waits for a seat under `signerId`, as this device reads and checks it: their proof, a free id, keys no other signer
 * holds, the fingerprint read out, the sign-in their request was sealed for, and the invitation behind it.
 * @throws {WaitingIdTaken} or {SeatKeyNotFromTheInvitee} when any of these fails.
 */
export async function waitingHere(
  sealed: SealedAccount,
  account: Account,
  viewingKey: KeysHeld,
  signerId: string,
  readOut: string,
  seating: SeatingReads
): Promise<{ readonly payload: PendingSignerPayload; readonly userId: string | null }> {
  const box = sealed.pendingSigners.find((p) => p.id === signerId);
  if (box === undefined) {
    throw refusedBeforeSending(
      new SeatKeyNotFromTheInvitee('That person is no longer waiting for a seat. Reload the page. Nothing was sent.')
    );
  }
  let opened: { readonly value: PendingSignerPayload; readonly key: Hex };
  try {
    opened = answerOpenedWith<PendingSignerPayload>(viewingKey, box.sealed, sealed.id);
  } catch (e) {
    throw new SeatKeyNotFromTheInvitee(messageOf(e));
  }
  const payload = opened.value;
  refuseASeatKeyNotFromTheInvitee(opened.key, sealed.id, payload);
  if (waitingIdTakenIn(account.signers, signerId, payload.leafCommitment)) throw new WaitingIdTaken();
  if (
    account.signers.some(
      (x) =>
        x.id !== signerId &&
        (x.signingPublicKey === payload.signingPublicKey ||
          (x.leafCommitment ?? '').toLowerCase() === payload.leafCommitment.toLowerCase())
    )
  ) {
    throw refusedBeforeSending(
      new SeatKeyNotFromTheInvitee(
        'These keys already belong to another signer on this company, so they cannot be ' +
          'seated under this name. Nothing was sent. Do not give this person access: they need a new invitation.'
      )
    );
  }
  /* A seat taken by address was proved on the chain by the address's own key: nothing is read out for it. */
  if (!madeByAddress(payload.invited)) refuseASeatWhoseFingerprintIsNotTheJoiners(payload, readOut);
  if (typeof payload.person !== 'string' || payload.person !== box.userId) {
    throw refusedBeforeSending(
      new SeatKeyNotFromTheInvitee(
        'This seat request was not sealed for the sign-in it would make a member of the ' +
          'company, so nobody is seated from it. Nothing was sent. Ask the person to accept their invitation again.'
      )
    );
  }
  await refuseASeatNotForTheInvited(sealed, viewingKey, box, payload, seating);
  return { payload, userId: box.userId };
}

/** What `waitingHere` holds a request to, from one read of the roster: the directory that read believed, and this device's vault worker. */
export const seatingOf = (
  read: { readonly witnesses: RosterWitnesses },
  reads: Pick<RosterReads, 'leaves' | 'invitedSeats'>
): SeatingReads => ({
  seats: read.witnesses.directory,
  onTheChain: read.witnesses.seatsOnTheChain,
  leaves: reads.leaves,
  ...(reads.invitedSeats === undefined ? {} : { invitedSeats: reads.invitedSeats })
});

/**
 * Whether two signed seat invitations are one: the same terms, signed by the same seat. The signature is not compared:
 * each is verified on its own, and the same terms signed again by the same seat invite the same person to the same seat.
 */
export const sameInvitation = (a: SignedSeatInvitation, b: SignedSeatInvitation): boolean =>
  canonical(a.terms) === canonical(b.terms) && a.signedBy.toLowerCase() === b.signedBy.toLowerCase();

/**
 * The proposals to seat an address under `chainId` that this device believes: listed in the company's records, filed by a
 * seat that may file them, and carrying an invitation a seat that may invite signed and that makes that id.
 */
export const believedSeatingsUnder = async (
  here: DirectoryHere,
  served: readonly SealedProposal[],
  accountId: string,
  viewingKey: KeysHeld,
  chainId: string,
  seats: readonly DirectoryWitness[],
  identity: ProposalIdentityOf,
  leafOnTheChain = false
): Promise<AddSignerByAddress[]> => {
  const judge = judgeIn(here);
  const id = chainId.toLowerCase();
  const out: AddSignerByAddress[] = [];
  for (const p of listedHere(here, 'proposal', served, 'proposal')) {
    if (p.accountId !== accountId || proposalRefusalHere(judge, accountId, p) !== null) continue;
    const x = addSignerByAddressIn(p, accountId, viewingKey);
    if (x === null || x.chainId !== id || !signedByASeatHeld(x.invited, seats, leafOnTheChain)) continue;
    out.push(x);
  }
  const made = await Promise.all(out.map((x) => proposalItsSaltMakes(x.invited, identity)));
  return out.filter((x, i) => approvedInvitationRefusal(x.invited, { chainId: made[i] ?? null }) === null);
};
