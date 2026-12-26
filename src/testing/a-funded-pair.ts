import type { FundedParties } from '../wiring/handed-in-wallets.js';

/** A wallet that pays with the members a fee calls; it answers what it is handed beside `mark`, to tell two apart. */
export const aFundedPair = (mark: bigint): FundedParties => ({
  sponsor: {
    addFeeToHandBack: async (tx: unknown) => ({ finalised: { tx, mark } }),
    release: async () => undefined,
    payingFor: () => undefined
  }
});
