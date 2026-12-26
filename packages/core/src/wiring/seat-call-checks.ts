/** What a call taking a seat on an invitation must look like before its fee is paid. */
import { callsOnTheAccountOf } from '../midnight/account-calls-read.js';
import { bare, type SubmittedTransaction } from '../midnight/account-deploy.js';
import { refusalForProven, refusalUnlessOnlyACallTo } from './proven-submission.js';

/**
 * Why a call is not one taking the seat of a proposal open on the account, or null. The chain takes the seat only
 * with that proposal's own invitation, which the call closes: this service never knows which proposal it was.
 */
export const seatCallRefusal = (
  tx: SubmittedTransaction,
  company: { readonly address: string; readonly openProposals: readonly string[] }
): string | null => {
  const why = refusalForProven(tx, company.address) ?? refusalUnlessOnlyACallTo(tx, 'seatInvited');
  if (why !== null) return why;
  const [proposal, ...more] = callsOnTheAccountOf(tx, company.address).flatMap((call) => [...call.closed]);
  return proposal !== undefined && more.length === 0 && company.openProposals.some((p) => bare(p) === bare(proposal))
    ? null
    : 'this call takes no seat a proposal open on the chain invites to. Nothing was sent.';
};
