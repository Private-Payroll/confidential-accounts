/** The ProofSystem interface the product proves through, and its simulation for tests. */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import type { Hex } from './crypto.js';
import { canonical, fromHex as fromHexKey, randomBytes, toHex, utf8 } from './crypto.js';

export type Circuit =
  | /* No contract circuit has these names: `MidnightProofSystem.prove` refuses all three. */ 'balance-at-least'
  | 'payroll-total'
  | 'payment-record';

export interface ProofSystem {
  prove(circuit: Circuit, publicInputs: Record<string, unknown>, witness: unknown): Promise<Hex>;
  verify(circuit: Circuit, publicInputs: Record<string, unknown>, proof: Hex): Promise<boolean>;
  describe(): string;
}

/** Whether `BigInt` converts the value (as it does a number, string, boolean or bigint) rather than throwing on its type. */
const convertible = (v: unknown): v is bigint | number | string | boolean =>
  typeof v === 'bigint' || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean';

/**
 * Issues an HMAC attestation only when the predicate holds over the private witness.
 * Not zero knowledge and not succinct: it trusts its prover, a stand-in for Compact circuits and the proof server.
 */
export class SimulatedProofSystem implements ProofSystem {
  constructor(private provingKey: Hex = toHex(randomBytes(32))) {}

  private predicateHolds(circuit: Circuit, publicInputs: Record<string, unknown>, witness: unknown): boolean {
    /* The witness's fields as property access reads them: none on a value that is not an object. */
    const w: object = (typeof witness === 'object' && witness !== null) || typeof witness === 'function' ? witness : {};
    switch (circuit) {
      /* Every comparison is bigint to bigint: `Number(...)` would round past 2^53 and let a false statement prove. */
      case 'balance-at-least': {
        const balance = 'balance' in w ? w.balance : undefined;
        const { threshold } = publicInputs;
        return typeof balance === 'bigint' && convertible(threshold) && balance >= BigInt(threshold);
      }
      case 'payroll-total': {
        const listed = 'amounts' in w ? w.amounts : undefined;
        const { total } = publicInputs;
        if (!Array.isArray(listed)) return false;
        const amounts: readonly unknown[] = listed;
        const bigints = amounts.filter((x): x is bigint => typeof x === 'bigint');
        if (bigints.length !== amounts.length) return false;
        const sum = bigints.reduce((a, b) => a + b, 0n);
        return convertible(total) && sum === BigInt(total) && amounts.length === Number(publicInputs.headcount);
      }
      case 'payment-record': {
        const amount = 'amount' in w ? w.amount : undefined;
        const asked = publicInputs.amount;
        return (
          ('employeeId' in w ? w.employeeId : undefined) === publicInputs.employeeId &&
          typeof amount === 'bigint' &&
          convertible(asked) &&
          amount === BigInt(asked) &&
          ('asset' in w ? w.asset : undefined) === publicInputs.asset &&
          ('period' in w ? w.period : undefined) === publicInputs.period
        );
      }
      default:
        return false;
    }
  }

  async prove(circuit: Circuit, publicInputs: Record<string, unknown>, witness: unknown): Promise<Hex> {
    if (!this.predicateHolds(circuit, publicInputs, witness)) {
      throw new Error(`proof refused: statement is false for circuit "${circuit}"`);
    }
    return this.tag(circuit, publicInputs);
  }

  async verify(circuit: Circuit, publicInputs: Record<string, unknown>, proof: Hex): Promise<boolean> {
    return this.tag(circuit, publicInputs) === proof;
  }

  private tag(circuit: Circuit, publicInputs: Record<string, unknown>): Hex {
    return toHex(hmac(sha256, fromHexKey(this.provingKey), utf8(circuit + '|' + canonical(publicInputs))));
  }

  describe() {
    return 'SimulatedProofSystem (trusted prover, not zero-knowledge)';
  }
}
