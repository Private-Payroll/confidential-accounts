/** The migration runner against a real Postgres: once only, edits refused, one transaction each, one lock on one connection. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { emptyDatabase } from '../testing/fresh-store.js';
import { migrate, MIGRATION_LOCK, MIGRATIONS_DIR, readMigrations, type SqlPool, type SqlRunner } from './migrate.js';

describe('reading the directory', () => {
  it('sorts by the numeric prefix, so 0002 never runs before 0010 by accident', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    for (const f of ['0010_ten.sql', '0002_two.sql', '0001_one.sql']) {
      writeFileSync(join(dir, f), `-- ${f}`);
    }
    expect(readMigrations(dir).map((m) => m.name)).toEqual(['0001_one.sql', '0002_two.sql', '0010_ten.sql']);
    rmSync(dir, { recursive: true });
  });

  it('refuses a file whose order is undefined rather than guessing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    writeFileSync(join(dir, 'add_sessions.sql'), 'select 1');
    expect(() => readMigrations(dir)).toThrow(/does not start with a number/);
    rmSync(dir, { recursive: true });
  });

  it('the real migrations directory is well formed', () => {
    const all = readMigrations(MIGRATIONS_DIR);
    expect(all.length).toBeGreaterThan(0);
    // Duplicate versions would mean one silently never runs.
    expect(new Set(all.map((m) => m.version)).size).toBe(all.length);
  });
});

// A runner left waiting on a lock nobody releases fails in seconds, not at the suite's two minutes.
describe('against a real database', { timeout: 20_000 }, () => {
  let dir: string;
  let sql: postgres.Sql;
  let url: string;

  beforeEach(async () => {
    ({ owner: sql, ownerUrl: url } = await emptyDatabase());
    dir = mkdtempSync(join(tmpdir(), 'mig-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (name: string, body: string) => writeFileSync(join(dir, name), body);
  const tableOf = async (name: string) => (await sql`SELECT to_regclass(${name}) AS t`)[0]?.t ?? null;
  // A lock on a single bigint key shows in pg_locks with its low 32 bits as objid and objsubid 1.
  const runnersHolding = async () =>
    (
      await sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = ${MIGRATION_LOCK} AND objsubid = 1`
    )[0]!.n;

  it('applies migrations in order and records them', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    write('0002_gadgets.sql', 'CREATE TABLE gadgets (id text PRIMARY KEY);');

    const r = await migrate(sql, { dir });
    expect(r.applied).toEqual(['0001_widgets.sql', '0002_gadgets.sql']);

    const rows = await sql`SELECT version FROM schema_migrations ORDER BY version`;
    expect(rows.map((x) => x.version)).toEqual(['0001', '0002']);
  });

  it('THE ONE THAT MAKES IT SAFE TO RUN ON EVERY DEPLOY: twice is the same as once', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    await migrate(sql, { dir });

    const second = await migrate(sql, { dir });
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toEqual(['0001_widgets.sql']);
  });

  it('THE ONE THAT CATCHES A SILENT SCHEMA DRIFT: an applied migration cannot be edited', async () => {
    // A deployment that applied the old file would never get the new index, and nothing would say so.
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    await migrate(sql, { dir });

    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);\nCREATE INDEX ON widgets (id);');
    await expect(migrate(sql, { dir })).rejects.toThrow(/has changed since it was applied/);
  });

  it('even a whitespace change counts, because a reformat is still an edit', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    await migrate(sql, { dir });
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);\n');
    await expect(migrate(sql, { dir })).rejects.toThrow(/has changed/);
  });

  it('a migration that fails leaves nothing behind, not half a schema', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);\nTHIS IS NOT SQL;');
    await expect(migrate(sql, { dir })).rejects.toThrow();

    expect(await tableOf('widgets')).toBeNull();
    expect(await sql`SELECT * FROM schema_migrations`).toHaveLength(0);
  });

  it('THE ONE THE TRANSACTION IS FOR: the schema change and the record of it land together', async () => {
    // RED WHEN: the BEGIN around a migration and its record goes (Postgres alone would commit the table).
    const failing = (target: SqlRunner): SqlRunner =>
      Object.assign(
        (strings: TemplateStringsArray, ...vals: (string | number)[]) =>
          strings.join('?').includes('INSERT INTO schema_migrations')
            ? Promise.reject(new Error('bookkeeping write failed'))
            : target(strings, ...vals),
        { unsafe: async (q: string) => await target.unsafe(q) }
      );
    const failBookkeeping = (real: SqlPool): SqlPool =>
      Object.assign(failing(real), {
        reserve: async () => {
          const one = await real.reserve();
          return Object.assign(failing(one), {
            release: () => {
              one.release();
            }
          });
        }
      });

    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    await expect(migrate(failBookkeeping(sql), { dir })).rejects.toThrow(/bookkeeping/);

    expect(await tableOf('widgets'), 'the table committed while its record did not').toBeNull();
  });

  it('a later migration failing does not undo the earlier one that worked', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    write('0002_bad.sql', 'NOT SQL AT ALL;');
    await expect(migrate(sql, { dir })).rejects.toThrow();

    const rows = await sql`SELECT version FROM schema_migrations`;
    expect(rows.map((x) => x.version)).toEqual(['0001']);

    // And fixing 0002 carries on from there rather than starting over.
    write('0002_bad.sql', 'CREATE TABLE gadgets (id text PRIMARY KEY);');
    const r = await migrate(sql, { dir });
    expect(r.applied).toEqual(['0002_bad.sql']);
  });

  it('two runners starting at once apply each migration exactly once', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    const b = postgres(url, { onnotice: () => undefined });
    try {
      const [r1, r2] = await Promise.all([migrate(sql, { dir }), migrate(b, { dir })]);
      expect([...r1.applied, ...r2.applied]).toEqual(['0001_widgets.sql']);
    } finally {
      await b.end();
    }
  });

  it('a second runner waits while another holds the lock, then applies what is left', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    const holder = await sql.reserve();
    await holder`SELECT pg_advisory_lock(${MIGRATION_LOCK})`;
    let done = false;
    const waiting = migrate(sql, { dir }).then((r) => {
      done = true;
      return r;
    });
    try {
      await new Promise((r) => setTimeout(r, 500));
      expect(done, 'RED WHEN: a runner applies while another runner holds the lock').toBe(false);
      expect(await tableOf('widgets')).toBeNull();
    } finally {
      await holder`SELECT pg_advisory_unlock(${MIGRATION_LOCK})`;
      holder.release();
    }
    expect((await waiting).applied).toEqual(['0001_widgets.sql']);
  });

  it('takes and releases its lock on one connection, so nothing is left holding it', async () => {
    write('0001_widgets.sql', 'CREATE TABLE widgets (id text PRIMARY KEY);');
    write('0002_bad.sql', 'NOT SQL AT ALL;');
    await expect(migrate(sql, { dir })).rejects.toThrow();
    expect(await runnersHolding(), 'RED WHEN: the lock outlives the run on a connection handed back to the pool').toBe(
      0
    );
    rmSync(join(dir, '0002_bad.sql'));
    await migrate(sql, { dir });
    expect(await runnersHolding()).toBe(0);
  });

  it('each test starts from an empty database of its own', async () => {
    const [row] = await sql`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`;
    expect(row!.n).toBe(0);
  });

  it('applies the real migrations to an empty database', async () => {
    const r = await migrate(sql, {});
    expect(r.applied).toContain('0001_sessions_and_rate_limits.sql');
    expect(await tableOf('sessions')).not.toBeNull();
    expect(await tableOf('login_attempts')).not.toBeNull();
    expect(r.applied).toContain('0002_vault_sealed_records.sql');
    expect(
      await tableOf('vault_sealed_records'),
      "RED WHEN: a deployment's migration does not create the table a vault's note pool is kept in"
    ).not.toBeNull();
  });
});
