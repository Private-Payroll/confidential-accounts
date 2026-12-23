/* Whether one payment of an approved run may be paid now, asked before anything is built or sent. */
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';

import { refusedBeforeSending } from './hand-over.js';

/**
 * Refuses, before anything is sent, a payment the company's account already records as paid, or one outside its run's window.
 * @throws Error marked as nothing sent.
 */
export function refuseUnlessPayableNow(
  now: Date,
  order: Pick<PrivatePaymentOrderOnTheWire, 'opensAt' | 'closesAt'>,
  payment: Pick<PrivatePaymentOnTheWire, 'paid'>
): void {
  if (payment.paid === true) {
    throw refusedBeforeSending(
      new Error("the company's account already records this person paid for this run. Nothing was sent.")
    );
  }
  const seconds = BigInt(Math.floor(now.getTime() / 1000));
  if (seconds < BigInt(order.opensAt) || seconds >= BigInt(order.closesAt)) {
    throw refusedBeforeSending(
      new Error(
        'this run can be paid only inside the window its signers approved, and it is not open now. ' +
          'Nothing was sent.'
      )
    );
  }
}
