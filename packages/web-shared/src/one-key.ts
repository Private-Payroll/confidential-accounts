/** Where one key is enough to act for a company, read from what its account asks for. */
import type { AccountGovernance } from 'midnight-identity/profile/records-key';
import { thresholdOf } from 'vaults-core/core/vault-approvers.js';

type Asks = Pick<AccountGovernance, 'approvals' | 'vaultThresholds' | 'policyBar'>;

/**
 * Whether the network itself requires the number of super admins that must sign. Today it does not: any one of them can
 * act alone, whatever a company asks for. Every screen that says so asks here.
 */
export const SUPER_ADMINS_ARE_HELD_TO_THEIR_NUMBER = false as boolean;

/** Whether one key meets the number asked for. */
export const oneIsEnough = (needed: number): boolean => needed <= 1;

/** Whether one approval is enough for `vault`; `maybe` where a spending policy may ask for more, which only its bands say. */
export function oneKeyIn(asks: Asks, vault: string): 'enough' | 'maybe' | 'no' {
  if (!oneIsEnough(thresholdOf(asks, vault))) return 'no';
  return oneIsEnough(asks.policyBar ?? 1) ? 'enough' : 'maybe';
}

/** Whether `vault` still gets its approvals with one of the `seats` seats gone, by its number and by the highest a policy asks for. */
export function withoutOne(asks: Asks, vault: string, seats: number): 'enough' | 'short' | 'maybe-short' {
  if (seats - 1 < thresholdOf(asks, vault)) return 'short';
  return seats - 1 < (asks.policyBar ?? 0) ? 'maybe-short' : 'enough';
}
