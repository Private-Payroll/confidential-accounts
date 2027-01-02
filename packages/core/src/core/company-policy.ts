/** The company's own ceilings on what one role may raise, applied on the device that raises a round. */
import type { ChainApprovals, PolicyVerdict } from './account.js';
import type { AssetId, AssetRegistry } from './assets.js';
import { assets as defaultAssets, symbolOf } from './assets.js';
import type { Account, Role } from './types.js';

/**
 * Whether a proposal is within the company's ceiling for the proposer's role, as a signer's device judges it.
 * The approval answer is the chain's, passed through unchanged.
 */
export function evaluatePolicy(
  account: Pick<Account, 'policy'>,
  asset: AssetId,
  amount: bigint,
  proposerRole: Role,
  chain: ChainApprovals,
  /** The registry the limit's token is named from in a refusal. */
  registry: AssetRegistry = defaultAssets
): PolicyVerdict {
  const p = account.policy;
  const limit = p.limitsByRole[proposerRole]?.[asset];

  if (limit?.perTransaction != null && amount > limit.perTransaction) {
    return {
      blocked: true,
      /* Says whose rule it is: the contract has no ceiling and never sees this number. */
      reason:
        `this company's own policy, which the chain does not apply: ` +
        `${amount} exceeds the per-transaction ${symbolOf(asset, registry)} limit for role "${proposerRole}" ` +
        `(${limit.perTransaction}). The proposal was not sent to the chain.`,
      /* A blocked proposal is never submitted, so no round on chain exists to ask about. */
      approval: { state: 'unknown', why: 'not-yet-proposed' }
    };
  }

  return { blocked: false, approval: { state: 'unknown', why: chain.why } };
}
