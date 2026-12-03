/** Each test's own database on the run's server: cloned from the migrated template, or empty, and dropped when the test ends. */
import { NETWORK } from 'midnight-identity/network';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, inject, onTestFinished } from 'vitest';

import { PostgresStore } from '../db/postgres-store.js';
import { stampedFor } from '../db/store-network.js';
import { openCompanyRecords, type PostgresCompanyRecords } from '../db/vault-records.js';
import { POOL_SIZE, type TestDatabaseServer, urlOf } from './test-database.js';

export interface TestDatabase {
  readonly name: string;
  readonly url: string;
  readonly sql: Sql;
}

let admin: Sql | null = null;
let made = 0;

const server = (): TestDatabaseServer => {
  const given = inject('testDatabase');
  if (given === undefined) {
    throw new Error(
      "the test database server was not started: this runner's configuration has no `src/testing/test-database.globalSetup.ts` entry in globalSetup."
    );
  }
  return given;
};

const adminOf = (s: TestDatabaseServer): Sql => {
  admin ??= postgres({
    host: s.host,
    port: s.port,
    user: s.user,
    password: s.password,
    database: 'postgres',
    max: 2,
    idle_timeout: 1,
    onnotice: () => undefined
  });
  return admin;
};

const madeFrom = async (
  from: string | null,
  whenDone: (drop: () => Promise<void>) => void = onTestFinished
): Promise<TestDatabase> => {
  const s = server();
  made += 1;
  const name = `t_${process.pid}_${made}_${Math.random().toString(36).slice(2, 8)}`;
  const a = adminOf(s);
  await a.unsafe(
    from === null
      ? `CREATE DATABASE ${name} TEMPLATE template0`
      : `CREATE DATABASE ${name} TEMPLATE ${from} STRATEGY ${s.strategy}`
  );
  const sql = postgres(urlOf(s, name), { max: POOL_SIZE, onnotice: () => undefined });
  whenDone(async () => {
    // A query a failed test left waiting would hold the end open for ever; the drop below ends it anyway.
    await sql.end({ timeout: 5 });
    await a.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });
  return { name, url: urlOf(s, name), sql };
};

/** A database cloned from the migrated template, dropped when the test ends. */
export const freshDatabase = (): Promise<TestDatabase> => madeFrom(server().template);

/** A database with no migration applied, dropped when the test ends. */
export const emptyDatabase = (): Promise<TestDatabase> => madeFrom(null);

/** A store on its own database cloned from the migrated template, dropped when the test ends. */
export const freshStore = async (): Promise<PostgresStore> => PostgresStore.open((await freshDatabase()).sql);

/** A test database with the store and the company records the service opens on it. */
export interface ServedDatabase extends TestDatabase {
  readonly store: PostgresStore;
  readonly records: PostgresCompanyRecords;
}

/** The database as a service's first start leaves it: stamped for `network`, its store and company records open. */
const asTheServiceOpensIt = async (database: TestDatabase, network: string): Promise<ServedDatabase> => {
  await stampedFor(database.sql, network);
  return {
    ...database,
    store: await PostgresStore.open(database.sql),
    records: await openCompanyRecords(database.sql)
  };
};

/** A database as a service's first start leaves it, for one test, dropped when the test ends. */
export const aServedDatabase = async (network: string = NETWORK): Promise<ServedDatabase> =>
  asTheServiceOpensIt(await freshDatabase(), network);

/** A database kept by a whole test file, made when the file loads (before a server it starts) and dropped after its last test. */
export const aDatabaseForTheWholeFile = async (network: string = NETWORK): Promise<ServedDatabase> =>
  asTheServiceOpensIt(
    await madeFrom(server().template, (drop) => {
      afterAll(drop);
    }),
    network
  );

/** A database and the store on it, kept by every test of one file: made before the first, dropped after the last; read it inside a test. */
export const aDatabaseForThisFile = (): (() => ServedDatabase) => {
  let held: ServedDatabase | null = null;
  let drop: (() => Promise<void>) | null = null;
  beforeAll(async () => {
    const database = await madeFrom(server().template, (d) => {
      drop = d;
    });
    held = await asTheServiceOpensIt(database, NETWORK);
  });
  afterAll(async () => {
    await drop?.();
  });
  return () => {
    if (held === null) throw new Error("this file's store is made before its first test, and read only inside a test.");
    return held;
  };
};

/** A store kept by every test of one file, made before the first and dropped after the last; read it inside a test. */
export const aStoreForThisFile = (): (() => PostgresStore) => {
  const held = aDatabaseForThisFile();
  return () => held().store;
};
