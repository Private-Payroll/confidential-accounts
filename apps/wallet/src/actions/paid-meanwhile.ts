/** What became of a payment proposal another window or device paid while this one was getting ready to charge it. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { PaymentStillInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import { settlePaymentInFlight } from 'vaults-web-shared/vault-payment-settled.js';

import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import type { OneOffPaymentReach } from './one-off-payment.js';
import { keptPaymentSettled, payDoorsFor } from './one-off-payment-doors.js';
import { onTheChain, stopOfAClose } from './proposal-kinds.js';

/**
 * Whether another window or device paid this proposal first: `paid` when the account shows it closed by payment, a
 * refusal while this browser still has one of its payments on the way, and null otherwise. Sends nothing.
 */
export async function paidMeanwhile(
  ctx: StepContext,
  r: CompanyReach,
  reach: OneOffPaymentReach,
  payment: { readonly proposal: string; readonly vault: Hex }
): Promise<'paid' | PaymentStillInFlight | null> {
  const proposal = payment.proposal.toLowerCase();
  const closedByPaying = async (): Promise<boolean> => {
    const now = await onTheChain(r, proposal);
    return now?.held === 'closed' && stopOfAClose({ changesTheCompany: false }, now) === 'paid';
  };
  if (await closedByPaying()) {
    await keptPaymentSettled(ctx, r, reach, payment.vault);
    return 'paid';
  }
  const doors = payDoorsFor(ctx, r, reach);
  const kept = await doors.inFlight.get(payment.vault);
  if (kept?.pays?.proposal.toLowerCase() !== proposal) return null;
  try {
    await settlePaymentInFlight(doors, payment.vault);
  } catch (e) {
    return e instanceof PaymentStillInFlight ? e : null;
  }
  /* It landed as it was looked for: the account is asked once more. */
  return (await closedByPaying()) ? 'paid' : null;
}
