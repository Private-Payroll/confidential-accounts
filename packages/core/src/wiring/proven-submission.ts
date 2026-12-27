/** What a transaction proved on a signer's device may do before the service pays to send it. */
import type { Binding, PreBinding, Proof, SignatureEnabled, Transaction } from '@midnightntwrk/ledger-v9';

import { bare, type SubmittedTransaction } from '../midnight/account-deploy.js';
import { callsAloneIn, callsIn } from './what-a-transaction-carries.js';

const CALLS_NOTHING =
  "this transaction calls nothing, so there is nothing of this company's to send. " +
  "Nothing was sent. Approve again from the company's page.";

// The company's wallet balances and signs whatever it is handed, so a coin moved here would be the company's to pay.
const MOVES_COINS =
  "this transaction moves coins as well as calling this company's contract, and a " +
  "transaction proved on a device may only call it: the company's wallet would pay for " +
  'whatever it moved. Nothing was sent.';

/**
 * The refusal for a proven transaction, or `null` when it only calls the company's own contract and moves no coins.
 * @param contractAddress the company's contract, in any spelling of it
 */
export function refusalForProven(tx: SubmittedTransaction, contractAddress: string): string | null {
  const calls = callsAloneIn(tx);
  if (calls === 'not-a-call') {
    return (
      "this transaction does something other than call this company's contract, and " +
      'the product pays only for those calls. Nothing was sent.'
    );
  }
  if (typeof calls === 'string') return MOVES_COINS;
  if (calls.some((call) => !call.startsWith(`${bare(contractAddress)}/`))) {
    return (
      "this transaction calls a contract that is not this company's, and the product " +
      "pays only for calls to the company's own. Nothing was sent."
    );
  }
  return calls.length === 0 ? CALLS_NOTHING : null;
}

/**
 * The refusal for a transaction the service is about to record as one call, or `null` when it is exactly one call to
 * `circuit`: a record must never say one call while the chain is handed another, or two.
 */
export function refusalUnlessOnlyACallTo(tx: SubmittedTransaction, circuit: string): string | null {
  const calls = callsIn([...(tx.intents?.values() ?? [])].flatMap((intent) => intent.actions));
  if (calls?.length === 1 && calls[0]?.endsWith(`/${circuit}`) === true) return null;
  return (
    `this transaction is not the one call to "${circuit}" it was sent as, so it was not paid for and ` +
    'nothing was written down. Nothing was sent.'
  );
}

/** Reads a proven, unbound transaction from its wire form; the ledger is loaded when first used. */
export const readProvenTransaction = async (
  bytes: Uint8Array
): Promise<Transaction<SignatureEnabled, Proof, PreBinding>> => {
  const l = await import('@midnightntwrk/ledger-v9');
  return l.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes);
};

/** Reads a transaction a depositor's wallet already balanced, signed and bound, which the fee payer adds its fee to. */
export const readFinishedTransaction = async (
  bytes: Uint8Array
): Promise<Transaction<SignatureEnabled, Proof, Binding>> => {
  const l = await import('@midnightntwrk/ledger-v9');
  return l.Transaction.deserialize('signature', 'proof', 'binding', bytes);
};
