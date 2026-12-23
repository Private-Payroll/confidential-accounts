import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import type { Account, Signer } from '../core/types.js';

/** Acme's account as a test seals it: `signers` its entries, no wrapped key, no limit, and the recovery quorum of one with no one in it. */
export const acmeAccountOf = (id: string, signers: Signer[], address: string, label: CompanyLabel): Account => ({
  id,
  name: 'Acme',
  createdAt: 'now',
  signers,
  policy: { limitsByRole: {} },
  wrappedKeys: [],
  recovery: { signerIds: [], threshold: 1 },
  contractAddress: address,
  companyLabel: label
});
