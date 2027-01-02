/**
 * The payments of a raise, as a signer's device checks them against the vault, and a digest that shows whether two
 * readings hold the same payments.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/** One payment as it is checked: its payee's kind, its token and its amount, and nothing else. */
export interface PaymentChecked<K extends string = string, A extends string | bigint = string | bigint> {
  readonly kind: K;
  readonly token: string;
  readonly amount: A;
}

/** A payment the run records, as it is checked: its payee's kind, its token and its amount. */
export const paymentChecked = <K extends string>(f: {
  readonly payee: { readonly kind: K };
  readonly token: string;
  readonly amount: bigint;
}): PaymentChecked<K, bigint> => ({ kind: f.payee.kind, token: f.token, amount: f.amount });

/** The payments as they cross to a device: the amount written as decimal digits, because a wire carries no bigint. */
export const paymentsOnTheWire = <K extends string>(
  payments: readonly PaymentChecked<K>[]
): PaymentChecked<K, string>[] => payments.map((p) => ({ kind: p.kind, token: p.token, amount: String(p.amount) }));

const DOMAIN = 'device-raise/payments-checked/1\n';

/** The digest of the payments a device checks, in the order the run's tree is built in; an amount that is not a whole
 * number is refused, and one written two ways digests the same. */
export function paymentsCheckedDigest(payments: Iterable<PaymentChecked>): string {
  const rows: string[][] = [];
  for (const { kind, token, amount } of payments) {
    const whole = typeof amount === 'bigint' ? amount : /^[0-9]+$/u.test(amount) ? BigInt(amount) : null;
    if (whole === null || whole < 0n) {
      throw new Error(
        `a payment amount of ${String(amount)} is not a whole number, so the payments cannot be compared.`
      );
    }
    rows.push([String(kind), String(token).toLowerCase(), whole.toString()]);
  }
  return bytesToHex(sha256(utf8ToBytes(DOMAIN + JSON.stringify(rows))));
}

/* The refusal below breaks its runs of short words, so the refusal log does not take it for a recovery phrase. */

/**
 * The refusal shown on the device when the payments in the written proposal differ from those the company's records
 * hold now. It is shown before the vault is checked or anything is built.
 */
export const WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED =
  'the payments on this run now are not the payments in the proposal written ' +
  'down for it, so this device did not build it. Nothing was sent. Reload the page and send it again. If this comes ' +
  'back, the run changed after the proposal was written down: withdraw the proposal and raise the run again.';
