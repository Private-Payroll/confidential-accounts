/** The refusals a change to the company meets on this device before each send. */
import type { Hex } from '../../../src/core/crypto.js';
import {
  type BandInForce,
  type GovernanceChange as VaultCheckChange,
  policyChangeRefusal,
  refusalSaid,
  refuseLeavingAVaultShort,
  type SeatRights,
  type SeatThresholdChange,
  seatThresholdRefusal,
  thresholdCounted
} from '../../../src/core/vault-approvers.js';
import type {
  ChangeCheck,
  GovernanceDoors,
  GovernedChangeAsked,
  GovernedThroughTheRecords
} from './company-change-on-device.js';
import { foundedOnChainHere, FOUNDING_ASKED } from './founding-seat-here.js';
import { refusedBeforeSending } from './hand-over.js';
import { removalApproversHere } from './removal-approvers-here.js';
import { NotOpenedOnThisDevice } from './round-opened-here.js';
import { refuseABarRaisedDuringARemoval, refuseWhatALeaverFiledHere } from './seats-leaving-here.js';
import { directoryNotYetAnchored } from './vault-page-doors.js';

/** Refuses to seat a signer beside the founding signer before the company's founding records are anchored on chain,
 * since its founding seat is read from that first anchor. */
async function refuseASecondSignerBeforeTheFounding(doors: GovernanceDoors): Promise<void> {
  if (doors.records === undefined) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot seat a signer. Reload the page to " +
        'get the current version.'
    );
  }
  const why = foundedOnChainHere(await doors.records.directory(FOUNDING_ASKED));
  if (why !== null) {
    throw refusedBeforeSending(
      new Error(
        `No signer is added before the records the company was founded with are anchored on chain (${why}). ` +
          "Nothing was sent. Open the company on its founding signer's device to anchor them, then add the signer again."
      )
    );
  }
}

/** A rise of the account's threshold waits until every directory change filed is anchored, anchoring them here where
 * it can, since one anchored after the rise is counted at the higher threshold and could be lost. */
export async function riseWaitsForTheDirectory(doors: GovernanceDoors, threshold: number): Promise<void> {
  if (doors.records === undefined) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot raise the threshold. Reload the page to " +
        'get the current version.'
    );
  }
  let here = await doors.records.directory();
  if (threshold <= here.holders.approvals) return;
  if (directoryNotYetAnchored(here).length > 0 && doors.anchorDirectory !== undefined) {
    await doors.anchorDirectory();
    here = await doors.records.directory();
  }
  const left = directoryNotYetAnchored(here);
  if (left.length > 0) {
    throw refusedBeforeSending(
      new Error(
        `The approval threshold is not raised while ${left.length > 1 ? 'versions' : 'version'} ${left.join(', ')} of the ` +
          `company's directory ${left.length > 1 ? 'are' : 'is'} filed and not yet anchored: raised first, a change not yet anchored ` +
          'would be counted at the higher threshold and could be lost. Nothing was sent. Open the company on the device of a seat ' +
          'that may anchor, which anchors them at once, then raise the threshold again.'
      )
    );
  }
}

/** Refuses a spending policy whose highest band asks for more signers than may approve its vault's runs, and one
 * whose bands in force or own highest band were not given. */
async function refuseAPolicyLeavingAVaultShort(
  doors: GovernanceDoors,
  vault: string,
  highestBand: number | undefined,
  bandsInForce: (() => Promise<readonly BandInForce[]>) | undefined
): Promise<void> {
  if (highestBand === undefined || bandsInForce === undefined) {
    throw refusedBeforeSending(
      new NotOpenedOnThisDevice(
        'This device was not told the bands of the spending policies in force, so it cannot count who ' +
          "approves the vault's runs at its bands. Nothing was sent. Reload the page to get the current version."
      )
    );
  }
  const no = policyChangeRefusal(
    await doors.approvers(),
    await bandsInForce(),
    { vault, band: highestBand },
    doors.vaultName
  );
  if (no !== null)
    throw refusedBeforeSending(new Error(`${no.charAt(0).toUpperCase()}${no.slice(1)} Nothing was sent.`));
}

