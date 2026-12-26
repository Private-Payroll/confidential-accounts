/** How the chain closed a company's proposal, read by this service from the account's own history with the account's
 * own functions (`roundsOnChainIn`, the reader a signer's device uses), so its record follows the chain. */
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import { roundsOnChainIn } from 'vaults-core/midnight/account-rounds-read.js';
import type { ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';

/** The calls that close a proposal and carry nothing out: a withdrawal, and closing one nothing can carry any longer. */
const CARRIES_NOTHING: ReadonlySet<string> = new Set(['cancel', 'closeDeadProposal']);

/** How a proposal stands on the chain, as far as closing its record goes; `withdrawn` closed with nothing carried out. */
export type ClosedOnChain = 'carried' | 'withdrawn' | 'open' | 'never' | 'unknown';

/** The account's functions and the reads of the chain the answer is worked out from. */
export type ClosedOnChainDeps = Parameters<typeof roundsOnChainIn>[0] & {
  readonly history: (account: string) => Promise<readonly ContractHistoryEntry[]>;
};

/** How a proposal read off the chain closed: unknown when it was not read, or the calls that closed it cannot be told apart. */
export function closingOf(read: RoundOnChain | undefined): ClosedOnChain {
  if (read === undefined) return 'unknown';
  if (read.held === 'never') return 'never';
  if (read.held !== 'closed') return 'open';
  const by = read.closedBy ?? [];
  if (by.length === 0) return 'unknown';
  if (by.every((c) => CARRIES_NOTHING.has(c))) return 'withdrawn';
  return by.some((c) => CARRIES_NOTHING.has(c)) ? 'unknown' : 'carried';
}

/** How the chain closed `chainId` on `account` (`closingOf`), or unknown when the history could not be read. */
export async function closedOnChain(deps: ClosedOnChainDeps, account: string, chainId: string): Promise<ClosedOnChain> {
  try {
    const steps = await deps.history(account);
    return closingOf(roundsOnChainIn(deps, steps, [chainId], undefined, account).get(chainId.toLowerCase()));
  } catch {
    return 'unknown';
  }
}
