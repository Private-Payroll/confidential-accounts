import type express from 'express';
import type { User } from 'vaults-core/core/types.js';

import { CouldNotCheck, NoSuchUser, NotSignedIn } from '../core/identity.js';
import type { PersonScopeOf, SignedIn } from '../db/scopes.js';
import { appendRefusal } from './refusal-log.js';
import {
  anotherPersonRefusal,
  clearedSessionCookie,
  type CookieScope,
  credentialOf,
  crossSiteWriteRefusal,
  sessionCookie,
  SIGNED_IN_AS_HEADER
} from './session-cookie.js';
import type {} from './signed-in-request.js';

/** The one code a 401 carries for every state of a token. Which state it was goes to the refusal log only. */
export const SESSION_NOT_VALID = 'session-not-valid';

const USER_ID_LOGGED_CHARS = 8;

/** Keeps the sign-in a check read for the rest of this request. */
export const keepSignedIn = (res: express.Response, signed: SignedIn): void => {
  res.locals.signedIn = signed;
};

/** The sign-in `authedBy` read for this request, or null on a route it did not run on. */
export const signedInOf = (res: express.Response): SignedIn | null => {
  return res.locals.signedIn ?? null;
};

const admitted = (res: express.Response): SignedIn => {
  const signed = signedInOf(res);
  if (signed === null) throw new Error('this route names the person only after the sign-in check admitted them.');
  return signed;
};

/**
 * The person `authedBy` admitted to this request.
 * @throws when the route did not run the sign-in check first.
 */
export const personSignedInOf = (res: express.Response): PersonScopeOf => admitted(res).person;

/**
 * The user row the sign-in check read for this request.
 * @throws when the route did not run the sign-in check first.
 */
export const userSignedInOf = (res: express.Response): User => admitted(res).user;

/** What a 503 from the sign-in check says: a failure to look, never an answer about the person. */
export const COULD_NOT_CHECK = {
  code: 'could-not-check',
  error:
    'the service could not check your sign-in. You are still signed in; nothing was changed. Try again in a moment.',
  retryAfterSeconds: 2
} as const;

/**
 * The gate every signed-in route goes through: a definite no answers 401 with one code, a failure to look 503.
 * A live sign-in is kept for the request, and one running low is renewed with its cookie.
 */
export const authedBy =
  (deps: {
    readonly identity: {
      signIn(token: string): Promise<SignedIn>;
      renew(token: string): Promise<string | null>;
    };
    readonly cookieScope: CookieScope;
    readonly appOrigin: () => string | undefined;
  }): express.RequestHandler =>
  async (req, res, next) => {
    const credential = credentialOf(req.headers);
    const refusal = crossSiteWriteRefusal(
      {
        method: req.method,
        via: credential.via,
        origin: req.headers.origin,
        fetchSite: req.headers['sec-fetch-site'] as string | undefined
      },
      deps.appOrigin()
    );
    if (refusal !== null) {
      res.status(403).json({ error: refusal });
      return;
    }
    const refused = (cause: string, person?: string): void => {
      appendRefusal(
        req.method,
        req.baseUrl + req.path,
        401,
        cause,
        person === undefined ? 'not signed in' : `not signed in (person ${person.slice(0, USER_ID_LOGGED_CHARS)})`
      );
    };
    if (credential.via === 'none') {
      refused(credential.why);
      res.status(401).json({ error: 'not signed in', code: credential.why });
      return;
    }
    let signed: SignedIn;
    try {
      signed = await deps.identity.signIn(credential.token);
    } catch (e: unknown) {
      if (e instanceof CouldNotCheck) {
        res.setHeader('Retry-After', String(COULD_NOT_CHECK.retryAfterSeconds));
        res.status(503).json({
          error: COULD_NOT_CHECK.error,
          code: COULD_NOT_CHECK.code,
          retryAfterSeconds: COULD_NOT_CHECK.retryAfterSeconds
        });
        return;
      }
      if (e instanceof NoSuchUser && credential.via === 'cookie') {
        res.setHeader('Set-Cookie', clearedSessionCookie(deps.cookieScope));
      }
      const known = e instanceof NotSignedIn || e instanceof NoSuchUser ? e : null;
      refused(known?.code ?? 'session-unknown-or-expired', e instanceof NoSuchUser ? e.userId : undefined);
      res.status(401).json({ error: known?.message ?? 'not signed in', code: SESSION_NOT_VALID });
      return;
    }

    const userId = signed.person.person;
    const another = anotherPersonRefusal(req.headers[SIGNED_IN_AS_HEADER], userId);
    if (another !== null) {
      res.status(409).json({ error: another, code: 'another-person' });
      return;
    }
    const renewedTo = await deps.identity.renew(credential.token);
    if (renewedTo !== null && credential.via === 'cookie') {
      res.setHeader('Set-Cookie', sessionCookie(credential.token, renewedTo, deps.cookieScope));
    }
    keepSignedIn(res, signed);
    next();
  };
