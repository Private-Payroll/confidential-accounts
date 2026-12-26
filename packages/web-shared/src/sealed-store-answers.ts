/** How a sealed store reads what the service answered it, and judges a version read once more where that can change. */
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';

import { CompanyChangedMeanwhile, ViewEnded } from './company-view-probe.js';
import type { FilingJudge, FreshJudge, ThroughTheView } from './sealed-store-reach.js';
import { FilingNotBelieved } from './sealed-store-refusals.js';

/** Whether a value read off an answer is an object whose fields can be read. */
export const isFields = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null;

/** One field of a value read off an answer, or undefined where the value is not an object. */
export const fieldOf = (v: unknown, field: string): unknown => (isFields(v) ? v[field] : undefined);

/** The message a thrown value carries, or the value itself as text. */
export const messageOf = (cause: unknown): string => {
  const message = fieldOf(cause, 'message');
  return message === undefined || message === null ? String(cause) : String(message);
};

/** What the service said when it refused a filing sent through the view, when the refusal carries its answer. */
export const refusalOf = (cause: unknown): Readonly<Record<string, unknown>> | null => {
  const body = fieldOf(cause, 'body');
  return isFields(body) ? body : null;
};

/** Whether a filing through the view was stopped before anything was sent: the company changed, or the view had ended. */
export const stoppedBeforeSending = (cause: unknown): boolean =>
  cause instanceof CompanyChangedMeanwhile || cause instanceof ViewEnded;

/** The status a read through the view stands for: the record's own read, answered. */
export const ANSWERED = 200;

/** The reason a refusal's answer gives, or that it gave none. */
export const said = (body: unknown): string => {
  const e = fieldOf(body, 'error');
  return typeof e === 'string' ? e : 'no reason given';
};

/**
 * How a filing sent through the view failed: refused and not filed when nothing was sent or the service answered 4xx;
 * otherwise (a 5xx, no status or no answer) not confirmed, since it may have been filed.
 */
export const filingFailureOf = (
  cause: unknown
): { readonly refused: true; readonly status: number | null; readonly why: string } | { readonly refused: false } => {
  const told = fieldOf(cause, 'status');
  const status = typeof told === 'number' ? told : null;
  if (fieldOf(cause, 'thisSendNotSent') !== true && !(status !== null && status >= 400 && status < 500))
    return { refused: false };
  const body = refusalOf(cause);
  return {
    refused: true,
    status,
    why: body === null ? String(fieldOf(cause, 'message') ?? 'no reason given') : said(body)
  };
};

/**
 * Whether the version the service told taken holds these bytes, read back through the view: undefined when it could not
 * be read; `takenIn` finds the version in the answer, and `digestOf` digests it.
 */
export const takenVersionHolds = async (
  every: () => Promise<unknown>,
  takenIn: (answer: unknown) => unknown,
  digestOf: (taken: unknown) => string,
  digest: string
): Promise<boolean | undefined> => {
  try {
    const taken = takenIn(await every());
    return taken === undefined ? undefined : digestOf(taken) === digest;
  } catch {
    /* A read that failed, or a view the refused filing ended, is no reading: whose version it is stays unknown. */
    return undefined;
  }
};

/**
 * A read judged, and judged once more over a fresh held answer when the judge says it may be behind
 * (`FilingJudge.heldBehind`). A refusal that stands is given to `settle`, which throws, or resolves for one last judging.
 */
export const judgedOnce = async <T>(
  judge: FreshJudge,
  asked: RecordsAsked | undefined,
  reach: Pick<ThroughTheView, 'heldAgain'>,
  use: (judge: FilingJudge) => T | Promise<T>,
  settle: (judge: FilingJudge, refused: FilingNotBelieved) => Promise<void> = async (_judge, refused) => {
    throw refused;
  }
): Promise<T> => {
  let by = await judge(asked);
  let refused: FilingNotBelieved;
  try {
    return await use(by);
  } catch (e) {
    if (!(e instanceof FilingNotBelieved)) throw e;
    refused = e;
  }
  if (by.heldBehind?.({ code: refused.code, says: refused.why }) === true && reach.heldAgain !== undefined) {
    await reach.heldAgain();
    by = await judge(asked);
    try {
      return await use(by);
    } catch (e) {
      if (!(e instanceof FilingNotBelieved)) throw e;
      refused = e;
    }
  }
  await settle(by, refused);
  return use(await judge(asked));
};
