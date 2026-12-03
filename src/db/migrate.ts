/** Applies the migration files a database has not recorded, once each, under one lock, refusing an applied one edited. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { messageOf } from '../core/what-was-thrown.js';

export interface Migration {
  version: string;
  name: string;
  sql: string;
  checksum: string;
}

/** The advisory lock every runner takes, so two runners started together queue behind each other. */
export const MIGRATION_LOCK = 83_141_001;

export const MIGRATIONS_DIR = join(process.cwd(), 'db', 'migrations');

/** The migration files in filename order; their zero-padded numbers sort. */
export function readMigrations(dir = MIGRATIONS_DIR): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => {
      const sql = readFileSync(join(dir, f), 'utf8');
      const version = f.split('_')[0] ?? '';
      if (!/^\d+$/.test(version)) {
        throw new Error(`migration "${f}" does not start with a number, so its order is undefined`);
      }
      return {
        version,
        name: f,
        sql,
        // Not normalised: a reformat of a migration that already ran somewhere is still an edit.
        checksum: createHash('sha256').update(sql).digest('hex')
      };
    });
}

/** The driver's tagged query as the readers below use it (postgres.js's handle is one), so this file depends on no driver. */
export type SqlQuery = (
  strings: TemplateStringsArray,
  ...values: (string | number)[]
) => PromiseLike<readonly Record<string, unknown>[]>;

/** The driver as the runner uses it: its tagged query, and a migration's own text run as it is. */
export interface SqlRunner extends SqlQuery {
  unsafe(query: string): PromiseLike<unknown>;
}

/** A pool the runner can take one connection from and hand back. */
export interface SqlPool extends SqlRunner {
  reserve(): Promise<SqlRunner & { release(): void }>;
}

const appliedRows = z.array(z.object({ version: z.string(), name: z.string(), checksum: z.string() }));

/** The SQLSTATE code a database error carries, or null. */
const codeOf = (e: unknown): string | null =>
  e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : null;

/**
 * The migrations this database has recorded as applied; the runner and the start-up check both read them here.
 * A database never migrated answers an empty list, and asking never creates the record table.
 */
export async function appliedMigrations(sql: SqlQuery): Promise<{ version: string; name: string; checksum: string }[]> {
  try {
    return appliedRows.parse(
      await sql`
      SELECT version, name, checksum FROM schema_migrations
    `
    );
  } catch (e: unknown) {
    if (codeOf(e) === '42P01') return [];
    throw e;
  }
}

/** The migration files this database has not recorded, in the order they would be applied. */
export async function pendingMigrations(sql: SqlQuery, dir = MIGRATIONS_DIR): Promise<Migration[]> {
  const seen = new Set((await appliedMigrations(sql)).map((r) => r.version));
  return readMigrations(dir).filter((m) => !seen.has(m.version));
}

/** Whether an error came from the database itself, which names it with a five-character SQLSTATE code. */
const answeredWithAnError = (e: unknown): boolean => /^[0-9A-Z]{5}$/u.test(codeOf(e) ?? '');

/** How often, and how far apart, a start asks a database that does not answer before it gives up. */
export interface DatabaseWake {
  readonly tries: number;
  readonly pauseMs: number;
  sleep(ms: number): Promise<void>;
}

/** Three tries, ten seconds apart: a hosted database that was asleep answers only once it has woken. */
export const DATABASE_WAKE: DatabaseWake = {
  tries: 3,
  pauseMs: 10_000,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms))
};

/** What applies the migrations, as the out-of-date refusal says it for the service's own database. */
export const THE_SETUP_APPLIES_THEM = 'Run the database setup first, which applies them, then start again.';

/**
 * Why the service must not start on this database (a migration unrecorded, or no answer after asking again), or null.
 * It reads only and never applies a migration.
 * @param whatAppliesThem the sentence the out-of-date refusal ends on: what applies the migrations to this database.
 */
