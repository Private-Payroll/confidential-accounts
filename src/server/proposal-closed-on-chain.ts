/** How the chain closed a company's proposal, read by this service from the account's own history with the account's
 * own functions (`roundsOnChainIn`, the reader a signer's device uses), so its record follows the chain. */
import { roundsOnChainIn } from '../../packages/web-shared/src/account-rounds-read.js';
import type { RoundOnChain } from '../../packages/web-shared/src/governed-call-builder.js';
import type { ContractHistoryEntry } from '../midnight/contract-history.js';

/** How a proposal stands on the chain, as far as closing its record goes. */
export type ClosedOnChain = 'carried' | 'withdrawn' | 'open' | 'never' | 'unknown';

/** The account's functions and the reads of the chain the answer is worked out from. */
export type ClosedOnChainDeps = Parameters<typeof roundsOnChainIn>[0] & {
  readonly history: (account: string) => Promise<readonly ContractHistoryEntry[]>;
};

/** How the chain closed `chainId` on `account`: carried, withdrawn, open, never, or unknown where the calls that
 * closed it cannot be told apart or the history could not be read. */
export async function closedOnChain(deps: ClosedOnChainDeps, account: string, chainId: string): Promise<ClosedOnChain> {
  let read: RoundOnChain | undefined;
  try {
    const steps = await deps.history(account);
    read = roundsOnChainIn(deps, steps, [chainId], undefined, account).get(chainId.toLowerCase());
  } catch {
    return 'unknown';
  }
  if (read === undefined) return 'unknown';
  if (read.held === 'never') return 'never';
  if (read.held !== 'closed') return 'open';
  const by = read.closedBy ?? [];
  if (by.length === 0) return 'unknown';
  if (by.every((c) => c === 'cancel')) return 'withdrawn';
  return by.includes('cancel') ? 'unknown' : 'carried';
}
