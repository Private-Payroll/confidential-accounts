/** The fee-payer and customer seats of a deployment that cannot write, each refusing in words. */
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';
import type { CustomerWallet } from 'vaults-core/midnight/providers.js';

// The fee-payer seat filled when this deployment has nobody to pay: never null, and every member refuses, so a
// future reader of the seat is told why in words rather than dereferencing nothing.
export const noSponsor = (refusal: string): FeeSponsor => ({
  /* What a description reads, so the filled seat is not reported as somebody paying. */
  paysNothing: true,
  addFeeAndFinalise: async () => Promise.reject(new Error(refusal)),
  submit: async () => Promise.reject(new Error(refusal)),
  release: async () => {
    /* Succeeds: nothing was booked, and refusing here would put a second error on the cleanup path. */
  },
  payingFor: () => {
    /* A record, not an action; refusing would put a second error in front of the real one. */
  },
  capacity: async () =>
    Promise.reject(
      new Error(
        "the fee sponsor's remaining capacity is not available on this deployment: " +
          'nothing is wired to pay fees, so there is no balance to report'
      )
    )
});

// The customer seat filled when this deployment cannot write: every member refuses, so nothing is ever balanced here.
export const noCustomer = (refusal: string): CustomerWallet => ({
  coinPublicKey: () => {
    throw new Error(refusal);
  },
  encryptionPublicKey: () => {
    throw new Error(refusal);
  },
  balanceOwnLegs: async () => Promise.reject(new Error(refusal)),
  release: async () => Promise.resolve()
});

// For what is not a write and still cannot be done here, so the refusal does not blame a missing wallet.
export const refuseUnwired = (what: string, why: string): Promise<never> =>
  Promise.reject(new Error(`${what} is not available on this deployment: ${why}`));
