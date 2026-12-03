/** Sessions kept on the server: ended on demand, refused once expired or revoked, and alive across a restart. */
import { createHash } from 'node:crypto';

import postgres from 'postgres';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { freshDatabase } from '../testing/fresh-store.js';
import { newToken, PostgresSessionStore, type SessionStore, tokenHash } from './sessions.js';

describe('postgres sessions', () => {
  let make: () => SessionStore;
  beforeEach(async () => {
    const { sql } = await freshDatabase();
    make = () => new PostgresSessionStore(sql);
  });

  it('issues a token that resolves to the user', async () => {
    const s = make();
    const { token } = await s.issue('usr_1');
    expect(await s.resolve(token)).toBe('usr_1');
  });

  it('signing out actually ends the sign-in', async () => {
    // A stolen token, or one on a lost laptop, has to stop working the moment its session is ended.
    const s = make();
    const { token } = await s.issue('usr_1');
    expect(await s.resolve(token)).toBe('usr_1');

    await s.revoke(token);
    expect(await s.resolve(token)).toBeNull();
  });

  it('revoking twice is not an error', async () => {
    // Sign-out is a button a person can press twice, and a network can retry.
    const s = make();
    const { token } = await s.issue('usr_1');
    await s.revoke(token);
    await expect(s.revoke(token)).resolves.not.toThrow();
    expect(await s.resolve(token)).toBeNull();
  });

  it('signs out everywhere, and can keep the sign-in doing the asking', async () => {
    const s = make();
    const a = await s.issue('usr_1');
    const b = await s.issue('usr_1');
    const c = await s.issue('usr_1');

    const ended = await s.revokeAll('usr_1', { except: b.token });
    expect(ended).toBe(2);
    expect(await s.resolve(a.token)).toBeNull();
    expect(await s.resolve(c.token)).toBeNull();
    expect(await s.resolve(b.token)).toBe('usr_1');
  });

  it("does not touch another user's sessions", async () => {
    const s = make();
    const mine = await s.issue('usr_1');
    const theirs = await s.issue('usr_2');
    await s.revokeAll('usr_1');
    expect(await s.resolve(mine.token)).toBeNull();
    expect(await s.resolve(theirs.token)).toBe('usr_2');
  });

  it('refuses an expired session', async () => {
    const s = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    const { token } = await s.issue('usr_1', { ttlHours: 1, now: t0 });
    expect(await s.resolve(token, new Date('2026-08-14T10:30:00Z'))).toBe('usr_1');
    expect(await s.resolve(token, new Date('2026-08-14T11:00:01Z'))).toBeNull();
  });

  it('refuses a token that was never issued, and one that is nonsense', async () => {
    const s = make();
    expect(await s.resolve(newToken())).toBeNull();
    expect(await s.resolve('')).toBeNull();
    expect(await s.resolve('not-a-token')).toBeNull();
  });

  it('gives the same answer — null — for unknown, expired and revoked', async () => {
    // Why a token is not live is asked of `whyNot` only once `resolve` has said no, so a live session is looked up once.
    const s = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    const expired = await s.issue('usr_1', { ttlHours: 1, now: t0 });
    const revoked = await s.issue('usr_1');
    await s.revoke(revoked.token);
    const later = new Date('2026-08-14T12:00:00Z');

    expect(await s.resolve(newToken(), later)).toBeNull();
    expect(await s.resolve(expired.token, later)).toBeNull();
    expect(await s.resolve(revoked.token, later)).toBeNull();
  });

  /* RED WHEN: a revoked session is named unknown-or-expired, an unknown or expired one is named revoked, or a revoked sign-in past its time is not named revoked. */
  it('says why a token is not live: revoked, or unknown-or-expired', async () => {
    const s = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    const expired = await s.issue('usr_1', { ttlHours: 1, now: t0 });
    const revoked = await s.issue('usr_1');
    await s.revoke(revoked.token);
    const both = await s.issue('usr_1', { ttlHours: 1, now: t0 });
    await s.revoke(both.token, t0);
    expect(await s.whyNot(revoked.token)).toBe('revoked');
    expect(await s.whyNot(both.token)).toBe('revoked');
    expect(await s.whyNot(expired.token)).toBe('unknown-or-expired');
    expect(await s.whyNot(newToken())).toBe('unknown-or-expired');
    expect(await s.whyNot('')).toBe('unknown-or-expired');
  });

  it('lists live sessions, marks the current one, and never returns a token', async () => {
    const s = make();
    const a = await s.issue('usr_1', { userAgent: 'Firefox on a Mac' });
    const b = await s.issue('usr_1', { userAgent: 'a phone' });
    await s.revoke(a.token);

    const live = await s.list('usr_1', { current: b.token });
    expect(live).toHaveLength(1);
    expect(live[0]!.current).toBe(true);
    expect(live[0]!.userAgent).toBe('a phone');
    expect(JSON.stringify(live)).not.toContain(b.token);
  });

  it('a sign-in in the list can actually be signed out, by its id', async () => {
    // The browser reading the list does not hold the phone's token, so a listed session is ended by its id.
    const s = make();
    const here = await s.issue('usr_1', { userAgent: 'this browser' });
    await s.issue('usr_1', { userAgent: 'a phone' });

    const phone = (await s.list('usr_1')).find((x) => x.userAgent === 'a phone')!;
    expect(await s.revokeSession('usr_1', phone.id)).toBe(true);

    const after = await s.list('usr_1');
    expect(after.map((x) => x.userAgent)).toEqual(['this browser']);
    expect(await s.resolve(here.token)).toBe('usr_1');
  });

  it("a sign-in's id is not a licence to end a stranger's sign-in", async () => {
    // An id is shown on a screen and copied into a URL: the `user_id` clause alone stops it ending a stranger's session.
    const s = make();
    const victim = await s.issue('usr_victim', { userAgent: 'the target' });
    const theirs = (await s.list('usr_victim'))[0]!;

    expect(await s.revokeSession('usr_attacker', theirs.id)).toBe(false);
    expect(await s.resolve(victim.token)).toBe('usr_victim');
  });

  it('revoking an unknown id, or the same one twice, is a false rather than a throw', async () => {
    const s = make();
    const { token } = await s.issue('usr_1');
    const only = (await s.list('usr_1'))[0]!;
    expect(await s.revokeSession('usr_1', 'ffffffffffff')).toBe(false);
    expect(await s.revokeSession('usr_1', only.id)).toBe(true);
    expect(await s.revokeSession('usr_1', only.id)).toBe(false);
    expect(await s.resolve(token)).toBeNull();
  });

  it('a sign-in used while it runs low is renewed, and one with plenty left or already over is not', async () => {
    const s = make();
    const t0 = new Date('2026-10-20T05:47:00Z');
    const at = (h: number) => new Date(t0.getTime() + h * 3600_000);
    const { token } = await s.issue('usr_1', { now: t0 });
    expect(await s.renew(token, at(2))).toBeNull();
    expect(await s.renew(token, at(7))).toBe(at(19).toISOString());
    expect(await s.resolve(token, at(13))).toBe('usr_1');
    expect(await s.renew('never-issued', at(7))).toBeNull();
    const gone = await s.issue('usr_2', { now: t0 });
    expect(await s.renew(gone.token, at(13))).toBeNull();
  });

  it('sweeping removes expired rows and leaves live ones', async () => {
    const s = make();
    const t0 = new Date('2026-08-14T10:00:00Z');
    await s.issue('usr_1', { ttlHours: 1, now: t0 });
    const live = await s.issue('usr_1', { ttlHours: 48, now: t0 });
    expect(await s.sweep(new Date('2026-08-14T12:00:00Z'))).toBe(1);
    expect(await s.resolve(live.token, new Date('2026-08-14T12:00:00Z'))).toBe('usr_1');
  });
});

