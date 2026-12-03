/** A PostgreSQL server run from the pinned embedded-postgres binaries in a folder of its own: found, started and stopped. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import EmbeddedPostgres from 'embedded-postgres';

import { isTheServerOf, leftIn } from './local-database-rules.js';

/** Whether process `pid` is running, as this user or another. */
export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // ESRCH: no such process. EPERM means it exists and belongs to someone else.
    return e instanceof Error && 'code' in e && e.code === 'EPERM';
  }
};

/** What `ps` says of process `pid` (macOS and Linux alike), in the C locale and at full width; null when there is no such process. */
const psOf = (pid: number, field: 'command' | 'lstart'): string | null => {
  try {
    const said = execFileSync('ps', ['-ww', '-p', String(pid), '-o', `${field}=`], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' }
    }).trim();
    return said === '' ? null : said;
  } catch {
    /* ps exits 1 when no process has that id. */
    return null;
  }
};

/** The command line process `pid` runs, and when it started (ms since the epoch, to the second); null when there is no such process. */
export const processSeen = (pid: number): { readonly command: string; readonly startedAt: number } | null => {
  const command = psOf(pid, 'command');
  const started = psOf(pid, 'lstart');
  const startedAt = started === null ? Number.NaN : Date.parse(started);
  return command === null || Number.isNaN(startedAt) ? null : { command, startedAt };
};

/** The server process an earlier run left in `dir` (on `port`, when given): its pid file names that folder, and the pid is still a postgres given that folder. */
export const serverLeftIn = (dir: string, port?: number): number | null => {
  const file = join(dir, 'postmaster.pid');
  if (!existsSync(file)) return null;
  const pid = leftIn(readFileSync(file, 'utf8'), resolve(dir), port);
  const command = pid === null ? null : psOf(pid, 'command');
  return command !== null && (isTheServerOf(command, dir) || isTheServerOf(command, resolve(dir))) ? pid : null;
};

/** Stops the server an earlier run left running in `dir`, if there is one, and waits until it has gone; its data is kept. */
export const stopTheServerLeftIn = async (dir: string, port?: number, waitMs = 15_000): Promise<void> => {
  const pid = serverLeftIn(dir, port);
  if (pid !== null) {
    process.kill(pid, 'SIGINT');
    const until = Date.now() + waitMs;
    while (alive(pid)) {
      if (Date.now() > until) {
        throw new Error(
          `the database server an earlier run left in ${dir} (process ${pid}) did not stop within ${waitMs / 1000} s. Stop it, then start again.`
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }
};

/** How a server is started: its folder, port and user, how many connections it takes, and the setting that moves its port. */
export interface EmbeddedServerSettings {
  readonly dir: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  /** The server's own default when absent. */
  readonly maxConnections?: number;
  /** False for a server whose folder is deleted when it stops. */
  readonly keepsItsFolder: boolean;
  /** The one address it listens on; the server's own default when absent. */
  readonly listensOn?: string;
  readonly portSetting: string;
}

/**
 * Starts a server in `s.dir`, made there first when `initialise` says so.
 * @throws when it does not start, naming the port, the folder and the setting that moves the port.
 */
export const startedServer = async (s: EmbeddedServerSettings, initialise: boolean): Promise<EmbeddedPostgres> => {
  const server = new EmbeddedPostgres({
    databaseDir: s.dir,
    port: s.port,
    user: s.user,
    password: s.password,
    authMethod: 'scram-sha-256',
    persistent: s.keepsItsFolder,
    // Reached over TCP only: no socket file in the system's temporary folder, which may be full or shared.
    postgresFlags: [
      ...(s.maxConnections === undefined ? [] : ['-c', `max_connections=${s.maxConnections}`]),
      '-c',
      'fsync=on',
      '-c',
      'unix_socket_directories=',
      ...(s.listensOn === undefined ? [] : ['-c', `listen_addresses=${s.listensOn}`])
    ],
    onLog: () => undefined
  });
  if (initialise) await server.initialise();
  await server.start().catch((e: unknown) => {
    throw new Error(
      `the database server did not start on port ${s.port} with its data in ${s.dir}${e === undefined ? '' : ` (${String(e)})`}. Another server may hold the port: set ${s.portSetting} to a free one.`,
      { cause: e }
    );
  });
  return server;
};
