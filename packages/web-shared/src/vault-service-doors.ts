/**
 * **WHAT THE COMPANY'S VAULT ROUTES ANSWER, AS A DEVICE TAKES IT**: a refusal keeps the service's mark of whether
 * anything was sent; a service that gives no answer is passed on as it is.
 */
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { CompanyChangedMeanwhile } from './company-view-probe.js';
import { saysNothingWasSent, serviceNotReached } from './hand-over.js';

/** A field a thrown value carries, or `undefined` when it is no object. */
const fieldOf = (e: unknown, key: string): unknown =>
  typeof e === 'object' && e !== null ? Reflect.get(e, key) : undefined;

/** Whether a refusal says this send was never handed over: a mark it carries, or a view's refusal at the head of a write. */
const thisSendNotSent = (e: unknown): boolean =>
  saysNothingWasSent(e) || fieldOf(e, 'thisSendNotSent') === true || e instanceof CompanyChangedMeanwhile;

/**
 * A refusal keeps whether anything was sent, the service's status and code, and itself as the cause, so a hand-over
 * sees a service that took nothing; a service that gave no answer is passed on as it is.
 */
export const marked = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (e) {
    if (serviceNotReached(e)) throw e;
    const message = messageOf(e);
    const status = fieldOf(e, 'status');
    const code = fieldOf(e, 'code');
    throw Object.assign(new Error(message, { cause: e }), {
      nothingWasSent: thisSendNotSent(e),
      ...(typeof status === 'number' ? { status } : {}),
      ...(typeof code === 'string' ? { code } : {})
    });
  }
};
