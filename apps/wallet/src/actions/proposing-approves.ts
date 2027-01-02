/** Whether proposing a payment or a run counts as this seat's approval, for the window that lists the step. */
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { countedRightsOf } from 'vaults-core/core/seat-rights.js';
import { mayApproveOn } from 'vaults-core/core/vault-approvers.js';

import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';

/**
 * Tells the window whether proposing also approves, from the rights in the seat's own leaf, counted as the account
 * counts a proposer's (`raisesAndApproves`).
 */
export const saidWhetherProposingApproves = (
  ctx: StepContext,
  seat: Pick<CompanyReach['seat'], 'scope' | 'rights'>,
  intent: ActIntent
): void => {
  const vault = readVaultAddress(intent.fields['vault']);
  if (vault === null) return;
  const rights =
    seat.rights === undefined
      ? null
      : { ...seat.rights, vaults: seat.rights.vaults.flatMap((v) => readVaultAddress(v) ?? []) };
  ctx.proposingApproves?.(mayApproveOn(countedRightsOf(seat.scope, rights), vault));
};
