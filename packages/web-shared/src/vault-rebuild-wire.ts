/** What a rebuild of a vault's notes crosses to the vault worker with, what comes back, and a payment journal's step. */
import type { NoteOnTheWire } from './vault-builder.js';
import type { CoinOnTheWire } from './vault-worker-client.js';

/**
 * A rebuild's ask: the chain as read, the records' secrets, pool versions, payment journal lines, coins kept or handed
 * over, and for `walk` the amounts the company paid; amounts and values in decimal digits.
 */
export interface VaultRebuildAsked {
  readonly vault: string;
  readonly state?: string;
  readonly chain: {
    readonly notes: readonly string[];
    readonly everCreated: readonly string[];
    readonly nonceCommitment?: string;
    readonly splitJournal?: readonly (readonly [string, string])[];
  };
  readonly secrets: readonly string[];
  readonly copyFor?: string;
  /** The secret this signer's own sealed copy opened to on the page, named with first when it is the vault's now. */
  readonly copySecret?: string;
  readonly versions: readonly { readonly version: number; readonly notes: readonly CoinOnTheWire[] }[];
  readonly attempted: { readonly payments: readonly StepOnTheWire[] };
  readonly named?: readonly CoinOnTheWire[];
  readonly walk?: {
    readonly paid: readonly { readonly token: string; readonly amount: string }[];
  };
}

/** A rebuild's answer: each held note with its held and output commitments, the chain notes nothing named, the sealed copy, and what was said. */
export interface VaultRebuilt {
  readonly held: readonly {
    readonly nonce: string;
    readonly token: string;
    readonly value: string;
    readonly held: string;
    readonly output: string;
  }[];
  readonly unexplained: readonly string[];
  readonly copy: readonly string[] | null;
  readonly said: readonly string[];
}

/** One step of the vault's payment journal as it crosses to the worker: its notes in place order, what left, and whether it was a merge. */
export interface StepOnTheWire {
  readonly spent: NoteOnTheWire;
  readonly further?: readonly NoteOnTheWire[];
  readonly amount: string;
  readonly merge?: boolean;
}
