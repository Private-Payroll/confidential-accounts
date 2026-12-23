/** Sessions kept on the server: ended on demand, refused once expired or revoked, and alive across a restart. */
import { createHash } from 'node:crypto';

import postgres from 'postgres';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { PostgresStore } from '../db/postgres-store.js';
import type { PersonScopeOf } from '../db/scopes.js';
import { freshDatabase } from '../testing/fresh-store.js';
import {
  thePersonOf,
  thePersonSignedInBy,
  whoATokenNames,
  whyATokenIsRefused
} from '../testing/scopes-through-their-checks.js';
import { newToken, type SessionStore, tokenHash } from './sessions.js';

describe('postgres sessions', () => {
  let make: () => SessionStore;
  let as: (token: string) => Promise<PersonScopeOf>;
  let named: (token: string, now?: Date) => Promise<string | null>;
  let refusalOf: (token: string) => ReturnType<typeof whyATokenIsRefused>;
  let person: (id: string) => Promise<PersonScopeOf>;
  beforeEach(async () => {
    const { sql } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    make = () => new PostgresSessionStore(sql);
    person = (id) => thePersonOf(sql, store, id);
    named = (token, now) => whoATokenNames(store, token, now);
    refusalOf = (token) => whyATokenIsRefused(store, token);
    as = async (token) => (await thePersonSignedInBy(store, token)).person;
  });

  it('issues a token that resolves to the user', async () => {
    const s = make();
    const { token } = await s.issue(await person('usr_1'));
    expect(await named(token)).toBe('usr_1');
  });

  it('signing out actually ends the sign-in', async () => {
    // A stolen token, or one on a lost laptop, has to stop working the moment its session is ended.
    const s = make();
    const { token } = await s.issue(await person('usr_1'));
    expect(await named(token)).toBe('usr_1');

    await s.revoke(token);
    expect(await named(token)).toBeNull();
  });

  it('revoking twice is not an error', async () => {
    // Sign-out is a button a person can press twice, and a network can retry.
    const s = make();
    const { token } = await s.issue(await person('usr_1'));
    await s.revoke(token);
    await expect(s.revoke(token)).resolves.not.toThrow();
    expect(await named(token)).toBeNull();
  });

  it('signs out everywhere, and can keep the sign-in doing the asking', async () => {
    const s = make();
    const a = await s.issue(await person('usr_1'));
    const b = await s.issue(await person('usr_1'));
    const c = await s.issue(await person('usr_1'));

    const ended = await s.revokeAll(await as(b.token), { except: b.token });
    expect(ended).toBe(2);
    expect(await named(a.token)).toBeNull();
    expect(await named(c.token)).toBeNull();
    expect(await named(b.token)).toBe('usr_1');
  });

  it("does not touch another user's sessions", async () => {
    const s = make();
    const mine = await s.issue(await person('usr_1'));
    const theirs = await s.issue(await person('usr_2'));
    await s.revokeAll(await as(mine.token));
    expect(await named(mine.token)).toBeNull();
    expect(await named(theirs.token)).toBe('usr_2');
  });

  it('refuses an expired session', async () => {
    const s = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    const { token } = await s.issue(await person('usr_1'), { ttlHours: 1, now: t0 });
    expect(await named(token, new Date('2026-08-14T10:30:00Z'))).toBe('usr_1');
    expect(await named(token, new Date('2026-08-14T11:00:01Z'))).toBeNull();
  });

  it('refuses a token that was never issued, and one that is nonsense', async () => {
    expect(await named(newToken())).toBeNull();
    expect(await named('')).toBeNull();
    expect(await named('not-a-token')).toBeNull();
  });

  it('gives the same answer — null — for unknown, expired and revoked', async () => {
    const s = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    const expired = await s.issue(await person('usr_1'), { ttlHours: 1, now: t0 });
    const revoked = await s.issue(await person('usr_1'));
    await s.revoke(revoked.token);
    const later = new Date('2026-08-14T12:00:00Z');

    expect(await named(newToken(), later)).toBeNull();
    expect(await named(expired.token, later)).toBeNull();
    expect(await named(revoked.token, later)).toBeNull();
  });

  /* RED WHEN: a revoked session is named unknown-or-expired, an unknown or expired one is named revoked, or a revoked sign-in past its time is not named revoked. */
  it('says why a token is not live: revoked, or unknown-or-expired', async () => {
    const s = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    const expired = await s.issue(await person('usr_1'), { ttlHours: 1, now: t0 });
    const revoked = await s.issue(await person('usr_1'));
    await s.revoke(revoked.token);
    const both = await s.issue(await person('usr_1'), { ttlHours: 1, now: t0 });
    await s.revoke(both.token, t0);
    expect(await refusalOf(revoked.token)).toBe('revoked');
    expect(await refusalOf(both.token)).toBe('revoked');
    expect(await refusalOf(expired.token)).toBe('unknown-or-expired');
    expect(await refusalOf(newToken())).toBe('unknown-or-expired');
    expect(await refusalOf('')).toBe('unknown-or-expired');
  });

  it('lists live sessions, marks the current one, and never returns a token', async () => {
    const s = make();
    const a = await s.issue(await person('usr_1'), { userAgent: 'Firefox on a Mac' });
    const b = await s.issue(await person('usr_1'), { userAgent: 'a phone' });
    const me = await as(b.token);
    await s.revoke(a.token);

    const live = await s.list(me, { current: b.token });
    expect(live).toHaveLength(1);
    expect(live[0]!.current).toBe(true);
    expect(live[0]!.userAgent).toBe('a phone');
    expect(JSON.stringify(live)).not.toContain(b.token);
  });

  it('a sign-in in the list can actually be signed out, by its id', async () => {
    // The browser reading the list does not hold the phone's token, so a listed session is ended by its id.
    const s = make();
    const here = await s.issue(await person('usr_1'), { userAgent: 'this browser' });
    await s.issue(await person('usr_1'), { userAgent: 'a phone' });
    const me = await as(here.token);

    const phone = (await s.list(me)).find((x) => x.userAgent === 'a phone')!;
    expect(await s.revokeSession(me, phone.id)).toBe(true);

    const after = await s.list(me);
    expect(after.map((x) => x.userAgent)).toEqual(['this browser']);
    expect(await named(here.token)).toBe('usr_1');
  });

  it("a sign-in's id is not a licence to end a stranger's sign-in", async () => {
    // An id is shown on a screen and copied into a URL: the `user_id` clause alone stops it ending a stranger's session.
    const s = make();
    const victim = await s.issue(await person('usr_victim'), { userAgent: 'the target' });
    const theirs = (await s.list(await as(victim.token)))[0]!;
    const attacker = await as((await s.issue(await person('usr_attacker'))).token);

    expect(await s.revokeSession(attacker, theirs.id)).toBe(false);
    expect(await named(victim.token)).toBe('usr_victim');
  });

  it('revoking an unknown id, or the same one twice, is a false rather than a throw', async () => {
    const s = make();
    const { token } = await s.issue(await person('usr_1'));
    const me = await as(token);
    const only = (await s.list(me))[0]!;
    expect(await s.revokeSession(me, 'ffffffffffff')).toBe(false);
    expect(await s.revokeSession(me, only.id)).toBe(true);
    expect(await s.revokeSession(me, only.id)).toBe(false);
    expect(await named(token)).toBeNull();
  });

  it('a sign-in used while it runs low is renewed, and one with plenty left or already over is not', async () => {
    const s = make();
    const t0 = new Date('2026-10-20T05:47:00Z');
    const at = (h: number) => new Date(t0.getTime() + h * 3600_000);
    const { token } = await s.issue(await person('usr_1'), { now: t0 });
    expect(await s.renew(token, at(2))).toBeNull();
    expect(await s.renew(token, at(7))).toBe(at(19).toISOString());
    expect(await named(token, at(13))).toBe('usr_1');
    expect(await s.renew('never-issued', at(7))).toBeNull();
    const gone = await s.issue(await person('usr_2'), { now: t0 });
    expect(await s.renew(gone.token, at(13))).toBeNull();
  });
});

