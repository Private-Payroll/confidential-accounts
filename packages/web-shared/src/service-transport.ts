/* How this page talks to the service: one fetch to this page's own origin, with the person's sign-in, whose non-success
 * answers come back as errors a screen can tell apart; the sign-in itself is handed in by the module that holds it. */
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import { ServiceNotReached } from './hand-over.js';
import { isReadMethod, serviceRead } from './read-bound.js';

/** What this file needs from the sign-in this tab holds, handed in once by the module that holds it. */
interface SignInHeld {
  /** The person this tab is signed in as, or null. */
  readonly person: () => { readonly id: string } | null;
  /** Whether this tab has a live session. */
  readonly isLive: () => boolean;
  /** The service said the sign-in is gone (`no-session`) or now somebody else's (`another-person`): forget everything
   * held locally, and remember which. */
  readonly lost: (why: 'no-session' | 'another-person') => void;
}

/* Until a sign-in is handed in, nobody is signed in and there is nothing to forget. */
let signIn: SignInHeld = { person: () => null, isLive: () => false, lost: () => undefined };

/** Hands this file the sign-in this tab holds. */
export function theSignInIsHeldBy(held: SignInHeld): void {
  signIn = held;
}

/** Whether this tab has a live session: the one question the wallet asks and the company's creation put to the sign-in. */
export const sessionIsLive = (): boolean => signIn.isLive();

export class AuthError extends Error {}
/** The sign-in this tab sent belongs to somebody else: an `AuthError` to every caller, told apart only when signing
 * out, since that session is still live in this browser. */
export class AnotherPersonError extends AuthError {}

/** The service answered 503 `could-not-check`: it could not look up this sign-in, which says nothing of the person,
 * so nobody is signed out and the page asks again. */
export class CouldNotCheckError extends Error {}

/** The service holds no record at the address asked for (a 404). The message is the service's own. */
export class NotOnTheService extends Error {}

/** The service refused a request, with its mark that nothing was sent when its body carries one; `code` is why a fee
 * was not paid, kept only from a 422 whose body says nothing was sent. */
export class ServiceRefused extends Error {
  readonly code: 'fee-not-paid' | undefined;
  readonly nothingWasSent?: true;
  constructor(
    message: string,
    readonly body: Record<string, unknown>,
    status?: number
  ) {
    super(message);
    const named = body['code'];
    this.code = status === 422 && body['nothingWasSent'] === true && named === 'fee-not-paid' ? named : undefined;
    if (body['nothingWasSent'] === true) this.nothingWasSent = true;
  }
}

/** A request's status and body, as one fetch of the service answered it; a body that is not JSON is `{}`. */
interface PageAnswer {
  readonly status: number;
  readonly body: unknown;
}

/* The page's one fetch of the service, to this product's own server only, saying who this tab was prepared for; no
 * answer at all is `ServiceNotReached`, since the browser cannot tell whether what it carried arrived. */
const pageFetch = async (path: string, init: RequestInit, who: string | null): Promise<PageAnswer> => {
  if (!path.startsWith('/api/')) throw new Error("a request is sent to this product's own server and nowhere else");
  let r: Response;
  try {
    r = await fetch(path, {
      ...init,
      /* The sign-in cookie rides on this, and only to this page's own origin. */
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        /* Who this tab was prepared for: a sign-in in another tab changes the browser's, and the server refuses a
         * request whose session is somebody else's rather than write this tab's keys under them. */
        ...(who ? { 'x-signed-in-as': who } : {}),
        ...(init.headers ?? {})
      }
    });
  } catch (e) {
    throw new ServiceNotReached(
      `the company's service could not be reached (${messageOf(e).replace(/\.\s*$/u, '')})`,
      false
    );
  }
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
};

const apiOnce = async (path: string, opts: RequestInit = {}) => {
  const { status, body: answered } = await pageFetch(path, opts, signIn.person()?.id ?? null);
  /* The service's answer, read as the body of a JSON response is: its fields are each caller's to check. */
  const body: Awaited<ReturnType<Response['json']>> = answered;
  if (status === 401) {
    signIn.lost('no-session');
    throw new AuthError(body?.error ?? 'not signed in');
  }
  if (status === 409 && body?.code === 'another-person') {
    signIn.lost('another-person');
    throw new AnotherPersonError(body.error);
  }
  if (status === 503 && body?.code === 'could-not-check')
    throw new CouldNotCheckError(body?.error ?? 'the service could not check your sign-in');
  if (status === 404) throw new NotOnTheService(body?.error ?? `request failed: ${status}`);
  if (status < 200 || status > 299)
    throw new ServiceRefused(
      body?.error ?? `request failed: ${status}`,
      typeof body === 'object' && body !== null ? body : {},
      status
    );
  return body;
};

export const api = (path: string, opts?: RequestInit & { read?: boolean }) => {
  const { read, ...init } = opts ?? {};
  if (read !== true && !isReadMethod(init.method)) return apiOnce(path, init);
  return serviceRead(`The service (${path.split('?')[0]})`, (signal) => apiOnce(path, { ...init, signal }));
};

/**
 * The page's one transport to the service, as the company's records source takes it (records-source.ts,
 * `serviceSource`): the same function as `api`, named for what reads the company through it.
 */
export const serviceCall = api;

/** A request as the quiet form sends it, and the status and body it was answered with. */
export type PageSend = (
  path: string,
  init: {
    readonly method: 'GET' | 'PUT' | 'POST';
    readonly body?: string;
    readonly signal?: AbortSignal;
    readonly headers?: Readonly<Record<string, string>>;
  }
) => Promise<PageAnswer>;

/** One request whose answer the caller reads itself, prepared for the person `signedInAs` names: any status comes back
 * with its body and the sign-in is told nothing, so a 401 signs nothing out. */
export const serviceAnswered =
  (signedInAs: () => string | null): PageSend =>
  (path, init) =>
    pageFetch(
      path,
      {
        method: init.method,
        ...(init.body === undefined ? {} : { body: init.body }),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
        ...(init.headers === undefined ? {} : { headers: init.headers })
      },
      signedInAs()
    );
