/** A finalised transaction read back from its bytes by the ledger's own decoder. Bytes it cannot read answer null,
 * which every caller refuses rather than reading as zero. */
import { type FinalizedTransaction, Transaction } from '@midnightntwrk/ledger-v9';

import { serializedOf } from './serialized-bytes.js';

/** Anything that writes itself out as a transaction's bytes: a ledger transaction or a sealed handle. */
export interface Serializable {
  serialize(): Uint8Array;
}

/** The finalised ledger transaction `tx` is or carries, or null when it is neither. It answers at once, so the ledger is
 * loaded with it; `readFinishedTransaction` loads the ledger late, for a service that starts without it. */
export const finalisedTransactionOf = (tx: unknown): FinalizedTransaction | null => {
  if (tx instanceof Transaction) return tx;
  try {
    const bytes = serializedOf(tx);
    return bytes === null ? null : Transaction.deserialize('signature', 'proof', 'binding', bytes);
  } catch {
    return null; // not a finalised transaction: the caller refuses null
  }
};
