import type { FundedParties } from '../wiring/write-capability-for-deployment.js';

/** A funded pair with the members the write path calls; its fee payer answers its capacity with `mark`, to tell pairs apart. */
export const aFundedPair = (mark: bigint): FundedParties => ({
  customer: {
    coinPublicKey: () => 'not-a-secret: a test literal',
    encryptionPublicKey: () => 'not-a-secret: a test literal',
    balanceOwnLegs: async (tx) => tx,
    release: async () => undefined
  },
  sponsor: {
    addFeeAndFinalise: async (tx: unknown) => tx,
    submit: async () => ({ ref: 'tx', at: '' }),
    release: async () => undefined,
    payingFor: () => undefined,
    capacity: async () => ({ dust: mark, night: mark })
  }
});
