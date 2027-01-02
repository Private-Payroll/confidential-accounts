/** Withdrawing somebody waiting for a seat: signed here and sent once no proposal could still seat them,
 * as read from the chain by the person's own wallet and from records that show no proposal left out. */
import { seatProposalsFor } from 'vaults-core/core/add-signer-filing.js';
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import { openedWithAnyKey } from 'vaults-core/core/company-key.js';
import { signWithdrawal } from 'vaults-core/core/invitation.js';
import { raiseMayStillLandAt, seatStillProposedFor } from 'vaults-core/core/proposal-filing.js';
import { openFromInbox } from 'vaults-core/core/sealed-records.js';
import type { PendingSignerPayload, SealedAccount, SealedProposal } from 'vaults-core/core/types.js';

import { raisesStillHolding, sittingSigningKeysIn } from './filed-raise-still-holds.js';
import {
  type InvitingSeat,
  refuseASeatThatMayNotInvite,
  SeatMayNotInvite,
  writtenOrRefused
} from './invitation-refusals.js';
import type { CompanyWrites } from './records-source.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';
import { kindAsked, listedHere } from './vault-page-doors.js';

/** What this device reads to withdraw a seat request: the company's inbox and proposals, and the chain's seats now. */
export interface WaitingReads {
  readonly sealed: SealedAccount;
  readonly proposals: readonly SealedProposal[];
  /** Every seat the company's account holds now, as this person's own wallet read it. */
  readonly onTheChain: readonly string[];
  /** The ids of every proposal the company's account holds open now, approved or not, as this device's own read of the chain gives them. */
  readonly openOnTheChain: readonly string[];
}

/** Withdraws a waiting seat request, signed by this seat; refused while a proposal could still seat them.
 * Refused too for a seat that may not invite, or a request that does not carry the name the person was shown. */
export async function withdrawWaitingSignerHere(
  company: { readonly id: string; readonly companyKeys: KeysHeld },
  seat: Pick<InvitingSeat, 'signingSecret' | 'held' | 'statement'>,
  signerId: string,
  reads: WaitingReads,
  writes: CompanyWrites,
  named: string
): Promise<void> {
  refuseASeatThatMayNotInvite(seat);
  if (!reads.onTheChain.some((x) => x.toLowerCase() === seat.statement.seat.toLowerCase())) {
    throw new SeatMayNotInvite("Your seat is not one the company's account holds now, so it withdraws nobody.");
  }
  const box = reads.sealed.pendingSigners.find((p) => p.id === signerId);
  if (box === undefined)
    throw new Error('That person is no longer waiting for a seat. Reload the page. Nothing was signed or sent.');
  /* Any key this device holds reads which invitation a request answers: withdrawing one believes nothing in it. */
  const waiting = openedWithAnyKey(company.companyKeys, (key) =>
    openFromInbox<PendingSignerPayload>(box.sealed, company.id, key)
  );
  const invitation = waiting.invited?.terms.invitation;
  if (![waiting.name, waiting.invited?.terms.name].some((x) => x !== undefined && x.trim() === named.trim())) {
    throw new Error(
      `This request is not the person you were shown: it is ${waiting.name}'s. Reload the page and check who you withdraw. ` +
        'Nothing was signed or sent.'
    );
  }
  if (invitation === undefined) {
    throw new Error(
      'This seat request names no invitation, so it cannot be withdrawn by its invitation. Nothing was signed or sent.'
    );
  }
  if (seatStillProposedFor(reads.proposals, company.id, company.companyKeys, signerId, reads.openOnTheChain)) {
    throw new Error(
      'A proposal to seat this person is still open, and could still seat them. Withdraw that proposal first. ' +
        'Nothing was signed or sent.'
    );
  }
  /* The leaf travels with it, so the service can tell a request for a seat the chain already holds from one filed late, and lets only the late one go. */
  const withdrawal = signWithdrawal(
    { company: company.id, signerId, invitation, leaf: waiting.leafCommitment },
    seat.signingSecret
  );
  await writtenOrRefused(writes, company.id, { to: 'signer-withdrawn', signer: signerId, body: { withdrawal } });
}

/** Where this device reads what a withdrawal needs; one that cannot read the proposals or their standing withdraws
 * nobody. */
export interface WithdrawalReads {
  readonly directory: CompanyRecordsHere['directory'];
  readonly proposals?: CompanyRecordsHere['proposals'];
  readonly roundsOnChain?: CompanyRecordsHere['roundsOnChain'];
  /** The time of the newest block, in milliseconds, at the indexer this device reads the chain from. */
  readonly chainTime?: () => Promise<number>;
}

/** Why nobody is withdrawn when the chain's time cannot be read while a proposal to seat them waits to be raised. */
export const WITHDRAWAL_TIME_NOT_READ =
  "the network's time could not be read to tell whether a proposal to seat this person, written down " +
  'but not yet on the network, may still reach it. Nothing was signed or sent. Try again in a minute.';

/** Why nobody is withdrawn when the chain's read leaves out a proposal to seat them: an unread one may be open. */
export const WITHDRAWAL_ROUND_NOT_READ =
  'where a proposal to seat this person stands on the network was not read, so it may still seat them. ' +
  'Nothing was signed or sent. Try again in a minute.';

/**
 * What withdrawing `signerId` is judged on: the proposals, the chain's seats, and every proposal that could still seat
 * them. Throws when the chain, a standing or the chain's time cannot be read, so no one acts on a guess.
 */
export async function withdrawalReadsHere(
  reads: WithdrawalReads,
  sealed: SealedAccount,
  accountId: string,
  viewingKey: KeysHeld,
  signerId: string
): Promise<WaitingReads> {
  if (reads.proposals === undefined || reads.roundsOnChain === undefined) {
    throw new Error(
      "this device cannot read the company's proposals and the chain's standing of them, so nobody was withdrawn. Reload the page."
    );
  }
  const here = await reads.directory(kindAsked('proposal'));
  const listed = listedHere(here, 'proposal', await reads.proposals(), 'proposal');
  const proposals = [...listed, ...listed.setAside];
  const onTheChain = here.holders.seats.map((x) => x.toLowerCase());
  const proposed = seatProposalsFor(proposals, accountId, viewingKey, signerId);
  if (proposed.length === 0) return { sealed, proposals, onTheChain, openOnTheChain: [] };
  const rounds = await reads.roundsOnChain(proposed.map((x) => x.chainId));
  if (proposed.some((x) => rounds[x.chainId] === undefined)) throw new Error(WITHDRAWAL_ROUND_NOT_READ);
  const heldOf = (id: string) => rounds[id]?.held;
  const open = proposed.filter((x) => heldOf(x.chainId) === 'open' || heldOf(x.chainId) === 'cleared');
  const sitting = sittingSigningKeysIn(here, new Set(onTheChain));
  const filed = proposed.filter(
    (x) => heldOf(x.chainId) === 'never' && x.filedBy !== undefined && sitting.has(x.filedBy)
  );
  /* Up to its raise-by time whatever its date: the device that wrote it down still raises it until then, even from a clock running ahead. */
  const holding = await raisesStillHolding(filed, reads.chainTime, raiseMayStillLandAt);
  if (holding === 'time-not-read') throw new Error(WITHDRAWAL_TIME_NOT_READ);
  return { sealed, proposals, onTheChain, openOnTheChain: [...open, ...holding].map((x) => x.chainId) };
}
