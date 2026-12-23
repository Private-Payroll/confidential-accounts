/**
 * The test run's own PostgreSQL server: its folder and port (TEST_POSTGRES_DIR, TEST_POSTGRES_PORT), start, stop, template.
 * A server removes only the folder this run made for it, at its end; an earlier run's folder is never removed.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

import postgres from 'postgres';
import { portOf } from 'vaults-core/testing/port-of.js';

import { type EmbeddedServerSettings, startedServer, stopTheServerLeftIn } from '../../scripts/embedded-server.js';
import { LOCAL_LOGINS, portFrom, SERVER_USER, urlOf } from '../../scripts/local-database-rules.js';
import { type Logins, provisionLogins } from '../db/database-roles.js';
import { localDataDir } from '../wiring/deployment.js';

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
  /** This run's migrated database every test database is cloned from. Nothing connects to it after setup. */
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

const TEMPLATE_DATABASE = 'payroll_template';

/** A template name of this run's own, so runs that share a cluster never share a template. */
export const aTemplateName = (): string =>
  `${TEMPLATE_DATABASE}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;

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

const refusedUnderLocalDatabases = (base: string): void => {
  if (!relative(localDataDir(), resolve(base)).startsWith('..'))
    throw new Error(`${base} is a local database's: no test server is started there.`);
};

/** The folders this process made for its servers: the only ones a server is ever started to remove at its end. */
const madeHere = new Set<string>();

/**
 * A new, empty folder beside `base`, named after it, for one server; a folder an earlier run left is never reused.
 * @throws for a `base` under the local databases' folder.
 */
export const aFreshFolder = (base: string): string => {
  refusedUnderLocalDatabases(base);
  mkdirSync(dirname(base), { recursive: true });
  const dir = mkdtempSync(`${base}-`);
  madeHere.add(dir);
  return dir;
};

/**
 * The setting that has a server remove its folder when it stops, given only for a folder this process made.
 * @throws for any other folder, which is never removed.
 */
export const removedAtItsEnd = (dir: string): { readonly keepsItsFolder: false } => {
  if (!madeHere.has(dir)) throw new Error(`${dir} is not a folder this run made: no server is started to remove it.`);
  return { keepsItsFolder: false };
};

/** Stops every server earlier runs left running in folders taken beside `base`; their folders and data are kept. */
export const stopEarlierRuns = async (base: string, waitMs = 15_000): Promise<void> => {
  const parent = dirname(resolve(base));
  if (!existsSync(parent)) return;
  const prefix = `${basename(base)}-`;
  for (const name of readdirSync(parent).filter((n) => n.startsWith(prefix)))
    await stopTheServerLeftIn(join(parent, name), undefined, waitMs);
};

/** A port nothing listens on now, as the system hands one out. */
export const aFreePort = async (): Promise<number> => {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = portOf(s);
  await new Promise((r) => s.close(r));
  return port;
};

/** A throwaway server of the pinned build, apart from the run's shared one: its address, a start after a crash, and its end, which removes its folder. */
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

/** Starts a server in a new folder beside the run's own, named after `name`, on a free port, once earlier ones of that name are stopped. */
export const aServerOfItsOwn = async (name: string): Promise<AServerOfItsOwn> => {
  const base = `${testDatabaseSettings().dir}-${name}`;
  await stopEarlierRuns(base);
  const dir = aFreshFolder(base);
  const settings: EmbeddedServerSettings = {
    dir,
    port: await aFreePort(),
    user: TEST_SERVER_USER,
    password: TEST_SERVER_PASSWORD,
    ...removedAtItsEnd(dir),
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
    }
  };
};
