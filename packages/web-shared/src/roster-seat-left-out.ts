/** The seats the chain holds that a roster leaves out, and whether someone invited waits for each: a roster is refused for one nobody does. */
import { answerOpenedWith } from '../../../src/core/answer-opened.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import { invitationsByAddressIn, seatInvitationIn } from '../../../src/core/proposal-filing.js';
import { type RosterWitnesses, seatsStaying as stayingIn } from '../../../src/core/roster-record.js';
import { refuseASeatKeyNotFromTheInvitee } from '../../../src/core/seat-invite-proof.js';
import type { Account, PendingSignerPayload, SealedAccount, SealedProposal, Signer } from '../../../src/core/types.js';
import type { DirectorySeat } from '../../../src/midnight/seat-directory.js';
import { signedByASeatHeld } from './invitation-signed-by-a-seat.js';
import { classOf, ROSTER_CHECK, RosterNotBelieved, type RosterReadHeld } from './roster-not-believed.js';
import { seatingRefusedHolding } from './roster-seating-refused.js';
import { aReadNotMade, PROPOSALS_NOT_READ, SEAT_READ_STOP, seatsTakenAsked } from './seat-not-read-on-the-chain.js';
import { invitationRefusalHere, type SeatingReads } from './seat-request-here.js';
import { type directoryHere, passedOverSaid } from './vault-page-doors.js';

/** A proposal as the service serves it, enough to open the invitation an add-signer proposal carries. */
export type ProposalOpened = Pick<SealedProposal, 'accountId' | 'sealed'> & Partial<Pick<SealedProposal, 'keyEpoch'>>;

/** Why a waiting request was not read as waited for, when it was refused rather than stopped by a throw. */
const INVITATION_REFUSED = 'invitation-refused';

/** A roster with a seat it leaves out, read while the chain or the company's proposals could not be read: nothing is built from it until a read is made. */
const CHAIN_UNREAD =
  "This page could not check the network for a signer who took a seat the company's list leaves out. Nothing was changed. " +
  'Reload the page to check again.';

/** The same, where the person's wallet names no indexer to read the network through: reading again cannot resolve it. */
const NO_INDEXER_TO_READ =
  'Your wallet did not name the indexer it reads the network through, so whether someone invited to the company waits ' +
  'for a seat its roster leaves out was not read, and nothing is built from the roster. Open your wallet, check its network, and reload the page.';

/** A roster with a seat it leaves out, while the network shows a seating this device must not tell as any seat: reading again shows the same. */
const SEATING_REFUSED =
  'The network shows a seat taken on an invitation that this device cannot tie to that one invitation, so whether someone ' +
  "invited waits for a seat the company's roster leaves out was not decided, and nothing is built from the roster. Reading again will not " +
  'change it: the company removes the seat it did not mean, then reads again.';

/**
 * The seats the chain holds that someone invited is waiting for, each held to what an approving device holds it to.
 * Warning: a read that failed adds a stop word to `stopped` and no seat; a read not made is never nobody waiting.
 */
