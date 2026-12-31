/** A builder's transaction handed to whatever proves it, and the proven one as Midnight.js hands it back. */
import type { UnprovenTransaction } from '@midnightntwrk/ledger-v9';
import type { UnprovenTx } from '@midnightntwrk/midnight-js-types';

/** What proves a whole transaction: Midnight.js's proof provider, or one that stands in for it. */
interface TransactionProver {
  proveTx(tx: unknown, config?: unknown): Promise<unknown>;
}

/**
 * What a builder hands to be proved: Midnight.js's handle of an unproven transaction, or an unproven ledger
 * transaction the builder made itself.
 */
export type Provable = UnprovenTx | UnprovenTransaction;

/**
 * Proves a transaction a builder made, and answers the proven transaction as Midnight.js hands it back. A builder
 * hands either Midnight.js's own handle, or a ledger transaction it made itself, which is sealed into a handle first.
 */
export const provedTransaction = async (
  prover: TransactionProver,
  unproven: unknown
): Promise<{ serialize(): Uint8Array }> => {
  const { LedgerTransaction } = await import('@midnightntwrk/midnight-js-types');
  const serializable = (x: unknown): x is { serialize(): Uint8Array } =>
    typeof x === 'object' && x !== null && typeof (x as { serialize?: unknown }).serialize === 'function';
  let handle: unknown = unproven;
  if (!LedgerTransaction.isLedgerTransaction(unproven)) {
    if (!serializable(unproven))
      throw new Error('what was handed to be proved is not a transaction, so nothing was proved or sent.');
    handle = LedgerTransaction.seal('v9', 'Unproven', unproven);
  }
  const proven = await prover.proveTx(handle);
  if (!LedgerTransaction.isLedgerTransaction(proven))
    throw new Error('the proof came back as something other than a transaction, so nothing was sent.');
  return proven;
};