/* RED WHEN: the Postgres store names a sign-in revoked without reading revoked_at, or reads any other row than the token's own hash. */
describe("postgres sessions say why a token is not live, from the row's own revoked_at", () => {
  /** A store on a database of its own, with every query it sends written down by the driver's own debug hook. */
  const asking = async () => {
    const { url, sql: served, owner } = await freshDatabase();
    const seen: { text: string; values: unknown[] }[] = [];
    const sql = postgres(url, {
      fetch_types: false,
      onnotice: () => undefined,
      debug: (_connection: number, text: string, values: unknown[]) => {
        seen.push({ text, values });
      }
    });
    onTestFinished(() => sql.end({ timeout: 5 }));
    return { sql, served, owner, store: new PostgresSessionStore(sql), checked: await PostgresStore.open(sql), seen };
  };

  it('a row with a revoked_at is revoked; a row without one, and no row, are unknown-or-expired', async () => {
    const { served, owner, store, checked } = await asking();
    const usr1 = await thePersonOf(served, checked, 'usr_1');
    const revoked = await store.issue(usr1);
    await store.revoke(revoked.token);
    const live = await store.issue(usr1);
    await owner`DELETE FROM users WHERE id = 'usr_1'`;
    expect(await whyATokenIsRefused(checked, revoked.token)).toBe('revoked');
    expect(await whyATokenIsRefused(checked, live.token)).toBe('no-such-user');
    expect(await whyATokenIsRefused(checked, 't')).toBe('unknown-or-expired');
  });

  it("asks only for the rows of the token's hash, in a transaction keyed on that hash alone, and writes nothing", async () => {
    // RED WHEN: the sign-in check reads sessions by anything but the token's hash, writes a row, or runs outside a lookup on it.
    const { checked, seen } = await asking();
    const before = seen.length;
    await checked.signedIn('t');
    const asked = seen.slice(before);
    const hash = Buffer.from(tokenHash('t')).toString('hex');
    const statements = asked.map((q) => /^\s*(\w+)/u.exec(q.text)?.[1]?.toLowerCase());
    expect(statements).toEqual(['begin', 'select', 'select', 'select', 'commit']);
    const ofSessions = asked.filter((q) => /\bsessions\b/u.test(q.text));
    expect(ofSessions).toHaveLength(2);
    for (const q of ofSessions) {
      expect(q.text).toMatch(/^\s*SELECT [a-z_, ]+ FROM sessions\s+WHERE token_hash = \$1\b/u);
      /* The hash as the driver writes a bytea parameter. */
      expect(q.values[0]).toBe(`\\x${hash}`);
    }
    const keyed = asked.find((q) => q.text.includes('set_config'));
    expect(keyed?.values.slice(0, 2)).toEqual(['app.session', hash]);
  });
});

