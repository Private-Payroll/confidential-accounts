/** A finished contract call held to the ledger's own check before it is sent. */
import { LedgerParameters, LedgerState, Transaction, WellFormedStrictness } from '@midnightntwrk/ledger-v9';
import type { BalancingRecipe } from '@midnightntwrk/wallet-sdk-facade';

import { BalanceRefused } from './balance-refused.js';
import { carriedBy } from './carried.js';

/**
 * Checks a finished call as `WalletFacade.validateTransaction` checks a payment, but for the call's own proof, left to the
 * chain: the facade refuses every call, since the empty state it checks against holds no contract.
 *
 * @param finished The transaction as the facade finished it.
 * @param blockData The block that its fee was priced at.
 * @throws BalanceRefused when it cannot be checked, or what the ledger found
 */
export function checkedByTheLedger(
  finished: unknown,
  blockData: BalancingRecipe['blockData'],
  { networkId, now }: { readonly networkId: string; readonly now: Date }
): void {
  const tx = carriedBy(finished);
  const parameters = blockData?.ledgerParameters;
  if (!(tx instanceof Transaction) || !(parameters instanceof LedgerParameters))
    throw new BalanceRefused('this wallet could not check the transaction it finished. Nothing has been paid.');
  const state = LedgerState.blank(networkId);
  state.parameters = parameters;
  const strictness = new WellFormedStrictness();
  strictness.verifyContractProofs = false;
  tx.wellFormed(state, strictness, now);
}
