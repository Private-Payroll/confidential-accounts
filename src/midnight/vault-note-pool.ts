import type { VaultNotes } from './vault-notes.js';

/** Which stored version of which vault's pool a load read, handed back to its save. */
export interface PoolVersion {
  readonly vault: string;
  readonly version: number;
}

/** A pool as loaded: its notes, and the version they were read at. */
export interface LoadedNotes extends VaultNotes {
  readonly readAt: PoolVersion;
}

/**
 * Where the vault's note pool lives between calls, in the store the customer trusts with sealed state; it is loaded before every operation.
 * The implementation is SealedNotePool in vault-pool.ts, sealed under a fresh key wrapped per signer, never the company's key.
 */
export interface NotePool {
  /** The pool as it stands and the version read; a write built on this read must hand that version back. */
  load(vaultAddress: string): Promise<LoadedNotes>;
  /**
   * Advances the pool from the version its write was built on and no other, refusing when the stored version moved,
   * so a stale copy never erases a newer write.
   */
  save(vaultAddress: string, notes: VaultNotes, builtOn: PoolVersion): Promise<void>;
  /**
   * The first pool a vault ever has, apart from save so that no single call can both create and overwrite.
   * Its implementer holds signer key material, which is why a deploy cannot call it.
   */
  create(vaultAddress: string, notes: VaultNotes): Promise<void>;
}
