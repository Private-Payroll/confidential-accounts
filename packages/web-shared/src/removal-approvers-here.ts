/** Who may approve each vault's runs once a signer is removed, counted at the bands in force: one count for every check of a removal. */
import type { KeysHeld } from '../../../src/core/company-key.js';
import { type ApproverRoster, type BandInForce, withBandsInForce } from '../../../src/core/vault-approvers.js';
import type { GovernanceDoors } from './company-change-on-device.js';
import { refusedBeforeSending } from './hand-over.js';
import { NotOpenedOnThisDevice } from './round-opened-here.js';
import { bandsInForceHere } from './spending-policy-read-here.js';

/** What the count reads: who may approve, the company's records, and the account they are read for. */
type RemovalApproversDoors = Pick<GovernanceDoors, 'approvers' | 'records' | 'accountId'>;

/** A removal takes approvers away, so each vault is counted at its top band, and a policy this device cannot open is refused. */
async function bandsForARemovalHere(
  doors: RemovalApproversDoors,
  viewingKey: KeysHeld
): Promise<readonly BandInForce[]> {
  if (doors.records?.spendingPolicies === undefined) {
    throw refusedBeforeSending(
      new NotOpenedOnThisDevice(
        "This page cannot read the company's spending policies, so it cannot count who approves each " +
          "vault's runs at its bands once this signer is removed. Nothing was sent. Reload the page to get the current version."
      )
    );
  }
  return bandsInForceHere({ records: doors.records, accountId: doors.accountId, viewingKey }, { strict: true });
}

/** The approvers once a signer is removed, each vault counted at the highest band of a policy in force on it. */
export const removalApproversHere = async (
  doors: RemovalApproversDoors,
  viewingKey: KeysHeld
): Promise<ApproverRoster> => withBandsInForce(await doors.approvers(), await bandsForARemovalHere(doors, viewingKey));
