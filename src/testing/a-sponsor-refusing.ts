import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';

/** A fee sponsor that pays, submits, releases, names and counts nothing: every door refuses with `why`. */
export const aSponsorRefusing = (why: string): FeeSponsor => ({
  addFeeAndFinalise: async () => Promise.reject(new Error(why)),
  submit: async () => Promise.reject(new Error(why)),
  release: async () => Promise.reject(new Error(why)),
  payingFor: () => {
    throw new Error(why);
  },
  capacity: async () => Promise.reject(new Error(why))
});
