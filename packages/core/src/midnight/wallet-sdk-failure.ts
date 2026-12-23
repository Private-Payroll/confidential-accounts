/** Reading what the wallet SDK rejects with: the error that ended a submission, and each cause beneath it. */
import { Cause, Option, Predicate, Runtime } from 'effect';

/** The failure an Effect fiber rejected with, or the value itself when it is not a fiber's failure. */
const failureOf = (e: unknown): unknown =>
  Runtime.isFiberFailure(e) ? Option.getOrElse(Cause.failureOption(e[Runtime.FiberFailureCauseId]), () => e) : e;

/**
 * The error that ended a submission.
 *
 * @param e What the submission rejected with.
 * @returns The first of the AggregateError the wallet SDK raises when its release fails too, or `e` itself.
 */
export const submissionRejectionOf = (e: unknown): unknown => {
  const first: unknown = e instanceof AggregateError && e.errors.length > 0 ? e.errors[0] : e;
  return first;
};

/**
 * A thrown value and each cause beneath it, each fiber's failure unwrapped.
 *
 * @param e What was thrown.
 * @returns The value first, then its causes, at most sixteen and none twice.
 */
export const causesOf = (e: unknown): unknown[] => {
  const chain: unknown[] = [];
  let next = failureOf(e);
  while (next !== undefined && next !== null && chain.length < 16 && !chain.includes(next)) {
    chain.push(next);
    next = Predicate.hasProperty(next, 'cause') ? failureOf(next.cause) : undefined;
  }
  return chain;
};
