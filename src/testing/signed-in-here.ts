/** The service's own sign-in for a route under test: the person a test header names, signed in through the real check. */
import type express from 'express';
import type { Sql } from 'postgres';

import { PostgresStore } from '../db/postgres-store.js';
import type { SignedIn } from '../db/scopes.js';
import { keepSignedIn } from '../server/authed.js';
import { aSignInIssued } from './scopes-through-their-checks.js';

const TEST_PERSON = 'x-test-person';

interface SignInsKept {
  readonly store: Promise<PostgresStore>;
  readonly issued: Map<string, Promise<{ readonly token: string }>>;
}

/* One sign-in per person per database, kept from before it is issued, so no two requests issue one each. */
const kept = new WeakMap<Sql, SignInsKept>();

const signedInAs = async (sql: Sql, person: string): Promise<SignedIn> => {
  const here: SignInsKept = kept.get(sql) ?? { store: PostgresStore.open(sql), issued: new Map() };
  kept.set(sql, here);
  const pending = here.issued.get(person);
  /* A sign-in that failed to issue failed the request that issued it; this request issues one again. */
  const token =
    pending === undefined
      ? null
      : await pending.then(
          (issued) => issued.token,
          () => null
        );
  if (token !== null) {
    const again = await (await here.store).signedIn(token);
    if ('user' in again) return again;
  }
  const issuing = here.store.then((store) => aSignInIssued(sql, store, person));
  here.issued.set(person, issuing);
  return (await issuing).signed;
};

/** Signs in the person the test header names, as `authedBy` would, or answers 401 when it names none. */
export const signedInByTheTestHeader =
  (sql: () => Sql): express.RequestHandler =>
  (req, res, next) => {
    const person = req.headers[TEST_PERSON];
    if (typeof person !== 'string') {
      res.status(401).json({ error: 'sign in' });
      return;
    }
    signedInAs(sql(), person).then((signed) => {
      keepSignedIn(res, signed);
      next();
    }, next);
  };
