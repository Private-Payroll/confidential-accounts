/** Why a proof server gave no proof of a payment, and what it holds of it. */

/** What each failure says the server did. The first two were sent nothing; the others may hold the payment. */
const FAILURES = {
  /* Asked first whether it proves, it did not say so. */
  'not-answering': 'the proof server did not answer as one, and was sent nothing.',
  'not-sent': 'the time for this payment passed before anything was sent to the proof server.',
  'answered-otherwise': 'the proof server was sent the payment and answered without a proof.',
  'no-proof': 'the proof server was asked to prove the payment and gave no proof.'
} as const;
export type ProofServerFailure = keyof typeof FAILURES;

/** Whether the server was sent nothing of the payment, so it holds none it could send. */
export const wasSentNothing = (why: ProofServerFailure | null): boolean =>
  why === 'not-answering' || why === 'not-sent';

const isFailure = (kind: unknown): kind is ProofServerFailure =>
  typeof kind === 'string' && Object.hasOwn(FAILURES, kind);

/** A payment a proof server did not prove: this device sent it to nobody else, and nothing of it to the network. */
export class ProofServerFailed extends Error {
  constructor(
    readonly kind: ProofServerFailure,
    options?: ErrorOptions
  ) {
    super(`${FAILURES[kind]} This device sent nothing to the network.`, options);
    this.name = 'ProofServerFailed';
  }
}

/** This device's own failure to make a payment ready for a proof server, which was asked nothing and holds nothing of it. */
export class ServerNotAsked extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'ServerNotAsked';
  }
}

/** Whether `e` says so, as it was thrown or as it crossed from the worker. */
export const serverNotAsked = (e: unknown): boolean => e instanceof Error && e.name === 'ServerNotAsked';

/** The failure `e` is, as it was thrown or as it crossed from the worker that asked the server; null for any other error. */
export const proofServerFailureOf = (e: unknown): ProofServerFailure | null =>
  e instanceof Error && e.name === 'ProofServerFailed' && 'kind' in e && isFailure(e.kind) ? e.kind : null;
