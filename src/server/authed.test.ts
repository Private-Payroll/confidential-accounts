import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import express from 'express';
import type { Sql } from 'postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IdentityService } from '../core/identity.js';
import type { SessionStore } from '../core/sessions.js';
import * as sessionRows from '../db/company-store/sessions.js';
import * as userRows from '../db/company-store/users.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { PersonScopeOf } from '../db/scopes.js';
import { harness } from '../testing/an-account-harness.js';
import { thePersonOf } from '../testing/scopes-through-their-checks.js';
import { authedBy, personSignedInOf } from './authed.js';

vi.mock('../db/company-store/sessions.js', async (importOriginal) => {
  const kept = await importOriginal<typeof sessionRows>();
  return { ...kept, whyNotIn: vi.fn(kept.whyNotIn) };
});
vi.mock('../db/company-store/users.js', async (importOriginal) => {
  const kept = await importOriginal<typeof userRows>();
  return { ...kept, getUser: vi.fn(kept.getUser) };
});

/**
 * A sign-in the service could not check is answered 503 `could-not-check`, never 401: a 401 signs the person out.
 * RED WHEN: a store that throws or never answers is told 401; a definite no is not 401; a stale cookie is kept; a low session is not renewed.
 */
const scope = { domain: null, secure: false };
const open: Server[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

async function serve(sessions: SessionStore, store: PostgresStore, boundMs?: number) {
  const identity = new IdentityService(store, sessions);
  if (boundMs !== undefined) identity.checkBoundMs = boundMs;
  const app = express();
  app.get('/api/me', authedBy({ identity, cookieScope: scope, appOrigin: () => undefined }), (req, res) => {
    res.json({ id: personSignedInOf(res).person });
  });
  const server = await new Promise<Server>((up) => {
    const s = app.listen(0, '127.0.0.1', () => {
      up(s);
    });
  });
  open.push(server);
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the test server is not listening on a port');
  const { port } = address;
  return {
    identity,
    ask: (headers: Record<string, string>, search = '') =>
      fetch(`http://127.0.0.1:${port}/api/me${search}`, { headers })
  };
}

/** The store, its one sign-in read ending as `how` says. */
const unreadable = (store: PostgresStore, how: () => Promise<never>): PostgresStore => {
  store.signedIn = how;
  return store;
};

type Held = { readonly store: PostgresStore; readonly sql: Sql; readonly owner: Sql };

/** A person made through the check whose user row is then gone: a person this service does not hold. */
const notHeld = async (h: Held, id: string): Promise<PersonScopeOf> => {
  const made = await thePersonOf(h.sql, h.store, id);
  await h.owner`DELETE FROM users WHERE id = ${id}`;
  return made;
};

describe('a failure to check is 503, a definite no is 401', () => {
  it('a sign-in read that throws is 503 could-not-check, not 401', async () => {
    const { sessionStore: sessions, store } = await harness();
    const { ask } = await serve(
      sessions,
      unreadable(store, () => Promise.reject(new Error('write CONNECT_TIMEOUT db.example:5432')))
    );
    const r = await ask({ authorization: 'Bearer anything' });
    expect(r.status).toBe(503);
    const body = await r.json();
    expect(body.code).toBe('could-not-check');
    expect(body.error).toContain('the service could not check your sign-in');
    expect(JSON.stringify(body)).not.toContain('CONNECT_TIMEOUT');
    expect(r.headers.get('retry-after')).toBe('2');
  });

  it('a sign-in read that never answers is 503 within the bound, not a hang and not 401', async () => {
    const { sessionStore: sessions, store } = await harness();
    const { ask } = await serve(
      sessions,
      unreadable(store, () => new Promise<never>(() => undefined)),
      50
    );
    const r = await ask({ authorization: 'Bearer anything' });
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe('could-not-check');
  });

  it("a person's own rows that cannot be read are 503 could-not-check, not 401", async () => {
    const h = await harness();
    const { sessionStore: sessions, store } = h;
    const { token } = await sessions.issue(await thePersonOf(h.sql, h.store, 'usr_1'));
    vi.mocked(userRows.getUser).mockRejectedValueOnce(new Error('database unreadable'));
    const { ask } = await serve(sessions, store);
    const r = await ask({ authorization: `Bearer ${token}` });
    // RED WHEN: a failed read of the signed-in person's user row is answered as a definite no.
    expect([r.status, r.headers.get('retry-after'), (await r.json()).code]).toEqual([503, '2', 'could-not-check']);
  });

  it('a token whose refusal cannot be read is 503 could-not-check, not 401', async () => {
    const { sessionStore: sessions, store } = await harness();
    vi.mocked(sessionRows.whyNotIn).mockRejectedValueOnce(new Error('database unreadable'));
    const { ask } = await serve(sessions, store);
    const r = await ask({ authorization: 'Bearer never-issued' });
    // RED WHEN: a failed read of why a token is not live is answered 401, signing out a person the service could not check.
    expect([r.status, r.headers.get('retry-after'), (await r.json()).code]).toEqual([503, '2', 'could-not-check']);
  });

  it('no such live session is 401', async () => {
    const { sessionStore: sessions, store } = await harness();
    const { ask } = await serve(sessions, store);
    const r = await ask({ authorization: 'Bearer never-issued' });
    expect(r.status).toBe(401);
  });

  it('a live session of a person this service does not hold is 401, and its stale cookie is cleared', async () => {
    const h = await harness();
    const { sessionStore: sessions, store } = h;
    const { token } = await sessions.issue(await notHeld(h, 'usr_elsewhere'));
    const { ask } = await serve(sessions, store);
    const r = await ask({ cookie: `ca_session=${token}` });
    expect(r.status).toBe(401);
    expect(r.headers.get('set-cookie')).toMatch(/^ca_session=; .*Max-Age=0/);
  });

  it('a live session of a person it holds is let through', async () => {
    const h = await harness();
    const { sessionStore: sessions, store } = h;
    const { token } = await sessions.issue(await thePersonOf(h.sql, h.store, 'usr_1'));
    const { ask } = await serve(sessions, store);
    const r = await ask({ authorization: `Bearer ${token}` });
    expect(r.status).toBe(200);
    expect((await r.json()).id).toBe('usr_1');
  });
});

/**
 * A 401 tells the caller only what it knows: every token-state cause is one `session-not-valid`, and the refusal log keeps the cause.
 * RED WHEN: causes are answered differently, a cause is missing or misnamed in the log, the token reaches the log, or an unreadable cause is not a 401.
 */
describe('a 401 says one thing for every state of a token, and the log says which', () => {
  const PEOPLE = 'usr_1';
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'authed-refusals-'));
  let log = '';
  const kept = process.env.REFUSAL_LOG;
  beforeEach(() => {
    log = join(dir, `${Math.random().toString(36).slice(2)}.txt`);
    process.env.REFUSAL_LOG = log;
  });
  afterEach(() => {
    if (kept === undefined) delete process.env.REFUSAL_LOG;
    else process.env.REFUSAL_LOG = kept;
  });
  const logged = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
  const said = async (r: Response) => ({ status: r.status, ...(await r.json()) });
  const NOT_VALID = { status: 401, error: 'not signed in', code: 'session-not-valid' };

  it('no credential at all, and a cleared cookie: no-credential', async () => {
    const { sessionStore: sessions, store } = await harness();
    const { ask } = await serve(sessions, store);
    expect(await said(await ask({}))).toEqual({ status: 401, error: 'not signed in', code: 'no-credential' });
    expect((await said(await ask({ cookie: 'ca_session=' }))).code).toBe('no-credential');
    expect(logged()).toMatch(/401 GET\s+\/api\/me\n\s+no-credential: not signed in/);
  });

  it('two ca_session cookies, one of them live: two-session-cookies, signed in on neither', async () => {
    const h = await harness();
    const { sessionStore: sessions, store } = h;
    const { token } = await sessions.issue(await thePersonOf(h.sql, h.store, PEOPLE));
    const { ask } = await serve(sessions, store);
    expect(await said(await ask({ cookie: `ca_session=${token}; ca_session=extra` }))).toEqual({
      status: 401,
      error: 'not signed in',
      code: 'two-session-cookies'
    });
    expect(logged()).toMatch(/two-session-cookies: not signed in/);
    expect(logged()).not.toContain(token);
  });

  it('a sign-in nobody issued, one that ran out, one revoked and a person this service does not hold are ONE answer', async () => {
    const h = await harness();
    const { sessionStore: sessions, store } = h;
    const people = await thePersonOf(h.sql, h.store, PEOPLE);
    const ran = await sessions.issue(people, { now: new Date(Date.now() - 48 * 3600_000) });
    const revoked = await sessions.issue(people);
    await sessions.revoke(revoked.token);
    const elsewhere = await sessions.issue(await notHeld(h, 'usr_elsewhereXYZ'));
    const { ask } = await serve(sessions, store);
    const answers = [
      await ask({ authorization: 'Bearer never-issued' }),
      await ask({ authorization: `Bearer ${ran.token}` }),
      await ask({ authorization: `Bearer ${revoked.token}` }),
      await ask({ authorization: `Bearer ${elsewhere.token}` })
    ];
    const bodies = await Promise.all(answers.map(said));
    for (const b of bodies) expect(b).toEqual(NOT_VALID);
  });

  it("the log keeps each cause, the route, and the start of a known person's id, and never a token", async () => {
    const h = await harness();
    const { sessionStore: sessions, store } = h;
    const people = await thePersonOf(h.sql, h.store, PEOPLE);
    const ran = await sessions.issue(people, { now: new Date(Date.now() - 48 * 3600_000) });
    const revoked = await sessions.issue(people);
    await sessions.revoke(revoked.token);
    const elsewhere = await sessions.issue(await notHeld(h, 'usr_elsewhereXYZ'));
    const { ask } = await serve(sessions, store);
    await ask({ authorization: 'Bearer never-issued' });
    await ask({ authorization: `Bearer ${ran.token}` });
    await ask({ authorization: `Bearer ${revoked.token}` });
    await ask({ authorization: `Bearer ${elsewhere.token}` });
    const causes = [...logged().matchAll(/^\s+(session-[a-z-]+|no-such-user): not signed in(.*)$/gm)].map((m) => [
      m[1],
      m[2]
    ]);
    expect(causes).toEqual([
      ['session-unknown-or-expired', ''],
      ['session-unknown-or-expired', ''],
      ['session-revoked', ''],
      ['no-such-user', ' (person usr_else)']
    ]);
    expect(logged().match(/401 GET\s+\/api\/me/g)).toHaveLength(4);
    for (const t of [ran.token, revoked.token, elsewhere.token, 'never-issued']) expect(logged()).not.toContain(t);
    expect(logged()).not.toContain('usr_elsewhereXYZ');
  });

  /* RED WHEN: the refusal log line carries the query string of the request (it can hold anything a client sent), or loses the route. */
  it('the log line carries the route without its query string', async () => {
    const { sessionStore: sessions, store } = await harness();
    const { ask } = await serve(sessions, store);
    await ask({ authorization: 'Bearer never-issued' }, '?company=co_1&viewingKey=abc');
    expect(logged()).toMatch(/401 GET\s+\/api\/me\n/);
    expect(logged()).not.toContain('company=');
    expect(logged()).not.toContain('abc');
  });

  /* RED WHEN: the header the log opens with still says it holds only 400s, leaves out the cause of a 401, or carries a work id of this project. */
  it('the log opens with a header that says what it now holds', async () => {
    const { sessionStore: sessions, store } = await harness();
    const { ask } = await serve(sessions, store);
    await ask({});
    const header = logged().split('\n\n\n')[0]!;
    expect(header).toContain('REPORT-REFUSALS');
    expect(header).toContain('401');
    expect(header).toMatch(/cause/);
    expect(header).not.toMatch(/answered with a 400/);
    expect(header).not.toMatch(/\b(?:[STCMNR]-?[0-9]{2,4}[a-z]?)\b/);
  });

  it('a log that cannot be written does not change the answer', async () => {
    process.env.REFUSAL_LOG = join(dir, 'a-file', 'x', 'no-log');
    writeFileSync(join(dir, 'a-file'), 'x');
    const { sessionStore: sessions, store } = await harness();
    const { ask } = await serve(sessions, store);
    expect(await said(await ask({ authorization: 'Bearer x' }))).toEqual(NOT_VALID);
  });
});

describe('a person who is working is not signed out by the clock', () => {
  it('a cookie session running low is renewed on the way through, and the cookie is renewed with it', async () => {
    const h = await harness();
    const { sessionStore: sessions, store } = h;
    const usr1 = await thePersonOf(h.sql, h.store, 'usr_1');
    const issuedAt = new Date(Date.now() - 8 * 3600_000);
    const { token, expiresAt } = await sessions.issue(usr1, { now: issuedAt });
    expect(new Date(expiresAt).getTime() - Date.now()).toBeLessThan(5 * 3600_000);
    const { ask } = await serve(sessions, store);
    const r = await ask({ cookie: `ca_session=${token}` });
    expect(r.status).toBe(200);
    const cookie = r.headers.get('set-cookie') ?? '';
    const seconds = Number(/Max-Age=(\d+)/.exec(cookie)?.[1]);
    expect(seconds).toBeGreaterThan(11 * 3600);
  });
});
