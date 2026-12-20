/** The check of a vault's retire before the fee payer pays for it. */
import { bare, type SubmittedTransaction } from '../midnight/account-deploy.js';
import { callsMovingNothing } from './calls-moving-nothing.js';

/** Why a transaction is not this vault's retire under this company's account, or null when it is. */
export function refusalForRetire(
  tx: SubmittedTransaction,
  expect: { readonly vault: string; readonly account: string }
): string | null {
  const what = 'this vault being retired';
  const read = callsMovingNothing(tx, what);
  if ('refusal' in read) return read.refusal;
  const wanted = [`${bare(expect.vault)}/retire`, `${bare(expect.account)}/vaultGovernance`].sort().join();
  if (read.calls.length !== 2 || [...read.calls].sort().join() !== wanted) {
    return (
      `this is not ${what}: it must retire this vault and ask this company's account to retire it, and nothing ` +
      'else. Nothing was sent.'
    );
  }
  return null;
}
