/* A signer who joined by a link or a code, seated from a signer's device: their invitation signed again naming their
 * leaf and wallet's address, raised and approved like any change, taken by their own wallet, then admitted here. */
import { type AddSignerByLeaf, addSignerByLeafIn } from '../../../src/core/add-signer-filing.js';
import { answerOpenedWith } from '../../../src/core/answer-opened.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import { canonical, type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import {
  invitationProposalSalt,
  type Inviter,
  type ProposalIdentityOf,
  seatByAddressChangeOf,
  type SeatInvitationTerms,
  type SignedSeatInvitation,
  signSeatInvitation
} from '../../../src/core/invitation.js';
import { type InviteAddressOf, type SeatAddress, seatAddressSignedFor } from '../../../src/core/seat-address.js';
import type { PendingSignerPayload, SealedProposal } from '../../../src/core/types.js';
import { addressReadsOf, addressSeatedOrInvitedRefusal } from './address-seated-or-invited.js';
import {
  type GovernanceDoors,
  type GovernedOutcome,
  InvitationNotBound,
  proposalIdentityOn
} from './company-change-on-device.js';
import { NotOpenedOnThisDevice } from './governed-call-on-device.js';
import { refusedBeforeSending } from './hand-over.js';
import { linkInvitationRefusal } from './invitation-signed-by-a-seat.js';
import { admitSignerHere } from './roster-filed-here.js';
import { type RosterDoors, rosterHere } from './roster-here.js';
import { raiseTheSeatHere } from './seat-invited-on-device.js';
import { seatRequestFingerprint } from './seat-request-fingerprint.js';
import { seatingOf, waitingHere } from './seat-request-here.js';

/** Why a seat entered under the leaf its person sealed is refused when its invitation sets a threshold. */
const SEAT_BY_LEAF_SETS_NO_THRESHOLD =
  'This invitation sets the approvals the company needs once the seat is taken, and a seat ' +
  'entered under the leaf its person sent keeps the threshold in force, so nothing was raised. Invite the person by their ' +
  'private address instead, which carries the new threshold to the seat.';

/** The person waiting under `signerId`, read from the company's inbox and held by `waitingHere` to the fingerprint `readOut`. */
const waitingFor = async (
  doors: { readonly roster: RosterDoors },
  signerId: string,
  readOut: string
): Promise<PendingSignerPayload> => {
  const read = await rosterHere(doors.roster);
  return (
    await waitingHere(
      read.sealed,
      read.account,
      doors.roster.viewingKey,
      signerId,
      readOut,
      seatingOf(read, doors.roster.reads)
    )
  ).payload;
};

/** Why a seat is not raised for a request that carries no address the person's own wallet signed, and what clears it. */
const NO_SIGNED_ADDRESS_TO_RAISE =
  "This person's seat request does not carry an address their own wallet signed for the seat, made " +
  "from that wallet's coin key, so nothing was raised and nothing was sent. No wallet signs that address yet; that comes with " +
  'joining by a link or a code in the wallet. Invite the person by their private address instead.';

/* Refuses a seat at an address whose wallet already holds a seat here or is invited by another proposal, so one wallet
 * is never seated twice; proposals for this same leaf do not count. */
const refuseAnAddressSeatedOrInvited = async (
  doors: GovernanceDoors & { readonly roster: RosterDoors },
  viewingKey: KeysHeld,
  inviteAddressOf: InviteAddressOf,
  signed: SeatAddress,
  leaf: string,
  done: 'raised' | 'approved'
): Promise<void> => {
  const proposals = doors.records?.proposals === undefined ? [] : await doors.records.proposals();
  const sameLeaf = proposals.flatMap((p) => {
    const body = addSignerByLeafIn(p, doors.accountId, viewingKey);
    return body !== null && String(body.invited.terms.leaf).toLowerCase() === leaf.toLowerCase() ? [body.chainId] : [];
  });
  const why = await addressSeatedOrInvitedRefusal(
    addressReadsOf(doors, undefined),
    doors.accountId,
    viewingKey,
    inviteAddressOf,
    signed.coinPublicKey,
    sameLeaf
  );
  if (why !== null) throw new InvitationNotBound(`Nothing was ${done} and nothing was sent: ${why}.`);
};

/* The invitation a seat is entered under, signed again here with the same terms, its leaf and address, raised under the
 * salt those terms make so the approvers commit to its role, vaults and leaf, and naming that proposal. */
const invitationForTheLeaf = async (
  invited: SignedSeatInvitation,
  leaf: string,
  invite: { address: string; salt: string; scope: string },
  signingSecret: Hex,
  identity: ProposalIdentityOf
): Promise<{ readonly invited: SignedSeatInvitation; readonly salt: string }> => {
  /* This path raises a seat that keeps the threshold in force: an invitation that names one is never signed again without it. */
  if (invited.terms.invite?.threshold !== undefined) throw new InvitationNotBound(SEAT_BY_LEAF_SETS_NO_THRESHOLD);
  const { proposal: _named, ...accepted } = invited.terms;
  const terms = {
    ...accepted,
    leaf: leaf as Hex,
    invite: {
      address: invite.address.toLowerCase() as Hex,
      salt: invite.salt.toLowerCase() as Hex,
      scope: invite.scope.toLowerCase() as Hex
    }
  };
  const salt = invitationProposalSalt({ terms, signedBy: signingPublicKeyOf(signingSecret) });
  const { chainId } = await identity(seatByAddressChangeOf(terms.invite), salt);
  return {
    invited: signSeatInvitation({ ...terms, proposal: String(chainId).toLowerCase() as Hex }, signingSecret),
    salt
  };
};