describe('what is stored is not what is handed out', () => {
  it('the token never appears in the store; only its sha256 does', async () => {
    /* A copy of the database must not be a stack of working sign-ins. The hash expected is Node's own sha256, never
       the module's `tokenHash`, so a store that kept the token itself goes red. */
    const { sql, owner } = await freshDatabase();
    const { token } = await new PostgresSessionStore(sql).issue(
      await thePersonOf(sql, await PostgresStore.open(sql), 'usr_1')
    );
    const rows = await owner`SELECT * FROM sessions`;
    const dump = JSON.stringify(
      rows.map((r) =>
        Object.fromEntries(
          Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v])
        )
      )
    );

    const independent = createHash('sha256').update(Buffer.from(token, 'utf8')).digest('hex');
    expect(dump).toContain(independent);
    expect(rows).toHaveLength(1);
    expect(dump).not.toContain(token);
    /* Nor the token in some other dress: its bytes kept in a column, or its text inside a value. */
    expect(dump).not.toContain(Buffer.from(token, 'utf8').toString('hex'));
    expect(Buffer.from(dump).toString('hex')).not.toContain(Buffer.from(token, 'utf8').toString('hex'));
  });

  it('tokenHash agrees with a sha256 written somewhere else', () => {
    const t = 'a-fixed-token-so-this-does-not-depend-on-randomness';
    expect(Buffer.from(tokenHash(t)).toString('hex')).toBe(
      createHash('sha256').update(Buffer.from(t, 'utf8')).digest('hex')
    );
  });
});

describe('a sign-in token has to be unguessable', () => {
  /* The limiter meters sign-in, not presenting a token (one indexed lookup on every request), so a predictable token
   * is an unthrottled way past sign-in. */
  it('a thousand tokens are a thousand different tokens', () => {
    const tokens = Array.from({ length: 1000 }, () => newToken());
    expect(new Set(tokens).size).toBe(1000);
  });

  it('THE ONE THAT CATCHES A COUNTER: every byte of the token is random, not just some', () => {
    /* A counter or a mostly-padded source gives distinct but predictable tokens, so every byte position must vary: a
     * random byte takes about 162 values in 256 draws (sd about 6), so a floor of 80 does not flake. */
    const SAMPLES = 256,
      BYTES = 32,
      FLOOR = 80;
    const samples = Array.from({ length: SAMPLES }, () => Buffer.from(newToken(), 'hex'));
    for (const s of samples) expect(s.length).toBe(BYTES);

    const distinctPerPosition = Array.from({ length: BYTES }, (_, i) => new Set(samples.map((s) => s[i])).size);

    const weakest = Math.min(...distinctPerPosition);
    expect(
      weakest,
      `byte position ${distinctPerPosition.indexOf(weakest)} took only ${weakest} ` +
        `distinct values across ${SAMPLES} tokens — that byte is not random`
    ).toBeGreaterThan(FLOOR);
  });

  it('each one is a full-length hex token', () => {
    for (const t of Array.from({ length: 32 }, () => newToken())) {
      expect(t).toMatch(HEX64);
    }
  });
});

describe('sessions outlive a restart', () => {
  it('a sign-in issued by one instance resolves on another', async () => {
    /* The second store gets its own pool, so no connection-local state (a temp table, an open transaction, a setting)
     * can carry the answer between the two halves. */
    const { sql, url } = await freshDatabase();
    const secondProcess = postgres(url, { onnotice: () => undefined });
    try {
      const issuing = new PostgresSessionStore(sql);
      const { token } = await issuing.issue(await thePersonOf(sql, await PostgresStore.open(sql), 'usr_restart'));

      const other = new PostgresSessionStore(secondProcess);
      expect(await whoATokenNames(await PostgresStore.open(secondProcess), token)).toBe('usr_restart');

      await other.revoke(token);
      expect(await whoATokenNames(await PostgresStore.open(sql), token)).toBeNull();
    } finally {
      await secondProcess.end();
    }
  });
});
