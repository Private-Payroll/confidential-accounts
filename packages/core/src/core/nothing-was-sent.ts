/** A refusal by whatever would have sent a transaction, marked where it is certain that nothing left this machine. */

/**
 * Thrown only when nothing reached the network, so nobody is told to look on the chain for a payment that never was.
 * The mark is a property as well as the class: `instanceof` fails across two bundles of one module.
 */
export class NothingWasSent extends Error {
  readonly nothingWasSent = true as const;
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NothingWasSent';
  }
}

/** True for anything marked as never having reached the network. */
export const saysNothingWasSent = (e: unknown): e is { readonly nothingWasSent: true } =>
  typeof e === 'object' && e !== null && Reflect.get(e, 'nothingWasSent') === true;

/**
 * The sentence a refusal ends with when it stopped a send. A caller that stopped something else passes its own ending
 * instead.
 */
export const NOTHING_SENT = ' Nothing was sent.';
