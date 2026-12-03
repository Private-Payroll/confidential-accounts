/** The rate limiter against a real Postgres: a hundred attempts at once count as a hundred, a property of the
 * database that a mock cannot show. */
import { readFileSync } from 'node:fs';

import type { Sql } from 'postgres';
import { beforeEach, describe, expect, it } from 'vitest';

import { freshDatabase } from '../testing/fresh-store.js';
import { DEFAULT_POLICY, FALLBACK_POLICY, PostgresRateLimiter, type RateLimiter, windowStart } from './rate-limit.js';

/** A scope's policy; a scope the table does not hold is a broken test, not a policy to carry on with. */
const policyOf = (scope: string) => {
  const policy = DEFAULT_POLICY[scope];
  if (policy === undefined) throw new Error(`there is no rate-limit policy for ${scope}`);
  return policy;
};

let sql: Sql;
const onItsOwnDatabase = async () => {
  ({ sql } = await freshDatabase());
};

const make = (): RateLimiter => new PostgresRateLimiter(sql);

describe('postgres rate limiter', () => {
  beforeEach(onItsOwnDatabase);
  // These test the bucket (what it counts, keeps apart and forgets), on a scope with a caller, with numbers from its policy.
  const SCOPE = 'invite-offer';
  const POLICY = policyOf(SCOPE);

  it('allows attempts up to the limit and refuses the one after', async () => {
    const rl = make();
    for (let i = 1; i <= POLICY.max; i++) {
      const d = await rl.record(SCOPE, 'a@example.com');
      expect(d.allowed, `attempt ${i} of ${POLICY.max} should be allowed`).toBe(true);
      expect(d.attempts).toBe(i);
    }
    const over = await rl.record(SCOPE, 'a@example.com');
    expect(over.allowed).toBe(false);
    expect(over.attempts).toBe(POLICY.max + 1);
    expect(over.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('counts the attempt before deciding, so a correct guess late in a run is still refused', async () => {
    /* A limiter that counted only failures would let a correct 500th guess through: the server cannot know a guess was
     * wrong until it has done the work the limiter exists to prevent. */
    const rl = make();
    for (let i = 0; i < POLICY.max; i++) await rl.record(SCOPE, 'b@example.com');
    expect((await rl.record(SCOPE, 'b@example.com')).allowed).toBe(false);
  });

  it('keeps the two scopes apart', async () => {
    // One door being hammered must not close another: they share no bucket, and each door's ceiling is its own.
    const rl = make();
    for (let i = 0; i < POLICY.max + 1; i++) await rl.record(SCOPE, 'c@example.com');
    expect((await rl.record(SCOPE, 'c@example.com')).allowed).toBe(false);
    expect((await rl.record('ip', '198.51.100.7')).allowed).toBe(true);
  });

  it('AND AN UNKNOWN SCOPE IS METERED RATHER THAN WAVED THROUGH', async () => {
    // A scope with a typo must not become an unlimited door, so it falls back to a named policy.
    const rl = make();
    for (let i = 0; i < FALLBACK_POLICY.max; i++) await rl.record('no-such-door', 'z');
    expect((await rl.record('no-such-door', 'z')).allowed).toBe(false);
  });

  it('keeps different keys in the same scope apart', async () => {
    const rl = make();
    for (let i = 0; i < POLICY.max + 1; i++) await rl.record(SCOPE, 'd@example.com');
    expect((await rl.record(SCOPE, 'd@example.com')).allowed).toBe(false);
    expect((await rl.record(SCOPE, 'e@example.com')).allowed).toBe(true);
  });

  it('forgets once the window has passed', async () => {
    const rl = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    for (let i = 0; i < POLICY.max + 1; i++) await rl.record(SCOPE, 'f@example.com', t0);
    expect((await rl.record(SCOPE, 'f@example.com', t0)).allowed).toBe(false);

    const later = new Date(t0.getTime() + (POLICY.windowSeconds + 1) * 1000);
    const fresh = await rl.record(SCOPE, 'f@example.com', later);
    expect(fresh.allowed).toBe(true);
    expect(fresh.attempts).toBe(1);
  });

  /* Neither door clears on success, and must not start: forgiving a key on success hands the limit back to anyone
   * holding one valid credential of their own (spray to the ceiling, succeed once, repeat). */

  it('says how long to wait, and it is within the window', async () => {
    const rl = make();
    const now = new Date('2026-08-14T10:00:30Z');
    for (let i = 0; i < POLICY.max; i++) await rl.record(SCOPE, 'h@example.com', now);
    const d = await rl.record(SCOPE, 'h@example.com', now);
    expect(d.retryAfterSeconds).toBeGreaterThan(0);
    expect(d.retryAfterSeconds).toBeLessThanOrEqual(POLICY.windowSeconds);
  });
});

describe('THE ONE THAT MATTERS: concurrent attempts each get their own number', () => {
  beforeEach(onItsOwnDatabase);
  /* A limiter that reads, adds one and writes back is beaten by not waiting: a hundred at once all read 4 and write 5. */
  it('a hundred at once are counted as a hundred, not as one', async () => {
    const rl = new PostgresRateLimiter(sql);
    const now = new Date('2026-08-14T11:00:00Z');

    const results = await Promise.all(
      Array.from({ length: 100 }, () => rl.record('invite-offer', 'flood@example.com', now))
    );

    const seen = results.map((r) => r.attempts).sort((a, b) => a - b);
    expect(seen).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));

    const [row] = await sql`
      SELECT attempts FROM login_attempts
      WHERE scope = 'invite-offer' AND key = 'flood@example.com'
        AND window_start = ${windowStart(now, policyOf('invite-offer').windowSeconds)}
    `;
    expect(Number(row!.attempts)).toBe(100);

    // And the ones past the limit were refused, which is the point of counting.
    expect(results.filter((r) => r.allowed)).toHaveLength(policyOf('invite-offer').max);
  });

  it('one bucket per window, not one row per attempt', async () => {
    // A row per attempt would make the table grow with the attack it is meant to make expensive.
    const rl = new PostgresRateLimiter(sql);
    const now = new Date('2026-08-14T12:00:00Z');
    await Promise.all(Array.from({ length: 50 }, () => rl.record('ip', '203.0.113.9', now)));
    const rows = await sql`SELECT count(*)::int AS n FROM login_attempts WHERE scope = 'ip'`;
    expect(rows[0]!.n).toBe(1);
  });

  it('sweeping old windows leaves the current one alone', async () => {
    const rl = new PostgresRateLimiter(sql);
    const old = new Date('2026-08-01T00:00:00Z');
    const now = new Date('2026-08-14T13:00:00Z');
    await rl.record('invite-offer', 'stale@example.com', old);
    await rl.record('invite-offer', 'fresh@example.com', now);

    const removed = await rl.sweep(new Date('2026-08-10T00:00:00Z'));
    expect(removed).toBe(1);
    const rows = await sql<{ key: string }[]>`SELECT key FROM login_attempts`;
    expect(rows.map((r) => r.key)).toEqual(['fresh@example.com']);
  });
});

/** The routes that answer without a sign-in, counted from the route files as text: red when one is added or a meter
 * moves, which is when the sentence about the metered door in `rate-limit.ts` needs reading again. */
describe('the unauthenticated surface, counted rather than described', () => {
  /* The server's own routes, and the payslip routes it mounts on itself with the same `authed`. */
  const server = [
    'src/server/index.ts',
    'src/server/sign-in-routes.ts',
    'src/server/account-routes.ts',
    'src/server/payslip-routes.ts'
  ]
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  /* The invitation routes are their own router, mounted by the server: `deps.signedIn` there is `authed` here. */
  const invitations = readFileSync('src/server/invitations-route.ts', 'utf8');
  /* Each route call read from its method up to its handler as one line, line comments out, so a call spread over lines reads whole. */
  const callsIn = (text: string, owner: 'app' | 'router') => {
    const lines = text.split('\n');
    const opens = new RegExp(`^\\s*${owner}\\.(get|post|put|patch|delete)\\(`, 'u');
    const starts = lines.flatMap((line, i) => (opens.test(line) ? [i] : []));
    return starts.map((start, k) => {
      const call: string[] = [];
      for (let i = start; i < (starts[k + 1] ?? lines.length); i++) {
        const line = (lines[i] ?? '').replace(/\/\/.*$/u, '');
        call.push(line);
        if (/=>|\bwrap\(|\bfunction\b/u.test(line)) break;
      }
      return { line: call.join(' ').replace(/\s+/gu, ' '), at: start + 1 };
    });
  };
  const routes = [...callsIn(server, 'app'), ...callsIn(invitations, 'router')];
  /* Whether a route line hands `authed` to the route, read with its comments taken out, so a
   * commented-out `authed` is not counted as one. */
  const signInRequired = (line: string): boolean =>
    /[(,]\s*(authed|deps\.signedIn)\s*[,)]/u.test(line.replace(/\/\*.*?\*\//gu, '').replace(/\/\/.*$/u, ''));

  it('there are six routes with no `authed`, the two invitation-link doors are among them, and no payslip door is', () => {
    const open = routes.filter((r) => !signInRequired(r.line));
    expect(open.map((r) => `${r.at}: ${r.line.trim().slice(0, 70)}`).join('\n')).toBeTruthy();
    expect(open).toHaveLength(6);
    expect(open.some((r) => r.line.includes("'/api/invites/:id/offer'"))).toBe(true);
    expect(open.some((r) => r.line.includes("'/api/invites/:id/filed-to'"))).toBe(true);
    /* RED WHEN the route that answered for a run and a person with no sign-in comes back. */
    expect(routes.some((r) => r.line.includes("'/api/runs/:runId/employee/:employeeId'"))).toBe(false);
    /* RED WHEN a payslip door answers without a sign-in again. */
    for (const path of ["'/api/payslips'", "'/api/payslips/addresses'"]) {
      expect(
        open.some((r) => r.line.includes(path)),
        path
      ).toBe(false);
      expect(
        routes.some((r) => r.line.includes(path) && signInRequired(r.line)),
        path
      ).toBe(true);
    }
    /* RED WHEN the route that relayed a company's completed payments, or the one that took a payslip key to prove, comes back. */
    expect(routes.some((r) => r.line.includes("'/api/payslips/paid'"))).toBe(false);
    expect(routes.some((r) => r.line.includes("'/api/payslips/proof'"))).toBe(false);
  });

  it('a route whose `authed` is only in a comment is counted as needing no sign-in', () => {
    /* RED WHEN the census is matched against the text 'authed' wherever it appears on the line. */
    expect(signInRequired("app.get('/api/x', authed, wrap(async () => {}));")).toBe(true);
    expect(signInRequired("app.get('/api/x', currentPayslipPage, authed, wrap(async () => {}));")).toBe(true);
    expect(signInRequired("app.get('/api/x', /* authed, */ wrap(async () => {}));")).toBe(false);
    expect(signInRequired("app.get('/api/x', wrap(async () => {})); // authed")).toBe(false);
    expect(signInRequired("app.get('/api/authed-thing', wrap(async () => {}));")).toBe(false);
  });

  it('and exactly TWO meters are read in the route files, which is the word the sentence turns on', () => {
    /* Only `limiter.record` in a route handler counts: the wallet sign-in meters `/auth/wallet/challenge` and
     * `/auth/wallet` by `ip` inside the service, not in a route. */
    const metering = server.split('\n').filter((l) => /limiter\.record\(/.test(l));
    expect(metering).toHaveLength(2);
    expect(metering.some((l) => l.includes("'invite-offer'"))).toBe(true);
    /* The payslip meter is one helper, and each of the two payslip doors calls it. */
    expect(metering.some((l) => l.includes("'payslips'"))).toBe(true);
    expect(server.split('\n').filter((l) => /await payslipsMetered\(req, res\)/.test(l))).toHaveLength(2);
  });

  it('and the sentence in `rate-limit.ts` says METERED, not merely unauthenticated', () => {
    // The half a census cannot check: whether the prose still matches it.
    const doc = readFileSync('src/core/rate-limit.ts', 'utf8');
    expect(doc).toContain('a METERED door that answers');
    expect(doc).not.toMatch(/is the one door in this product that\n \* answers a stranger, and/);
  });
});
