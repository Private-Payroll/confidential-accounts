/**
 * How the chain closed a company's proposal. This service reads it from the account's own history with the same
 * function a signer's device uses (`roundsOnChainIn`), so its record follows the chain.
 */
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import { roundsOnChainIn } from 'vaults-core/midnight/account-rounds-read.js';
import type { ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';

/**
 * The calls that close a proposal without carrying it out: a withdrawal, and closing a proposal that can no longer be
 * carried out.
 */
const CARRIES_NOTHING: ReadonlySet<string> = new Set(['cancel', 'closeDeadProposal']);

/** How a proposal stands on the chain, as far as closing its record goes; `withdrawn` closed with nothing carried out. */
export type ClosedOnChain = 'carried' | 'withdrawn' | 'open' | 'never' | 'unknown';

/** The account's functions and the reads of the chain the answer is worked out from. */
export type ClosedOnChainDeps = Parameters<typeof roundsOnChainIn>[0] & {
  readonly history: (account: string) => Promise<readonly ContractHistoryEntry[]>;
};

/**
 * How a proposal read from the chain was closed. It is `unknown` when it was not read, or when the calls that may have
 * closed it disagree.
 */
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
