/** Values the company account's runtime and contract fix, held as plain numbers so code that only compares them loads neither. */
import type { ProposalKind } from '../../contracts/managed/contract/index.js';

/** The largest field element the account's circuits read: the runtime's `MAX_FIELD`. */
export const MAX_FIELD = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000000n;

/** The account's `ProposalKind` values, by name. */
export const PROPOSAL_KIND = Object.freeze({
  governance: 0 as ProposalKind.governance,
  run: 1 as ProposalKind.run
});
