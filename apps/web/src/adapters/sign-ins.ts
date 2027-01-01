/** The person's sign-ins as the service lists them, and ending one of them or all the others. */
import { ServiceNotReached } from 'vaults-web-shared/hand-over.js';
import { personOnPage } from 'vaults-web-shared/person-on-page.js';
import { SERVICE_READ_BOUND_MS } from 'vaults-web-shared/read-bound.js';
import { NotOnTheService } from 'vaults-web-shared/service-transport.js';

/** One sign-in of the person signed in, as the service recorded it. */
export interface SignIn {
  readonly id: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  /** The browser as it named itself, or null when the service recorded none. */
  readonly userAgent: string | null;
  /** Whether this is the sign-in the page asked with. */
  readonly current: boolean;
}

/** How an ask to end a sign-in went. `unanswered` leaves it unknown whether the service ended it. */
export const ENDING = { ended: 'ended', refused: 'refused', unanswered: 'unanswered' } as const;
export type Ending = (typeof ENDING)[keyof typeof ENDING];

const isTime = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));

const signInFrom = (row: unknown): SignIn | null => {
  const r = (row ?? {}) as Partial<Record<keyof SignIn, unknown>>;
  const { id, issuedAt, expiresAt, userAgent, current } = r;
  if (typeof id !== 'string' || !isTime(issuedAt) || !isTime(expiresAt) || typeof current !== 'boolean') return null;
  if (userAgent !== null && typeof userAgent !== 'string') return null;
  return { id, issuedAt, expiresAt, userAgent, current };
};

/** Every sign-in the service lists, or null when it gave no list that can be read whole. */
export async function readSignIns(): Promise<readonly SignIn[] | null> {
  try {
    const answered: unknown = await personOnPage.signIns();
    const answer = (answered ?? {}) as { sessions?: unknown };
    if (!Array.isArray(answer.sessions)) return null;
    const rows = (answer.sessions as unknown[]).map(signInFrom);
    return rows.every((row) => row !== null) ? rows : null;
  } catch {
    /* Refused, unreachable or too slow: the page says no list was given. */
    return null;
  }
}

/* Ending a sign-in twice does no harm, so these sends alone are given up on after the bound of a read. */
const end = async (ask: (signal: AbortSignal) => Promise<unknown>, goneIsEnded: boolean): Promise<Ending> => {
  try {
    await ask(AbortSignal.timeout(SERVICE_READ_BOUND_MS));
    return ENDING.ended;
  } catch (e) {
    if (goneIsEnded && e instanceof NotOnTheService) return ENDING.ended;
    return e instanceof ServiceNotReached ? ENDING.unanswered : ENDING.refused;
  }
};

/** Ends one listed sign-in; one the service no longer holds is ended already. */
export const endSignIn = (id: string): Promise<Ending> => end((signal) => personOnPage.endSignIn(id, signal), true);

/** Ends every sign-in of this person but the one asking. */
export const endOtherSignIns = (): Promise<Ending> => end((signal) => personOnPage.endOtherSignIns(signal), false);
