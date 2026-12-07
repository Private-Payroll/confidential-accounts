import type express from 'express';
import { z } from 'zod';

import { type IdentityService, KeyBundleVersionRequired, StaleKeyBundle, TooManyAttempts } from '../core/identity.js';
import { type WalletIdentityService, WalletSignInError } from '../core/wallet-identity.js';
import { personSignedInOf, userSignedInOf } from './authed.js';
import {
  answerCarriesToken,
  clearedSessionCookie,
  type CookieScope,
  credentialOf,
  sessionCookie
} from './session-cookie.js';

/** What the sign-in routes are built from: the identity service, the wallet sign-in (or why it is off), and the server's gates. */
export interface SignInRouteParts {
  readonly identity: IdentityService;
  readonly cookieScope: CookieScope;
  readonly walletIdentity: WalletIdentityService | null;
  readonly walletIdentityRefusal: string;
  readonly authed: express.RequestHandler;
  readonly wrap: (fn: express.RequestHandler) => express.RequestHandler;
  readonly context: (req: express.Request) => { ip: string | null; userAgent: string | null };
}

/** Mounts the routes that sign a person in with their wallet, list and end their sessions, and read and write their saved keys. */
export function signInRoutes(app: express.Express, parts: SignInRouteParts): void {
  const { identity, cookieScope, walletIdentity, walletIdentityRefusal, authed, wrap, context } = parts;

  /* The sign-in token as sent (the bearer header, else the sign-in cookie) or '', for anything that revokes it. */
  const bearer = (req: express.Request) => credentialOf(req.headers).token;

  /** The wallet sign-in service, or the answer that says why it is off. */
  const walletService = (res: express.Response): WalletIdentityService | null => {
    if (walletIdentity) return walletIdentity;
    res.status(503).json({ error: walletIdentityRefusal });
    return null;
  };

  /* Two halves of a challenge: `nonce` goes to the wallet and back inside the signature; `handle` never leaves this page. */
  app.post(
    '/api/auth/wallet/challenge',
    wrap(async (req, res) => {
      const svc = walletService(res);
      if (!svc) return;
      try {
        res.json(await svc.challenge(context(req)));
      } catch (e) {
        if (e instanceof TooManyAttempts) {
          res.setHeader('Retry-After', String(e.retryAfterSeconds));
          res.status(429).json({ error: e.message, retryAfterSeconds: e.retryAfterSeconds });
          return;
        }
        throw e;
      }
    })
  );

  /*
   * `response` stays `z.unknown()`: the service parses it totally with named codes, and a second shape here would drift.
   * `inviteToken` is optional and lets the reused-subwallet refusal happen at sign-in; it runs again where membership is made.
   */
  app.post(
    '/api/auth/wallet',
    wrap(async (req, res) => {
      const svc = walletService(res);
      if (!svc) return;
      const b = z
        .object({
          handle: z.string().min(1),
          nonce: z.string().min(1),
          response: z.unknown(),
          inviteToken: z.string().min(1).optional()
        })
        .parse(req.body);
      try {
        const r = await svc.signIn(b, context(req));
        /* A browser gets the cookie and never the token: `HttpOnly` is worth nothing if the token is also in this body. */
        res.setHeader('Set-Cookie', sessionCookie(r.session.token, r.session.expiresAt, cookieScope));
        res.json({
          user: { id: r.user.id, email: r.user.email, name: r.user.name },
          session: answerCarriesToken(req.headers) ? r.session : { expiresAt: r.session.expiresAt },
          address: r.address,
          created: r.created
        });
      } catch (e) {
        if (e instanceof TooManyAttempts) {
          res.setHeader('Retry-After', String(e.retryAfterSeconds));
          res.status(429).json({ error: e.message, retryAfterSeconds: e.retryAfterSeconds });
          return;
        }
        if (e instanceof WalletSignInError) {
          /* One status for every way of failing, with the code beside it. */
          res.status(401).json({ error: e.message, code: e.code });
          return;
        }
        throw e;
      }
    })
  );

  app.get(
    '/api/me/sessions',
    authed,
    wrap(async (req, res) => {
      res.json({ sessions: await identity.listSessions(personSignedInOf(res), bearer(req)) });
    })
  );

  /** Sign out. The token is dead when this returns, on this process and every other one. */
  app.post(
    '/api/auth/logout',
    authed,
    wrap(async (req, res) => {
      await identity.signOut(bearer(req));
      /* The row is what makes the token dead; the cookie is cleared so the browser
       * stops sending a dead one. */
      res.setHeader('Set-Cookie', clearedSessionCookie(cookieScope));
      res.json({ ok: true });
    })
  );

  /** Sign out everywhere else, keeping the tab that asked. */
  app.post(
    '/api/me/sessions/others/revoke',
    authed,
    wrap(async (req, res) => {
      const ended = await identity.signOutEverywhere(personSignedInOf(res), bearer(req));
      res.json({ ended });
    })
  );

  /* The id is a twelve-character handle, not a credential; `endSession` is held to the signed-in person. */
  app.post(
    '/api/me/sessions/:id/revoke',
    authed,
    wrap(async (req, res) => {
      const ended = await identity.endSession(personSignedInOf(res), String(req.params.id));
      if (!ended) return res.status(404).json({ error: 'no such session' });
      res.json({ ok: true });
    })
  );

  /* The person's saved keys, sealed under the key their wallet releases: opaque to this service. */
  app.get(
    '/api/me/keys',
    authed,
    wrap(async (req, res) => {
      const u = userSignedInOf(res);
      res.json({
        keyBundle: u.keyBundle,
        /* A client cannot write safely without knowing which version it read. */
        version: u.keyBundleVersion ?? 0
      });
    })
  );

  app.put(
    '/api/me/keys',
    authed,
    wrap(async (req, res) => {
      const b = z
        .object({
          keyBundle: z.object({ iv: z.string(), tag: z.string(), body: z.string() }),
          /* The first write has nothing to replace; every later one names the version it replaces, so an older copy never goes over a newer. */
          ifVersion: z.number().int().min(0).optional()
        })
        .parse(req.body);
      try {
        const u = await identity.updateKeyBundle(personSignedInOf(res), b.keyBundle, b.ifVersion);
        res.json({ ok: true, version: u.keyBundleVersion });
      } catch (e) {
        if (e instanceof KeyBundleVersionRequired) {
          res.status(409).json({ code: 'version-required', error: e.message, currentVersion: e.currentVersion });
          return;
        }
        if (e instanceof StaleKeyBundle) {
          res.status(409).json({ error: e.message, currentVersion: e.currentVersion });
          return;
        }
        throw e;
      }
    })
  );
}