export const seatsWaitedFor = async (
  sealed: SealedAccount,
  viewingKey: KeysHeld,
  seating: SeatingReads,
  entered: readonly DirectorySeat[],
  proposals: (() => Promise<readonly ProposalOpened[]>) | undefined,
  stopped: string[]
): Promise<Set<string>> => {
  const seats = new Set<string>();
  const admitted = (leaf: string): boolean => entered.some((x) => x.seat.toLowerCase() === leaf);
  for (const box of sealed.pendingSigners ?? []) {
    try {
      const { value: payload, key } = answerOpenedWith<PendingSignerPayload>(viewingKey, box.sealed, sealed.id);
      refuseASeatKeyNotFromTheInvitee(key, sealed.id, payload);
      const leaf = payload.leafCommitment.toLowerCase();
      if (admitted(leaf)) continue;
      if ((await invitationRefusalHere(sealed, box, payload, seating)) === null) seats.add(leaf);
      else stopped.push(INVITATION_REFUSED);
    } catch (e) {
      /* Such a request waits for no seat on this read. */
      stopped.push(classOf(e));
    }
  }
  const unanswered = seating.onTheChain
    .map((x) => x.toLowerCase())
    .filter((leaf) => !seats.has(leaf) && !admitted(leaf));
  /* The proposals are asked for only when a seat the chain holds is neither admitted nor answered for. */
  let served: readonly ProposalOpened[] = [];
  if (unanswered.length > 0 && proposals !== undefined) {
    try {
      served = await proposals();
    } catch {
      stopped.push(PROPOSALS_NOT_READ);
    }
  }
  for (const leaf of Array.isArray(served) ? unanswered : []) {
    const invited = seatInvitationIn(served, sealed.id, viewingKey, leaf);
    if (invited !== null && invited.terms.company === sealed.id && signedByASeatHeld(invited, seating.seats, true))
      seats.add(leaf);
  }
  /* A seat taken by address is waited for when the account's history shows it is the one an invitation's own proposal took. */
  const byAddress =
    Array.isArray(served) && unanswered.some((leaf) => !seats.has(leaf))
      ? invitationsByAddressIn(served, sealed.id, viewingKey).filter(
          (x) => x.terms.company === sealed.id && signedByASeatHeld(x, seating.seats, true)
        )
      : [];
  if (byAddress.length > 0) {
    let took: Readonly<Record<string, string | null>> = {};
    try {
      took = await seatsTakenAsked(
        seating.invitedSeats,
        byAddress.map((x) => x.terms.proposal!.toLowerCase())
      );
    } catch (e) {
      stopped.push(classOf(e));
    }
    for (const x of byAddress) {
      const leaf = took[x.terms.proposal!.toLowerCase()]?.toLowerCase();
      if (leaf !== undefined && unanswered.includes(leaf)) seats.add(leaf);
    }
  }
  return seats;
};

/** The seats the chain holds that no seated entry of `signers` names and nobody invited to them waits for. */
export const unnamedIn = (
  signers: readonly Signer[],
  seatsOnTheChain: readonly string[],
  waited: ReadonlySet<string>
): string[] =>
  [...new Set(seatsOnTheChain.map((x) => x.toLowerCase()))].filter(
    (seat) =>
      !waited.has(seat) &&
      !signers.some((x) => x.status === 'active' && (x.leafCommitment ?? '').toLowerCase() === seat)
  );

/** Refuses a roster that leaves out a seat the chain holds that nobody invited waits for, or whose waiting was not read. */
export const refuseASeatLeftOut = (
  opened: Account,
  witnesses: RosterWitnesses,
  waited: ReadonlySet<string>,
  stopped: readonly string[],
  held: RosterReadHeld,
  read: Awaited<ReturnType<typeof directoryHere>>
): void => {
  const missing = unnamedIn(opened.signers, stayingIn(witnesses), waited);
  if (missing.length > 0 && stopped.includes(SEAT_READ_STOP.refused))
    throw seatingRefusedHolding(
      new RosterNotBelieved(SEATING_REFUSED, null, null, { check: ROSTER_CHECK.seatingRefused, stoppedBy: stopped }),
      held,
      missing
    );
  if (missing.length > 0 && aReadNotMade(stopped)) {
    throw new RosterNotBelieved(
      stopped.includes(SEAT_READ_STOP.noIndexer) ? NO_INDEXER_TO_READ : CHAIN_UNREAD,
      null,
      null,
      { check: ROSTER_CHECK.chainUnread, stoppedBy: stopped }
    );
  }
  if (missing.length > 0) {
    const over = passedOverSaid(read);
    throw new RosterNotBelieved(
      `This device does not believe the company's roster it was given (it has no entry for ` +
        `${missing.length} seat(s) the company's account holds on the chain, so it leaves a signer out). Nothing is ` +
        `built from it. ${over === null ? 'Ask a signer of the company to open it on their own device.' : `The way past it: ${over}.`}`,
      held,
      null,
      { check: ROSTER_CHECK.seatUnnamed, stoppedBy: stopped }
    );
  }
};
