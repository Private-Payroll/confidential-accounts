/** The two actions of the token converter: a public token made private, and turned back. Each is what `ACT_INTENTS` says an action is. */
import type { IntentShape } from './act-intent-shape.js';
import type { ActEnded } from './channel.js';

/** How a payment stands by the wallet's own record. `no-record`: the wallet has no record of this payment. */
export const CONVERSION_STATES = [
  'landed',
  'refused',
  'never-landed',
  'not-sent',
  'may-still-land',
  'no-record'
] as const;
export type ConversionState = (typeof CONVERSION_STATES)[number];

/** Why the wallet stopped, where the state alone does not say it. */
export const CONVERSION_STOPS = [
  'declined',
  'not-enough',
  'no-dust',
  'would-not-pay',
  'not-made',
  'out-of-time',
  'another-open',
  'another-payment',
  'not-read',
  'not-kept',
  'cannot-be-made',
  'no-account'
] as const;
export type ConversionStop = (typeof CONVERSION_STOPS)[number];

/**
 * The steps of each kind of ask, in order. The wallet tells the page only how many steps there are, so both read the
 * list from here.
 */
export const CONVERSION_STEPS = Object.freeze({
  payment: Object.freeze(['begin', 'prove', 'pay', 'arrive'] as const),
  look: Object.freeze(['look'] as const)
});
export type ConversionStep = (typeof CONVERSION_STEPS)[keyof typeof CONVERSION_STEPS][number];

/** What a page may say of one payment. Who is paid is not among it: it is always the wallet's own account. */
const CONVERSION = Object.freeze({
  fields: Object.freeze({
    /** The public token's id, both ways. */
    token: 'token' as const,
    amount: 'amount' as const,
    /**
     * The page's own number for this payment. The page asks with `lookAgain: 'no'` only once, after saving the number.
     * Every later ask for that number is a look. A new try after `not-sent` is a new payment, with a new number.
     */
    payment: 'payment' as const,
    /** `yes` only asks what became of it, and sends nothing. */
    lookAgain: 'yes-or-no' as const
  }),
  calls: Object.freeze([]),
  outcome: Object.freeze({
    /** One of `CONVERSION_STATES`, read with the action's `code` by `conversionTold`. */
    state: 'code' as const,
    /** The transaction it landed in, where the network showed it. */
    landed: 'vault' as const
  })
}) satisfies IntentShape;

export const CONVERTER_INTENTS = Object.freeze({ wrap: CONVERSION, unwrap: CONVERSION });

/** What a page is told of a payment. */
export interface ConversionTold {
  /**
   * `another-open`: an earlier payment of this token may still arrive, so this one was not started. `not-known` never
   * means "not sent".
   */
  readonly state: ConversionState | 'another-open' | 'not-known';
  readonly why: ConversionStop | null;
  /** The transaction it landed in, where the network showed it. */
  readonly landed: string | null;
}

/**
 * Reads how `wrap` or `unwrap` ended, for the page. The end's `unconfirmed` count does not say how this payment stands,
 * so it is not used.
 */
export function conversionTold({ outcome, code }: Pick<ActEnded, 'outcome' | 'code'>): ConversionTold {
  const why = CONVERSION_STOPS.find((stop) => stop === code) ?? null;
  const state = CONVERSION_STATES.find((one) => one === outcome?.['state']) ?? 'not-known';
  const landed = outcome?.['landed'];
  return {
    state: why === 'another-open' ? why : state,
    why,
    landed: state === 'landed' && typeof landed === 'string' ? landed : null
  };
}