/* RED WHEN: the Postgres store names a sign-in revoked without reading revoked_at, or reads any other row than the token's own hash. */
describe("postgres sessions say why a token is not live, from the row's own revoked_at", () => {
  /** A store on a database of its own, with every query it sends written down by the driver's own debug hook. */
  const asking = async () => {
    const { url } = await freshDatabase();
    const seen: { text: string; values: unknown[] }[] = [];
    const sql = postgres(url, {
      fetch_types: false,
      onnotice: () => undefined,
      debug: (_connection: number, text: string, values: unknown[]) => {
        seen.push({ text, values });
      }
    });
    onTestFinished(() => sql.end({ timeout: 5 }));
    return { store: new PostgresSessionStore(sql), seen };
  };

  it('a row with a revoked_at is revoked; a row without one, and no row, are unknown-or-expired', async () => {
    const { store } = await asking();
    const revoked = await store.issue('usr_1');
    await store.revoke(revoked.token);
    const live = await store.issue('usr_1');
    expect(await store.whyNot(revoked.token)).toBe('revoked');
    expect(await store.whyNot(live.token)).toBe('unknown-or-expired');
    expect(await store.whyNot('t')).toBe('unknown-or-expired');
  });

  it("asks for the one row of the token's hash, and writes nothing", async () => {
    const { store, seen } = await asking();
    await store.whyNot('t');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.text).toMatch(/^\s*SELECT revoked_at FROM sessions\s+WHERE token_hash = \$1\s*$/);
    /* The hash as the driver writes a bytea parameter. */
    expect(seen[0]!.values).toEqual([`\\x${Buffer.from(tokenHash('t')).toString('hex')}`]);
  });
});

describe('what is stored is not what is handed out', () => {
  it('the token never appears in the store; only its sha256 does', async () => {
    /* A copy of the database must not be a stack of working sign-ins. The hash expected is Node's own sha256, never
       the module's `tokenHash`, so a store that kept the token itself goes red. */
    const { sql } = await freshDatabase();
    const { token } = await new PostgresSessionStore(sql).issue('usr_1');
    const rows = await sql`SELECT * FROM sessions`;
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
      expect(t).toMatch(/^[0-9a-f]{64}$/);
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
      const { token } = await issuing.issue('usr_restart');

      const other = new PostgresSessionStore(secondProcess);
      expect(await other.resolve(token)).toBe('usr_restart');

      await other.revoke(token);
      expect(await issuing.resolve(token)).toBeNull();
    } finally {
      await secondProcess.end();
    }
  });
});
