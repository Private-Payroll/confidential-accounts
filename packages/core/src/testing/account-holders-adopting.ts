import type { AccountHolders } from 'midnight-identity/profile/records-key';

/** The account's holders as a test's wallet reads them when only the vaults the account has adopted matter: nobody seated, nothing else set. */
export const holdersAdopting = (adoptedVaults: readonly string[]): AccountHolders => ({
  committee: [],
  threshold: 1,
  seats: [],
  approvals: 1,
  vaultThresholds: [],
  policyBar: null,
  seatBar: 1,
  adoptedVaults,
  retiredVaults: [],
  founding: '',
  foundingCommittee: []
});
