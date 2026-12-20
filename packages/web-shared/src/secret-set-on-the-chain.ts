/**
 * When the vault's secret was set, as the chain's own history at the wallet's indexer shows it, read in the vault
 * worker; nothing here is read from the company's records or its service.
 */
import type { Ledger } from '../../../contracts/managed/contract/index.js';
import type { ContractHistoryEntry } from '../../../src/midnight/contract-history.js';

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** The account's state as read here: its removal count and every open proposal, which can be listed. */
export type AccountHolds = Pick<Ledger, 'proposals' | 'removals'>;

/**
 * The account's removal count before the block that set the vault's secret `commitment`, lowered to the count any
 * proposal closed in that block was raised at, since a signer removed between that raise and the setting was sealed it.
 * @throws when either history does not reach the setting block, so no answer rests on a history not caught up
 */
export function removalsWhenTheSecretWasSet(
  read: {
    readonly vault: (state: Uint8Array) => { readonly nonceCommitment: Uint8Array };
    readonly account: (state: Uint8Array) => AccountHolds;
  },
  steps: { readonly vault: readonly ContractHistoryEntry[]; readonly account: readonly ContractHistoryEntry[] },
  commitment: string
): number {
  const wanted = commitment.toLowerCase();
  const set = steps.vault.find((s) => s.succeeded && hex(read.vault(s.state).nonceCommitment) === wanted);
  if (set === undefined) {
    throw new Error(
      "the vault's history at the indexer your wallet names does not yet show its secret being set. Try again shortly."
    );
  }
  const before = steps.account.filter((s) => s.succeeded && s.block.height < set.block.height).at(-1);
  if (before === undefined) {
    throw new Error(
      "the account's history at the indexer your wallet names does not reach back to when the vault's secret was set. Try again shortly."
    );
  }
  const was = read.account(before.state);
  const after = steps.account.filter((s) => s.succeeded && s.block.height === set.block.height).at(-1);
  if (after === undefined) {
    throw new Error(
      "the account's history at the indexer your wallet names does not show the block the vault's secret was set in, so who was seated then was not read. Try again shortly."
    );
  }
  const still = new Set([...read.account(after.state).proposals].map(([k]) => hex(k)));
  const closed = [...was.proposals].filter(([k]) => !still.has(hex(k))).map(([, p]) => p.removals);
  return Number([was.removals, ...closed].reduce((a, b) => (b < a ? b : a)));
}
