/** What the fee payer reads in a call to the account or a vault that moves no coin: a vault's start and the pay key. */
import { bare, type SubmittedTransaction } from '../midnight/account-deploy.js';
import { callsAloneIn, sameCalls, theOneIntentOf } from './what-a-transaction-carries.js';

/** The calls one transaction makes, each as `address/circuit`, or a refusal when it is not calls that move nothing. */
export const callsMovingNothing = (
  tx: SubmittedTransaction,
  what: string
): { calls: readonly string[] } | { refusal: string } => {
  if (theOneIntentOf(tx) === null) {
    return { refusal: `this is not ${what}: it must carry exactly one set of actions. Nothing was sent.` };
  }
  const calls = callsAloneIn(tx);
  if (calls === 'not-a-call') {
    return { refusal: `this is not ${what}: it does something other than call a contract. Nothing was sent.` };
  }
  if (typeof calls === 'string') {
    return { refusal: `this is not ${what}: it moves coins, and ${what} moves none. Nothing was sent.` };
  }
  return { calls };
};

/** Why a transaction is not exactly one call of `circuit` to `address` moving no coin, or null when it is. */
const oneCallRefusal = (
  tx: SubmittedTransaction,
  what: string,
  address: string,
  circuit: string,
  to: string
): string | null => {
  const read = callsMovingNothing(tx, what);
  if ('refusal' in read) return read.refusal;
  if (read.calls.length !== 1 || read.calls[0] !== `${bare(address)}/${circuit}`) {
    return `this is not ${what}: it must make exactly one '${circuit}' call to ${to}, and nothing else. Nothing was sent.`;
  }
  return null;
};

/** The vault's `setNonceSecret` and the `approveVaultChange` of this company's account it asks, and nothing else. */
export function refusalForSetNonceSecret(
  tx: SubmittedTransaction,
  expect: { readonly vault: string; readonly account: string }
): string | null {
  const what = "this vault's secret being set";
  const read = callsMovingNothing(tx, what);
  if ('refusal' in read) return read.refusal;
  if (!sameCalls(read.calls, [`${bare(expect.account)}/approveVaultChange`, `${bare(expect.vault)}/setNonceSecret`])) {
    return (
      `this is not ${what}: it must set this vault's secret and ask this company's approval of it, and nothing ` +
      'else. Nothing was sent.'
    );
  }
  return null;
}

/** One sealed copy written into this vault, and nothing else. */
export function refusalForSecretCopy(tx: SubmittedTransaction, expect: { readonly vault: string }): string | null {
  const what = "a sealed copy of this vault's secret being written";
  return oneCallRefusal(tx, what, expect.vault, 'writeSecretCopy', 'this vault');
}