export async function refuseWhileMigrationsPending(
  sql: SqlQuery,
  dir = MIGRATIONS_DIR,
  wake: DatabaseWake = DATABASE_WAKE,
  whatAppliesThem = THE_SETUP_APPLIES_THEM
): Promise<string | null> {
  let pending: Migration[] | null = null;
  let last: unknown;
  for (let attempt = 1; attempt <= wake.tries && pending === null; attempt++) {
    try {
      pending = await pendingMigrations(sql, dir);
    } catch (e: unknown) {
      last = e;
      /* A database that answered with an error of its own is awake: asking again changes nothing. */
      if (answeredWithAnError(e)) {
        return (
          'THE DATABASE COULD NOT BE CHECKED FOR UNAPPLIED MIGRATIONS.\n\n' +
          `  ${messageOf(e)}\n\n` +
          '  Nothing was started. Run the database setup, which says what is wrong with the database, then start again.'
        );
      }
      if (attempt < wake.tries) await wake.sleep(wake.pauseMs);
    }
  }
  if (pending === null) {
    const seconds = Math.round(((wake.tries - 1) * wake.pauseMs) / 1000);
    return (
      'THE DATABASE DID NOT ANSWER.\n\n' +
      `  ${messageOf(last)}\n\n` +
      `  It was asked ${wake.tries} times over about ${seconds} s. Nothing was started.\n` +
      '  A database that was asleep can take a moment to wake: start again in a minute.\n' +
      '  If it still does not answer, check DATABASE_URL in .env.'
    );
  }
  if (pending.length === 0) return null;
  return (
    'THE DATABASE IS OUT OF DATE.\n\n' +
    `  ${pending.length === 1 ? 'This migration has' : `These ${pending.length} migrations have`} not been applied to it:\n` +
    pending.map((m) => `    ${m.name}`).join('\n') +
    '\n\n' +
    '  Filing a record on it would fail. Nothing was started.\n' +
    `  ${whatAppliesThem}`
  );
}

export interface MigrateResult {
  applied: string[];
  alreadyApplied: string[];
}

// Postgres wraps a failing multi-statement migration on its own, but not the record written after it.
const inOneTransaction = async (one: SqlRunner, fn: () => Promise<void>): Promise<void> => {
  await one`BEGIN`;
  try {
    await fn();
  } catch (e) {
    await one`ROLLBACK`;
    throw e;
  }
  await one`COMMIT`;
};

const applyUnrecorded = async (
  one: SqlRunner,
  migrations: Migration[],
  log: (m: string) => void
): Promise<MigrateResult> => {
  await one`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text        PRIMARY KEY,
      name       text        NOT NULL,
      checksum   text        NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  const seen = new Map((await appliedMigrations(one)).map((r) => [r.version, r]));
  const applied: string[] = [];
  const alreadyApplied: string[] = [];
  for (const m of migrations) {
    const before = seen.get(m.version);
    if (before) {
      if (before.checksum !== m.checksum) {
        throw new Error(
          `migration ${m.name} has changed since it was applied.\n\n` +
            `  applied:  ${before.checksum.slice(0, 16)}…  (as ${before.name})\n` +
            `  on disk:  ${m.checksum.slice(0, 16)}…\n\n` +
            `  A migration that has already run somewhere is history and cannot be\n` +
            `  edited: this database has the old version and will never get the new\n` +
            `  one, silently. Put the change in a NEW migration file instead.\n` +
            `  If this database is disposable, drop it and start again.`
        );
      }
      alreadyApplied.push(m.name);
      continue;
    }
    log(`applying ${m.name}`);
    await inOneTransaction(one, async () => {
      await one.unsafe(m.sql);
      await one`
        INSERT INTO schema_migrations (version, name, checksum)
        VALUES (${m.version}, ${m.name}, ${m.checksum})
      `;
    });
    applied.push(m.name);
  }
  return { applied, alreadyApplied };
};

/**
 * Applies every unrecorded migration in order, each with its record in one transaction.
 * @throws when an applied migration was edited, or when a migration fails (that one and later ones are not applied).
 */
export async function migrate(
  sql: SqlPool,
  opts: { dir?: string; log?: (m: string) => void } = {}
): Promise<MigrateResult> {
  const log = opts.log ?? (() => undefined);
  const migrations = readMigrations(opts.dir ?? MIGRATIONS_DIR);

  // An advisory lock belongs to the connection that took it, so it is taken and released on one reserved connection.
  const one = await sql.reserve();
  try {
    await one`SELECT pg_advisory_lock(${MIGRATION_LOCK})`;
    try {
      return await applyUnrecorded(one, migrations, log);
    } finally {
      await one`SELECT pg_advisory_unlock(${MIGRATION_LOCK})`;
    }
  } finally {
    one.release();
  }
}
