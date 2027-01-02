/** What a call taking a seat on an invitation must look like before its fee is paid. */
import { callsOnTheAccountOf } from '../midnight/account-calls-read.js';
import { bare, type SubmittedTransaction } from '../midnight/account-deploy.js';
import { refusalForProven, refusalUnlessOnlyACallTo } from './proven-submission.js';

/**
 * Why a call does not take the seat that one open proposal on the account offers, or null. The chain seats only the
 * holder of that proposal's own invitation, and the call closes it; this service never learns whose it was.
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
