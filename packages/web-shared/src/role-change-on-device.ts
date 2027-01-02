/**
 * Decides the next step of a signer's role change, which is the seat's removal and then an invitation at the new role,
 * since no directory change gives a seat another role; refuses a role or an address the change cannot be made to.
 */

import { isReaderRole, isSignerRole, mayFile, type Role, type SignerRole } from 'vaults-core/core/roles.js';

import { type Keyring, roleChangeKeyOf } from './keyring-blob.js';

/**
 * The step a role change is at. While the chain holds the seat: `remove` or `removal-under-way`. Then `finish-removal`
 * until the directory has retired it, as no device believes the person's new entry before; then `invite`.
 */
type RoleChangeStage = 'remove' | 'removal-under-way' | 'finish-removal' | 'invite';

/** Which step a role change of `leaf` is at, from the directory's seats as believed here and the seats the chain holds. */
export const roleChangeStageOf = (
  seats: readonly { readonly seat: string; readonly retired: unknown }[],
  held: readonly string[],
  leaf: string
): RoleChangeStage => {
  const l = leaf.toLowerCase();
  const entry = seats.find((x) => x.seat.toLowerCase() === l);
  if (!held.some((x) => x.toLowerCase() === l))
    return entry !== undefined && entry.retired === null ? 'finish-removal' : 'invite';
  return entry !== undefined && entry.retired !== null ? 'removal-under-way' : 'remove';
};

/** What a seat of `role` may file, as the one role list gives it: the founding seat (`null`) files what an admin files. */
const filesOf = (role: Role | null): string => mayFile({ role }).join();

/**
 * Why a seat holding `now` cannot be changed to `role`, or null: a reader holds no seat, and the role already held is
 * no change (the founding seat counts as an admin); with no seat to compare (`undefined`) any signer role passes.
 */
export const roleAskedRefusal = (role: unknown, now: Role | null | undefined): string | null => {
  if (isReaderRole(role)) {
    return (
      "limited and accountant people read the company's records and hold no seat, so a signer's seat is not changed into " +
      'one. To make this signer a reader, remove them first with Remove. Read access is given on the Roles tab in Settings'
    );
  }
  if (!isSignerRole(role))
    return 'the role asked for is not one a seat of a company can hold: choose admin, approver or initiator';
  if (now !== undefined && filesOf(now) === filesOf(role))
    return `that seat already holds the role ${role}, so there is nothing to change`;
  return null;
};

/** Whether the address given is tied to the seat by the company's list of signers. */
type AddressTie = 'tied' | 'untied';

/**
 * Whether `addressCoin` is the coin key the seat was invited at. `tied` when it is; `untied` when the list of signers
 * records none for the seat; otherwise why not, as another person would then be invited in place of the one removed.
 */
export const addressTieOf = (seatCoin: string | undefined, addressCoin: string): AddressTie | string => {
  if (seatCoin === undefined) return 'untied';
  if (seatCoin.toLowerCase() === addressCoin.toLowerCase()) return 'tied';
  return (
    "the address given is not the one this seat was invited at, as the company's list of signers records it, so the " +
    'person invited again would not be the one removed. Give the address of the wallet that holds the seat'
  );
};

/**
 * Why the invitation that follows the removal of `leaf` may not be raised for this address and `role`, or null. It must
 * match what this wallet confirmed at the removal, so a page cannot swap the person or the role.
 */
export const keptRoleChangeRefusal = (
  k: Keyring,
  accountId: string,
  leaf: string,
  coinPublicKey: string,
  role: SignerRole
): 'not-started-here' | 'not-as-started' | null => {
  const kept = k.roleChangesKept?.[roleChangeKeyOf(accountId, leaf)];
  if (kept === undefined) return 'not-started-here';
  return kept.coinPublicKey !== coinPublicKey.toLowerCase() || kept.role !== role ? 'not-as-started' : null;
};
