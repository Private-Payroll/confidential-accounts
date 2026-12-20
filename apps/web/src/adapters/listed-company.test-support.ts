import { aSealedAccount } from '../../../../src/testing/a-sealed-account-of-members.js';

/** One company as the service's list serves it: the account's own fields and its newest roster (none yet). */
export const aListedCompany = (id: string, over: Record<string, unknown> = {}) => ({
  ...aSealedAccount(id, []),
  signerCount: 1,
  roster: null,
  ...over
});
