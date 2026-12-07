/**
 * The test run's own PostgreSQL server: its folder and port (TEST_POSTGRES_DIR, TEST_POSTGRES_PORT), start, stop, template.
 * Its folder is never in the repository: the server deletes its own files, and a folder that refuses deletes stops it.
 */
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import postgres from 'postgres';

import { type EmbeddedServerSettings, startedServer, stopTheServerLeftIn } from '../../scripts/embedded-server.js';
import { LOCAL_LOGINS, portFrom, SERVER_USER, urlOf } from '../../scripts/local-database-rules.js';
import { type Logins, provisionLogins } from '../db/database-roles.js';
import { localDataDir } from '../wiring/deployment.js';
import { portOf } from './port-of.js';

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabase: TestDatabaseServer;
  }
}

/** The login of every server a test run starts. */
export const TEST_SERVER_USER = SERVER_USER;
export const TEST_SERVER_PASSWORD = 'local-test-only';

/** The service and backup logins every test server is provisioned with; each test's store connects as the service's. */
export const TEST_LOGINS: Logins = {
  service: { user: LOCAL_LOGINS.service, password: 'local-test-only-service' },
  backup: { user: LOCAL_LOGINS.backup, password: 'local-test-only-backup' }
};

/** What a test needs to reach the run's server, handed from the setup to every worker. */
export interface TestDatabaseServer {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  /** The migrated database every test database is cloned from. Nothing connects to it after setup. */
  readonly template: string;
  /** How a clone is copied (TEMPLATE_STRATEGY). */
  readonly strategy: CloneStrategy;
  /** The logins the template was provisioned with. */
  readonly logins: Logins;
}

export type CloneStrategy = 'WAL_LOG' | 'FILE_COPY';

// WAL_LOG: the faster strategy for a clone made, used and dropped one at a time, as every test does.
export const TEMPLATE_STRATEGY: CloneStrategy = 'WAL_LOG';

/** Connections the server allows: every worker's test pools at once, with room for the clones' own. */
export const MAX_CONNECTIONS = 200;

/** Each test database's pool. */
export const POOL_SIZE = 4;

export const TEMPLATE_DATABASE = 'payroll_template';

/** The settings this run's server is started with. */
export const testDatabaseSettings = (
  env: NodeJS.ProcessEnv = process.env
): { readonly dir: string; readonly port: number } => {
  const dir =
    env.TEST_POSTGRES_DIR !== undefined && env.TEST_POSTGRES_DIR !== ''
      ? env.TEST_POSTGRES_DIR
      : join(tmpdir(), 'payroll-test-postgres');
  const chosen = portFrom(env, 'TEST_POSTGRES_PORT', 54329);
  if ('refusal' in chosen) throw new Error(`${chosen.refusal}. No test database was started.`);
  return { dir, port: chosen.port };
};

/** The address of database `database` on a server reached as `s` says. */

/**
 * Stops a server an interrupted run left running and clears its folder, so the next run starts from nothing.
 * @throws for a folder that is not a test server's: one under the local databases' folder, or one with no PG_VERSION.
 */
export const clearAnEarlierRun = async (dir: string, waitMs = 15_000): Promise<void> => {
  if (!relative(localDataDir(), resolve(dir)).startsWith('..'))
    throw new Error(`${dir} is a local database's: not cleared.`);
  if (existsSync(dir) && !existsSync(join(dir, 'PG_VERSION')))
    throw new Error(`${dir} holds no database server: not cleared.`);
  await stopTheServerLeftIn(dir, undefined, waitMs);
  rmSync(dir, { recursive: true, force: true });
};

/** A port nothing listens on now, as the system hands one out. */
export const aFreePort = async (): Promise<number> => {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = portOf(s);
  await new Promise((r) => s.close(r));
  return port;
};

/** A throwaway server of the pinned build, apart from the run's shared one: its address, a start after a crash, and its end. */
export interface AServerOfItsOwn {
  readonly dir: string;
  url(database: string): string;
  /** Provisions a migrated database's logins as the server's superuser, and answers the service login's url to it. */
  provisioned(database: string): Promise<string>;
  /** Starts it again on its folder as it was left, as after a crash. */
  startAgain(): Promise<void>;
  /** Stops it and removes its folder. */
  stop(): Promise<void>;
}

/** Starts a server in a fixed folder beside the run's own, named `name`, on a free port; a server an earlier run left there is cleared first. */
export const aServerOfItsOwn = async (name: string): Promise<AServerOfItsOwn> => {
  const dir = `${testDatabaseSettings().dir}-${name}`;
  await clearAnEarlierRun(dir);
  const settings: EmbeddedServerSettings = {
    dir,
    port: await aFreePort(),
    user: TEST_SERVER_USER,
    password: TEST_SERVER_PASSWORD,
    keepsItsFolder: true,
    portSetting: 'none: the port is the one the system handed out'
  };
  let server = await startedServer(settings, true);
  return {
    dir,
    url: (database) => urlOf({ host: 'localhost', ...settings }, database),
    provisioned: async (database) => {
      const owner = postgres(urlOf({ host: 'localhost', ...settings }, database), {
        max: 1,
        onnotice: () => undefined
      });
      try {
        await provisionLogins(owner, TEST_LOGINS);
      } finally {
        await owner.end();
      }
      return urlOf({ host: 'localhost', port: settings.port, ...TEST_LOGINS.service }, database);
    },
    startAgain: async () => {
      server = await startedServer(settings, false);
    },
    stop: async () => {
      await server.stop();
      await clearAnEarlierRun(dir);
    }
  };
};