/** Invites one person waiting for a seat as far as this device can: checked (`waitingHere`), raised at the address their
 * wallet signed, approved like any change; the invitee takes the seat, and is admitted here once the chain holds it. */
export async function seatSignerOnDevice(
  doors: GovernanceDoors & { readonly roster: RosterDoors },
  input: {
    companyKeys: KeysHeld;
    signerId: string;
    readOut: string;
    /** This seat as an inviter record, carried in the proposal that seats the person; one added from a code holds no other. */
    inviter?: Inviter;
    /** The rights the seat will carry, hex; its address and salt are the ones the person's own wallet signed. */
    invite: { scope: string };
    /** The account's own function making an address from a coin key and a salt: the signed address is worked out again with it. */
    inviteAddressOf: InviteAddressOf;
  }
): Promise<GovernedOutcome> {
  if ('threshold' in input.invite && input.invite.threshold !== undefined)
    throw new InvitationNotBound(SEAT_BY_LEAF_SETS_NO_THRESHOLD);
  const payload = await waitingFor(doors, input.signerId, input.readOut);
  const leaf = payload.leafCommitment.toLowerCase();
  if (payload.invited === undefined) {
    throw new InvitationNotBound(
      'This seat request carries no invitation a seat signed, so nothing was raised. Withdraw it, and ' +
        'invite the person again from the device of a seated signer who may invite.'
    );
  }
  /* The chain seats whoever holds the address the proposal names, so it is the one the person's own wallet signed. */
  const signed = seatAddressSignedFor(
    payload.seatAddress,
    payload.opening?.walletKey,
    doors.accountId,
    leaf,
    input.inviteAddressOf
  );
  if (typeof signed === 'string') throw new InvitationNotBound(NO_SIGNED_ADDRESS_TO_RAISE);
  /* The invitation carries the leaf, the address and the proposal, signed by this seat, and is raised by the one raise
   * step, held to the rules of an invitation by address before anything is raised. */
  const invite = { address: signed.address, salt: signed.salt, scope: input.invite.scope };
  const { invited, salt } = await invitationForTheLeaf(
    payload.invited,
    leaf,
    invite,
    doors.material.signingSecret as Hex,
    proposalIdentityOn(doors.builder)
  );
  /* A seat the chain already holds, taken by the invitee before this device admitted them, is only admitted. */
  const held = doors.records === undefined ? false : (await doors.records.directory()).holders.seats.includes(leaf);
  /*
   * Every approval opens the proposal again: it holds the invitation to the payload the record carries, and the
   * person waiting to the opening of their leaf, with this device's own vault worker.
   */
  const outcome: GovernedOutcome = held
    ? { state: 'done', round: null }
    : await raiseTheSeatHere(doors, {
        viewingKey: input.companyKeys,
        invited,
        salt,
        name: payload.name,
        byItsProposal: false,
        ...(input.inviter === undefined ? {} : { inviter: input.inviter }),
        body: { signerId: input.signerId, coinPublicKey: signed.coinPublicKey },
        before: async () => {
          await waitingFor(doors, input.signerId, input.readOut);
          await refuseAnAddressSeatedOrInvited(doors, input.companyKeys, input.inviteAddressOf, signed, leaf, 'raised');
        }
      });
  if (outcome.state !== 'done') return outcome;
  await admitSignerHere(doors.roster, { signerId: input.signerId, readOut: input.readOut });
  return outcome;
}

/** Why a proposal named is not one to seat a leaf this device opens, and what clears it. */
const NO_SEAT_BY_LEAF =
  'The company holds no proposal to seat a person who joined by a link or a code under that name that ' +
  'this device can open, so nothing was approved. Nothing was sent. Reload the page.';

/** The proposal `proposal` names, read as one to seat a leaf (`addSignerByLeafIn`), or refused before anything else is read. */
const filedByLeaf = async (
  doors: GovernanceDoors,
  viewingKey: KeysHeld,
  proposal: string
): Promise<AddSignerByLeaf> => {
  if (!doors.service.sealedProposals) {
    throw refusedBeforeSending(
      new NotOpenedOnThisDevice(
        "This page cannot read the company's proposals, so it cannot approve this one. Reload the page " +
          'to get the current version. Nothing was sent.'
      )
    );
  }
  const rec = ((await doors.service.sealedProposals(doors.accountId)) as readonly SealedProposal[]).find(
    (p) => p.id === proposal
  );
  const body = rec === undefined ? null : addSignerByLeafIn(rec, doors.accountId, viewingKey);
  if (body === null) throw refusedBeforeSending(new InvitationNotBound(NO_SEAT_BY_LEAF));
  return body;
};