/** A governance change as the vault check counts it; a spending policy, its bar or the pay key is counted elsewhere
 * or leaves every vault's bar as it was, so it is null here. */
const changeCounted = (change: GovernedThroughTheRecords, seatRights?: SeatRights): VaultCheckChange | null => {
  if (change.kind === 'add-signer') {
    /* A seat added that keeps the threshold never leaves a vault short of approvers, and the leaf it adds is the invitee's to make. */
    const t = thresholdCounted(change.threshold, true);
    if (t === 0) return null;
    if (seatRights === undefined) {
      throw refusedBeforeSending(
        new NotOpenedOnThisDevice(
          'This device was not told which rights the invited seat carries, so it cannot count who approves each ' +
            "vault's runs once this seat is taken. Nothing was sent. Reload the page to get the current version."
        )
      );
    }
    return { kind: 'seatAndThreshold', rights: seatRights, threshold: t };
  }
  if (change.kind === 'remove-signer') {
    const t = thresholdCounted(change.threshold, true);
    return t === 0
      ? { kind: 'remove', leaf: change.leaf.toLowerCase() as Hex }
      : { kind: 'removeAndThreshold', leaf: change.leaf.toLowerCase() as Hex, threshold: t };
  }
  if (change.kind === 'threshold') return { kind: 'threshold', threshold: thresholdCounted(change.threshold) };
  if (change.kind === 'spending-policy' || change.kind === 'policy-bar' || change.kind === 'pay-key') return null;
  return {
    kind: 'vaultThreshold',
    vault: change.vault.toLowerCase() as Hex,
    threshold: thresholdCounted(change.threshold)
  };
};

/** A seat added with a new threshold, checked as the chain will check it and for every vault, then waiting for the
 * directory as any rise does. */
async function refuseASeatThresholdHere(doors: GovernanceDoors, change: SeatThresholdChange): Promise<void> {
  if (doors.records === undefined) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot seat a signer with a new threshold. " +
        'Reload the page to get the current version.'
    );
  }
  const seats = (await doors.records.directory()).holders.seats.length;
  const no = seatThresholdRefusal(await doors.approvers(), { seats }, change, doors.vaultName);
  if (no !== null) throw refusedBeforeSending(new Error(`${refusalSaid(no)} Nothing was sent.`));
  await riseWaitsForTheDirectory(doors, change.threshold);
}

/** The check before each raise, approval or carrying out: no vault left unable to pay, counted afresh, and nothing a
 * seat filed after its own removal was raised; then the caller's own check. */
export const changeCheckedHere =
  (doors: GovernanceDoors, input: GovernedChangeAsked): ChangeCheck =>
  async (opened, proposalId) => {
    const counts = changeCounted(input.change, input.seatRights);
    if (counts?.kind === 'seatAndThreshold') await refuseASeatThresholdHere(doors, counts);
    else if (counts?.kind === 'remove' || counts?.kind === 'removeAndThreshold') {
      refuseLeavingAVaultShort(await removalApproversHere(doors, input.viewingKey), counts, doors.vaultName);
    } else if (counts !== null) refuseLeavingAVaultShort(await doors.approvers(), counts, doors.vaultName);
    if (input.change.kind === 'add-signer') await refuseASecondSignerBeforeTheFounding(doors);
    await refuseABarRaisedDuringARemoval(doors, input.viewingKey, input.change, input.highestBand);
    if (input.change.kind === 'spending-policy')
      await refuseAPolicyLeavingAVaultShort(doors, input.change.vault, input.highestBand, input.bandsInForce);
    if (opened !== undefined && proposalId !== undefined)
      await refuseWhatALeaverFiledHere(doors, input.viewingKey, proposalId, opened);
    await input.before?.(opened);
  };
