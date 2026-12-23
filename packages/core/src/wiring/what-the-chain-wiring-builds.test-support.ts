/** The ledger module with each account ledger kept as it is built, so a test reads what the chain wiring put underneath. */
import type * as LedgerModule from '../midnight/ledger.js';

/** One account ledger as it was built, with what its constructor was handed, in order. */
export interface Built {
  readonly ledger: LedgerModule.MidnightLedger;
  readonly with: ConstructorParameters<typeof LedgerModule.MidnightLedger>;
}

/**
 * @param real the ledger module as it ships
 * @param built where each account ledger is kept as it is built, in order
 * @returns the same module, its account ledger keeping itself in `built`
 */
export function recordingWhatIsBuilt(real: typeof LedgerModule, built: Built[]): typeof LedgerModule {
  class Recorded extends real.MidnightLedger {
    constructor(...args: Built['with']) {
      super(...args);
      built.push({ ledger: this, with: args });
    }
  }
  return { ...real, MidnightLedger: Recorded };
}
