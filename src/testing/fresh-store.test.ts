import { describe, expect, it } from 'vitest';

import { readMigrations } from '../db/migrate.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { aStoreForThisFile, emptyDatabase, freshDatabase } from './fresh-store.js';
import { aCompanyMade } from './scopes-through-their-checks.js';
import { MAX_CONNECTIONS } from './test-database.js';

describe("each test gets its own database on the run's server", () => {
  it('a fresh database has every migration applied', async () => {
    const { sql } = await freshDatabase();
    const applied = await sql<{ name: string }[]>`SELECT name FROM schema_migrations ORDER BY version`;
    expect(applied.map((r) => r.name)).toEqual(readMigrations().map((m) => m.name));
  });

  it('a row written in one test database is not in another', async () => {
    const one = await freshDatabase();
    const two = await freshDatabase();
    await one.sql`INSERT INTO store_network (network) VALUES ('undeployed')`;
    expect(await two.sql`SELECT network FROM store_network`).toHaveLength(0);
    expect(await one.sql`SELECT network FROM store_network`).toHaveLength(1);
  });

  let left: string | null = null;
  it('a test database is made for the test that asked for it', async () => {
    left = (await freshDatabase()).name;
    expect(left).toMatch(/^t_/);
  });
  it('and is gone once that test has ended', async () => {
    const { sql } = await freshDatabase();
    const held = await sql<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datname = ${left ?? ''}`;
    expect(left).not.toBeNull();
    expect(held).toHaveLength(0);
  });

  it('an empty database has no migration applied, for the tests of the migrations', async () => {
    const { sql } = await emptyDatabase();
    const tables = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`;
    expect(tables[0]?.n).toBe(0);
  });

  it('the server confirms a commit only once it is on disk, and allows every worker its pools', async () => {
    const { sql } = await freshDatabase();
    const [row] = await sql<
      { fsync: string; max: string }[]
    >`SELECT current_setting('fsync') AS fsync, current_setting('max_connections') AS max`;
    expect(row?.fsync).toBe('on');
    expect(Number(row?.max)).toBe(MAX_CONNECTIONS);
  });
});

describe("a store kept by one file's tests", () => {
  const store = aStoreForThisFile();
  let scope: CompanyWriteScopeOf | null = null;
  const account = {
    id: 'c1',
    createdAt: '2026-11-01T00:00:00.000Z',
    keyEpoch: 0,
    signerCount: 1,
    memberUserIds: ['usr_a'],
    pendingSigners: [],
    wrappedKeys: [],
    inboxPublicKey: 'aa',
    sealedPolicy: { iv: '00', tag: '11', body: '22' },
    companyLabel: null
  };
  it('A COMPANY WRITTEN IN ONE TEST', async () => {
    scope = await aCompanyMade(store(), account);
    expect(
      await store()
        .at(scope)
        .read((r) => r.getAccount())
    ).toEqual(account);
  });
  it('IS READ IN THE NEXT', async () => {
    // RED WHEN the file's store is dropped or made again between its tests.
    expect(
      await store()
        .at(scope!)
        .read((r) => r.getAccount())
    ).toEqual(account);
  });
});
