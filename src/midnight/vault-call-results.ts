import type { Hex } from '../core/crypto.js';
import type { TxRef } from '../core/ledger.js';

/** What a settled payment hands back: a shielded one names the note the contract took, and an unshielded one spends no note, so names none. */
export type VaultPaid =
  | (TxRef & {
      kind: 'shielded';
      spentNote: Hex;
      /** Where the change note's transaction was recorded from, present when the payment left one; 'nowhere' is the answer a person must act on. */
      change?: Omit<VaultDeposited, 'ref' | 'at'>;
    })
  | (TxRef & { kind: 'unshielded' });

/**
 * What a deposit leaves behind, including whether its note can be spent: a note whose pool entry records no creating transaction is money
 * the vault owns and cannot pay out, which is repairable but not automatically.
 */
export interface VaultDeposited extends TxRef {
  /** The transaction the note records, by its 32-byte hash. Absent when none could be. */
  readonly createdIn?: Hex;
  /** Where it came from: the call's own answer, the chain, or nothing did. */
  readonly recordedFrom: 'the call' | 'the chain' | 'nowhere';
  /** Why nothing could be recorded. Present exactly when `recordedFrom` is `'nowhere'`. */
  readonly stranded?: string;
  /** Whether reading again could answer; absent means retryable, since telling someone to stop waiting for an answer that would have come is worse. */
  readonly permanent?: boolean;
}
