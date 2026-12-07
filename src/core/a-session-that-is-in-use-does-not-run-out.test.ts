/** A sign-in used while it runs low is given a fresh lifetime, up to a maximum counted from the sign-in. */
import { describe, expect, it } from 'vitest';

import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { PostgresStore } from '../db/postgres-store.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { thePersonOf, whoATokenNames } from '../testing/scopes-through-their-checks.js';
import { DEFAULT_TTL_HOURS, MAX_LIFETIME_HOURS } from './sessions.js';

/* RED WHEN: a sign-in used at hour 7 is not live at hour 13, one with plenty left is extended, a revoked or expired one
   comes back, or one lives past the maximum. */
const sessionsHere = async () => {
  const { sql } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  return {
    s: new PostgresSessionStore(sql),
    usr1: await thePersonOf(sql, store, 'usr_1'),
    named: (token: string, now?: Date) => whoATokenNames(store, token, now)
  };
};
const SIGNED_IN_AT = new Date('2026-10-20T05:47:00Z');
const hours = (n: number) => new Date(SIGNED_IN_AT.getTime() + n * 3600_000);

describe('renewing a sign-in', () => {
  it('a sign-in used at hour 7 of 12 is still live at hour 13', async () => {
    const { s, usr1, named } = await sessionsHere();
    const { token } = await s.issue(usr1, { now: SIGNED_IN_AT });
    expect(await named(token, hours(13))).toBeNull();
    expect(await s.renew(token, hours(7))).toBe(hours(7 + DEFAULT_TTL_HOURS).toISOString());
    expect(await named(token, hours(13))).toBe('usr_1');
  });

  it('a sign-in with more than half its lifetime left is not touched', async () => {
    const { s, usr1, named } = await sessionsHere();
    const { token, expiresAt } = await s.issue(usr1, { now: SIGNED_IN_AT });
    expect(await s.renew(token, hours(2))).toBeNull();
    expect(await named(token, hours(DEFAULT_TTL_HOURS - 0.5))).toBe('usr_1');
    expect(await named(token, new Date(expiresAt))).toBeNull();
  });

  it('an expired or revoked sign-in is not brought back', async () => {
    const { s, usr1, named } = await sessionsHere();
    const a = await s.issue(usr1, { now: SIGNED_IN_AT });
    expect(await s.renew(a.token, hours(13))).toBeNull();
    expect(await named(a.token, hours(13))).toBeNull();
    const b = await s.issue(usr1, { now: SIGNED_IN_AT });
    await s.revoke(b.token, hours(1));
    expect(await s.renew(b.token, hours(8))).toBeNull();
    expect(await named(b.token, hours(9))).toBeNull();
  });

  it('a sign-in never lives past the maximum from its sign-in', async () => {
    const { s, usr1, named } = await sessionsHere();
    const { token } = await s.issue(usr1, { now: SIGNED_IN_AT });
    let at = 7;
    while ((await s.renew(token, hours(at))) !== null) at += 11;
    expect(await named(token, hours(MAX_LIFETIME_HOURS - 0.01))).toBe('usr_1');
    expect(await named(token, hours(MAX_LIFETIME_HOURS))).toBeNull();
  });
});
