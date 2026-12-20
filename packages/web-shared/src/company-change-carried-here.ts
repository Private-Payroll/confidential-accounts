/** A governance change's approval by this seat and its carrying out at its bar, from this device. */
import type { AccountGovernance } from 'midnight-identity/profile/records-key';

import type { Hex } from '../../../src/core/crypto.js';
import { thresholdCarryBar } from '../../../src/core/vault-approvers.js';
import type {
  ChangeCheck,
  GovernanceDoors,
  GovernedChangeAsked,
  GovernedOutcome,
  GovernedThroughTheRecords,
  RoundHere
} from './company-change-on-device.js';
import type { OpenedRound } from './governed-call-builder.js';
import {
  type CarryCircuit,
  closedOnTheChainHere,
  closesOnRecord,
  counted,
  filerHere,
  type GovernedCallDoors,
  type RoundOnThePage,
  standingHere,
  theRoundAsked
} from './governed-call-on-device.js';
import { handedOver, refusedBeforeSending } from './hand-over.js';
import { carryOrderHere } from './material-made-here.js';
import { ApprovalNotOwed, approveHere } from './proposal-approved-on-device.js';

/** The circuit that carries each change out. */
const CARRIED_BY: Readonly<Record<GovernedThroughTheRecords['kind'], CarryCircuit | null>> = {
  'add-signer': null,
  'remove-signer': 'removeSignerAndSetThreshold',
  threshold: 'setThreshold',
  'vault-threshold': 'setVaultThreshold',
  'spending-policy': 'setPolicy',
  'policy-bar': 'setPolicyBar',
  'pay-key': 'rotateCompanyKeys'
};

/**
 * The invitation to a seat is open on the chain and can never seat anyone: a signer was removed or replaced since it was
 * raised, so the account refuses the seat it offers (`requireApproved`). Nothing was approved or sent.
 */
export class InvitationOutrun extends Error {
  readonly nothingWasSent = true;
  constructor() {
    super(
      'a signer was removed or replaced since this invitation was raised, so it can no longer seat anyone. Nothing was ' +
        'approved or sent. Withdraw it, and invite the person again.'
    );
    this.name = 'InvitationOutrun';
  }
}

/**
 * Whether the chain's count for a governance proposal meets the bar it is carried out at, read from the person's own
 * wallet and never below the approvals it held when raised. Only whether to try: the chain refuses one short of its bar.
 */
const meetsTheBar = async (
  doors: GovernedCallDoors,
  round: RoundOnThePage,
  change: GovernedThroughTheRecords,
  bar?: (held: AccountGovernance) => number
): Promise<boolean> => {
  if (doors.records === undefined) return false;
  const held = (await doors.records.directory()).holders;
  if (!Number.isSafeInteger(held?.seatBar) || held.seatBar < 1) {
    throw refusedBeforeSending(
      new Error(
        "your wallet's read of the company's account did not say how many approvals a change of who is seated needs, " +
          'so this device cannot say whether the proposal has the approvals it needs. Nothing was sent. Reload the page.'
      )
    );
  }
  const needed =
    bar !== undefined
      ? bar(held)
      : change.kind === 'add-signer' || change.kind === 'remove-signer'
        ? held.seatBar
        : change.kind === 'vault-threshold'
          ? thresholdCarryBar(
              { kind: 'vaultThreshold', vault: change.vault as Hex, threshold: Number(change.threshold) },
              held
            )
          : held.approvals;
  const asked = String(round.chainId).toLowerCase();
  const onChain =
    doors.records.roundsOnChain === undefined ? undefined : (await doors.records.roundsOnChain([asked]))[asked];
  return counted(round) >= Math.max(needed, onChain?.needed ?? 0);
};

/** This seat's approval of a change where it owes one, its raise being its approval. Returns where the proposal stands
 * after it, tagged so nothing the service sent reads as an outcome. */
export async function approvedByThisSeatHere(
  doors: GovernanceDoors,
  input: GovernedChangeAsked,
  check: ChangeCheck,
  live: RoundHere,
  raisedHere: boolean
): Promise<{ readonly approved: RoundOnThePage } | { readonly waiting: GovernedOutcome }> {
  let { round } = live;
  const { opened } = live;
  const of = { governance: input.change, proposalSalt: opened.salt };
  /* The raise is checked as the chain holds it, as an approval of it would be. */
  if (raisedHere) await check(opened, round.id);
  /* A seat that raised it here has nothing more to approve; one resuming, or another seat, approves. */
  if (!raisedHere && input.change.kind === 'add-signer' && round.outrun === true) throw new InvitationOutrun();
  if (!raisedHere && !(await meetsTheBar(doors, round, input.change, input.bar))) {
    if (input.carryOnly === true) return { waiting: { state: 'waiting-for-approvals', round } };
    await check(opened, round.id);
    const done = await approveHere(doors, { round, viewingKey: input.viewingKey, of }, true);
    if (!done.counted) {
      round = done.round;
    } else {
      /* Asked only to approve, an approval the chain already counts is refused as owed nothing, never told as sent. */
      if (input.approveOnly !== undefined) throw new ApprovalNotOwed('counted');
      round = await standingHere(doors, round.id, round.chainId);
    }
  }
  return { approved: round };
}

/** A change at its bar carried out from this device, checked again first; one short of its bar waits for approvals,
 * and an invitation waits for the invitee. */
export async function carriedOutHere(
  doors: GovernanceDoors,
  input: GovernedChangeAsked,
  check: ChangeCheck,
  opened: OpenedRound,
  round: RoundOnThePage
): Promise<GovernedOutcome> {
  const { service } = doors;
  if (!(await meetsTheBar(doors, round, input.change, input.bar))) return { state: 'waiting-for-approvals', round };
  const carryCircuit = CARRIED_BY[input.change.kind];
  if (carryCircuit === null) return { state: 'waiting-for-the-invitee', round };
  if (input.stopBeforeCarry === true) return { state: 'ready-to-carry', round };
  if (!service.carry)
    throw refusedBeforeSending(
      new Error('This page cannot carry out proposals. Reload the page to get the current version. Nothing was sent.')
    );
  await check(opened, round.id);
  await input.beforeCarry?.(opened, round);
  /* What carries it out is made here, from the proposal as this device opened it. */
  const order = input.carry === undefined ? carryOrderHere(opened) : input.carry(opened);
  const carried = order as { circuit?: string; proposal?: string };
  if (
    carried.circuit !== carryCircuit ||
    String(carried.proposal).toLowerCase() !== String(round.chainId).toLowerCase()
  ) {
    throw new Error(
      "the company's record of this proposal is not the change asked for here. Nothing was built or sent. " +
        'Reload the page and try again.'
    );
  }
  doors.progress?.('reading-the-chain');
  const chain = await service.callState(doors.accountId);
  doors.progress?.('building');
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    order,
    material: doors.material,
    chain,
    opened
  });
  doors.progress?.('sending');
  const carry = service.carry;
  const done = theRoundAsked(
    await handedOver(doors.handOver, {
      tx,
      call: { kind: 'account-call', contract: chain.account, circuit: carryCircuit },
      viaService: () => carry(round.id, { tx, circuit: carryCircuit, filer: filerHere(doors) }),
      before: async () => {
        closesOnRecord(service);
      },
      after: () => closedOnTheChainHere(doors, round.id, round.chainId, 'carried')
    }),
    round.id,
    round.chainId
  );
  return { state: 'done', round: done };
}
