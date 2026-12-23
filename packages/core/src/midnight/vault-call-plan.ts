import type { Hex } from '../core/crypto.js';

/** What one circuit call is before it reaches the SDK, apart so it can be asserted on without a node or a proof server. */
export interface CallPlan {
  circuit: string;
  /** EXACTLY the circuit's own arguments. A transaction context is not one. */
  args: unknown[];
  /** coin public key → encryption public key. What tells a payee they were paid. */
  mappings: ReadonlyMap<string, string>;
}

/** Builds the plan for one call, purely; the mapping is built even when empty so there is one path, and midnight-js treats empty as none. */
export const planCall = (circuit: string, args: unknown[], encryptionKeys?: Record<string, Hex>): CallPlan => ({
  circuit,
  args: [...args],
  mappings: new Map(Object.entries(encryptionKeys ?? {}))
});