/** An invitation's terms as the person waiting accepted them: less the leaf, the address and the proposal a raising seat signs in. */
const acceptedTermsOf = (t: SeatInvitationTerms): string => {
  const { leaf: _leaf, invite: _invite, proposal: _proposal, ...accepted } = t;
  return canonical(accepted);
};

/** Why a proposal to seat a leaf is refused when its terms are not the ones the person waiting accepted, and what clears it. */
const NOT_THE_WAITING_PERSONS =
  'The proposal the company holds under that name is not the invitation the person waiting accepted ' +
  '(its company or invitation differs), so nothing was approved. Nothing was sent. Do not approve it: ask the seat ' +
  "that raised it to withdraw it, and raise the person's seat again from the device of a seated signer who may invite.";

/* Refuses a proposal to seat a leaf that is not for the person waiting (`linkInvitationRefusal`, as every approver reads
 * it), or whose other terms are not the ones they accepted; gives the address their own wallet signed. */
const refuseALeafNotTheWaitingPersons = (
  accountId: string,
  body: AddSignerByLeaf,
  payload: PendingSignerPayload,
  inviteAddressOf: InviteAddressOf
): SeatAddress => {
  const why = linkInvitationRefusal(accountId, body.invited, payload, inviteAddressOf);
  if (why !== null) throw new InvitationNotBound(why);
  if (payload.invited === undefined || acceptedTermsOf(payload.invited.terms) !== acceptedTermsOf(body.invited.terms)) {
    throw refusedBeforeSending(new InvitationNotBound(NOT_THE_WAITING_PERSONS));
  }
  const signed = seatAddressSignedFor(
    payload.seatAddress,
    payload.opening?.walletKey,
    accountId,
    payload.leafCommitment,
    inviteAddressOf
  );
  /* `linkInvitationRefusal` has just held the same address; this only hands it on. */
  if (typeof signed === 'string') throw refusedBeforeSending(new InvitationNotBound(NOT_THE_WAITING_PERSONS));
  return signed;
};

/** What a seat approving a proposal to seat a leaf confirms first: the proposal, and the fingerprint of the waiting
 * person's keys to compare by eye, once the request passes every check `waitingHere` makes. Sends nothing. */
export async function seatByLeafToConfirmHere(
  doors: GovernanceDoors & { readonly roster: RosterDoors },
  input: { readonly viewingKey: KeysHeld; readonly proposal: string; readonly inviteAddressOf: InviteAddressOf }
): Promise<{ readonly proposal: AddSignerByLeaf; readonly fingerprint: string }> {
  const body = await filedByLeaf(doors, input.viewingKey, input.proposal);
  const read = await rosterHere(doors.roster);
  const box = read.sealed.pendingSigners.find((p) => p.id === body.signerId);
  let fingerprint = '';
  try {
    if (box !== undefined)
      fingerprint = seatRequestFingerprint(
        answerOpenedWith<PendingSignerPayload>(doors.roster.viewingKey, box.sealed, read.sealed.id).value
      );
  } catch {
    /* A request that does not open has no fingerprint: `waitingHere` opens it again just below and refuses it by name. */
  }
  const { payload } = await waitingHere(
    read.sealed,
    read.account,
    doors.roster.viewingKey,
    body.signerId,
    fingerprint,
    seatingOf(read, doors.roster.reads)
  );
  refuseALeafNotTheWaitingPersons(doors.accountId, body, payload, input.inviteAddressOf);
  return { proposal: body, fingerprint: seatRequestFingerprint(payload) };
}

/** Approves, from another seat, a proposal to seat a person who joined by a link or a code, once the person and its
 * invitation pass every check; only the proposal the chain already holds is approved, never raised or signed again. */
export async function approveSeatByLeafOnDevice(
  doors: GovernanceDoors & { readonly roster: RosterDoors },
  input: {
    readonly viewingKey: KeysHeld;
    readonly proposal: string;
    readonly readOut: string;
    readonly inviteAddressOf: InviteAddressOf;
  }
): Promise<GovernedOutcome> {
  const body = await filedByLeaf(doors, input.viewingKey, input.proposal);
  const held = async (): Promise<SeatAddress> =>
    refuseALeafNotTheWaitingPersons(
      doors.accountId,
      body,
      await waitingFor(doors, body.signerId, input.readOut),
      input.inviteAddressOf
    );
  await held();
  return raiseTheSeatHere(doors, {
    viewingKey: input.viewingKey,
    invited: body.invited,
    salt: body.proposalSalt,
    name: body.invited.terms.name,
    byItsProposal: false,
    approveOnly: body.chainId,
    ...(body.inviter === undefined ? {} : { inviter: body.inviter }),
    body: { signerId: body.signerId },
    before: async () => {
      await refuseAnAddressSeatedOrInvited(
        doors,
        input.viewingKey,
        input.inviteAddressOf,
        await held(),
        String(body.invited.terms.leaf),
        'approved'
      );
    }
  });
}
