/** An approval of a proposal, built and sent from this device once the page, the records and the chain agree on it. */
import type { KeysHeld } from '../../../src/core/company-key.js';
import { causesOf } from '../../../src/midnight/wallet-sdk-failure.js';
import type { RoundChangeOnTheWire } from './governed-call-builder.js';
import {
  filerHere,
  type GovernedCallDoors,
  onChainHere,
  opensFor,
  type RoundOnThePage,
  theRoundAsked,
  waitFor
} from './governed-call-on-device.js';
import { handedOver } from './hand-over.js';
import { refuseWhatALeaverFiledHere } from './seats-leaving-here.js';

/** An error the compiled contract threw, known by the mark its runtime's `CompactError` carries, without loading the runtime. */
const compactRefusal = (at: unknown): at is Error =>
  at instanceof Error && 'isCompactError' in at && at.isCompactError === true;

/** The contract's own refusal when a proposal is carried out with fewer approvals than the account asks for it now. */
export const NOT_ENOUGH_APPROVALS = 'failed assert: not enough approvals yet';

/**
 * Whether a refusal is the chain's: the proposal has fewer approvals than the account asks for it now. A vault's
 * spending policy, or a signer removed since the proposal was raised, can ask more than the proposal named.
 */
export const notEnoughApprovalsYet = (e: unknown): boolean =>
  causesOf(e).some((at) => compactRefusal(at) && at.message === NOT_ENOUGH_APPROVALS);

/** A proposal withdrawn while this device's approval of it was on its way: sent, and closed, so nothing is left to do. */
export class WithdrawnWhileSent extends Error {
  readonly nothingWasSent = false;
  constructor() {
    super(
      'this proposal was withdrawn while this approval was being sent. Your approval was sent, and the proposal is closed, ' +
        'so there is nothing more to approve.'
    );
    this.name = 'WithdrawnWhileSent';
  }
}

/** A device asked only to approve found no proposal raised on the chain to approve: nothing was sent. */
export class NothingToApprove extends Error {
  readonly nothingWasSent = true;
  constructor() {
    super(
      'The company holds no proposal raised on the chain for this change that this device was asked to approve, so nothing ' +
        'was approved. Nothing was sent. Reload the page: it may have been withdrawn, or not raised yet.'
    );
    this.name = 'NothingToApprove';
  }
}

/** Nothing left for this seat to approve, and nothing sent: its approval already `counted` (a raise counts its raiser's),
 * or the proposal `carried-out`, so for a seat offered by address Finish adding is what is owed. */
export class ApprovalNotOwed extends Error {
  readonly nothingWasSent = true;
  constructor(readonly why: 'counted' | 'carried-out') {
    super(
      why === 'counted'
        ? 'The network already counts your approval of this proposal, so nothing was approved again. Nothing was sent.'
        : 'The network has already carried this proposal out, so there is nothing left to approve. Nothing was sent.'
    );
    this.name = 'ApprovalNotOwed';
  }
}

/**
 * One approval, proved here for the proposal this device opened and the page showed, and sent; a change to the company
 * or an approval the chain already counts is refused before anything is built.
 */
export async function approveOnDevice(
  doors: GovernedCallDoors,
  input: { round: RoundOnThePage; viewingKey: KeysHeld }
): Promise<RoundOnThePage> {
  const done = await approveHere(doors, input, false);
  if (done.counted) throw new ApprovalNotOwed('counted');
  return done.round;
}

/** An approval as `approveOnDevice` builds it, a governance change's only from `governOnDevice`; `counted` when the chain
 * already held this seat's approval, so nothing was built or sent. */
export async function approveHere(
  doors: GovernedCallDoors,
  input: {
    round: RoundOnThePage;
    viewingKey: KeysHeld;
    /** For a governance change: what it changes and its salt, which the approval is refused unless it matches. */
    of?: { governance: RoundChangeOnTheWire; proposalSalt: string };
  },
  aChangeCheckedHere: boolean
): Promise<{ readonly counted: boolean; readonly round: RoundOnThePage }> {
  const { service } = doors;
  const named = theRoundAsked(await service.standing(input.round.id), input.round.id);
  /* The proposal proved is the one the person was shown, or nothing is built. */
  if (String(named.chainId).toLowerCase() !== String(input.round.chainId).toLowerCase()) {
    throw new Error('the company now names another proposal than the one shown here. Nothing was built or sent.');
  }
  const opened = await opensFor(doors)(input.round.id, input.viewingKey, false);
  if (String(opened.chainId).toLowerCase() !== String(input.round.chainId).toLowerCase()) {
    throw new Error(
      "the company's record of this proposal does not match the proposal on this page. Nothing was built or " +
        'sent. Reload the page and try again. If it happens again, do not approve it.'
    );
  }
  if (input.round.summary !== undefined && opened.summary !== input.round.summary) {
    throw new Error(
      "the company's record of this proposal says something different from what this page shows. Nothing " +
        'was built or sent. Reload the page and try again. If it happens again, do not approve it.'
    );
  }
  if (opened.governance !== undefined && !aChangeCheckedHere) {
    throw new Error(
      'this proposal changes the company - who is seated, or how many approvals are needed - and such a change ' +
        'is approved where it is made, where this device first checks what it does. Nothing was built or sent.'
    );
  }
  /* A change is checked for who filed it where it is made (`governOnDevice`); a run is checked here. */
  if (!aChangeCheckedHere) await refuseWhatALeaverFiledHere(doors, input.viewingKey, input.round.id, opened);
  doors.progress?.('reading-the-chain');
  /* Whether this seat's approval is already counted is the chain's answer, never the service's. */
  const before = await onChainHere(doors, named);
  if (before.approvedHere === undefined) {
    throw new Error(
      'whether your approval of this proposal is already counted was not read from the chain, so nothing was built or ' +
        'sent. Reload the page and try again.'
    );
  }
  /*
   * Closed on the chain, it is owed no approval: the chain keeps this seat's approval marker after it closes, so an
   * approval already counted is never read from a closed proposal, and nothing is built for one.
   */
  if (before.status === 'executed') throw new ApprovalNotOwed('carried-out');
  if (before.status !== 'open') throw new NothingToApprove();
  if (before.approvedHere) return { counted: true, round: before };
  const chain = await service.callState(doors.accountId);
  doors.progress?.('building');
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    order: { circuit: 'approve', proposal: opened.chainId, ...(input.of === undefined ? {} : { of: input.of }) },
    material: doors.material,
    chain,
    opened
  });
  doors.progress?.('sending');
  const answer = await handedOver(doors.handOver, {
    tx,
    call: { kind: 'account-call', contract: chain.account, circuit: 'approve' },
    viaService: () => service.approve(input.round.id, { tx, filer: filerHere(doors) }),
    after: () => service.standing(input.round.id)
  });
  const sent = await onChainHere(doors, theRoundAsked(answer, input.round.id, opened.chainId));
  /* This seat's own approval, never a count another signer's approval can also raise, or the proposal closed. */
  const seen = (r: RoundOnThePage) => r.approvedHere === true || r.status !== 'open';
  const now = seen(sent) ? sent : await waitFor(doors, 'your approval', input.round.id, seen, sent);
  if (now.status === 'cancelled') throw new WithdrawnWhileSent();
  return { counted: false, round: now };
}
