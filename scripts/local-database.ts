/** The local database's PostgreSQL server: started in its network's folder on this machine, bound to loopback, and opened for one holder at a time. */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';

import postgres, { type Sql } from 'postgres';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';

import { type Logins, provisionLogins } from '../src/db/database-roles.js';
import { DATABASE_WAKE, migrate, MIGRATIONS_DIR, refuseWhileMigrationsPending } from '../src/db/migrate.js';
import { refuseAStoreOfAnotherNetwork, stampedFor, storeSeen } from '../src/db/store-network.js';
import { localDatabaseDir } from '../src/wiring/deployment.js';
import { processSeen, serverLeftIn, startedServer, stopTheServerLeftIn } from './embedded-server.js';
import {
  type Holder,
  HOLDERS,
  launcherFileFor,
  launcherNamed,
  launcherStep,
  launcherText,
  LOCAL_DATABASE_PORT_SETTING,
  LOCAL_LOGINS,
  localDatabasePortFrom,
  passwordFileFor,
  passwordStep,
  refuseAPasswordOthersCanRead,
  refuseATakenDatabasePort,
  SERVER_USER,
  stepsForTheFolder,
  takenThisMoment,
  urlOf
} from './local-database-rules.js';

type StartedServer = Awaited<ReturnType<typeof startedServer>>;

const LOOPBACK = '127.0.0.1';

const answersOn = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ host: LOOPBACK, port, timeout: 1000 });
    const end = (answered: boolean): void => {
      socket.destroy();
      resolve(answered);
    };
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
    socket.once('timeout', () => end(false));
  });

/** The password kept in `file`, refused when anyone but its owner may read it. */
const keptPassword = (file: string): string => {
  const open = refuseAPasswordOthersCanRead(file, statSync(file).mode);
  if (open !== null) throw new Error(open);
  return readFileSync(file, 'utf8').trim();
};

/** A new password written to `file` for its owner alone, or with `make` false the one kept there. */
const passwordIn = (file: string, make: boolean): string => {
  if (!make) return keptPassword(file);
  const secret = randomBytes(32).toString('hex');
  writeFileSync(file, secret, { mode: 0o600 });
  chmodSync(file, 0o600);
  return secret;
};

/** The launcher file made with `text`, or false when one is already there: written beside it first, then linked in whole, so no reader ever sees it half written. */
const madeWhole = (file: string, text: string): boolean => {
  const beside = `${file}.${process.pid}`;
  writeFileSync(beside, text, { mode: 0o600 });
  try {
    linkSync(beside, file);
    return true;
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'EEXIST') return false;
    throw e;
  } finally {
    unlinkSync(beside);
  }
};

/** This process named as `holder` in the launcher file beside `dir`, refused while a live taker is named there; a stale file is removed and the take tried once more. */
const takeTheFolder = (dir: string, holder: Holder): void => {
  const file = launcherFileFor(dir);
  const seenSelf = processSeen(process.pid);
  const script = process.argv[1];
  if (seenSelf === null || script === undefined) {
    throw new Error(`this process could not name its own script and start time, so ${dir} was not taken.`);
  }
  const text = launcherText({ pid: process.pid, holder, script, startedAt: seenSelf.startedAt });
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  if (madeWhole(file, text)) return;
  const found = readFileSync(file, 'utf8');
  const named = launcherNamed(found);
  const step = launcherStep({ dir, named, self: process.pid, seen: named === null ? null : processSeen(named.pid) });
  if (step !== 'take') throw new Error(step.refusal);
  if (readFileSync(file, 'utf8') === found) unlinkSync(file);
  if (!madeWhole(file, text)) throw new Error(takenThisMoment(dir));
};

/** The launcher file let go, when it still names this process. */
const letTheFolderGo = (dir: string): void => {
  const file = launcherFileFor(dir);
  if (existsSync(file) && launcherNamed(readFileSync(file, 'utf8'))?.pid === process.pid) unlinkSync(file);
};

/** `use` run with the folder `dir` taken as `holder`, refused while a live taker has it, and let go after. */
export function holdingTheFolder<T>(dir: string, holder: Holder, use: () => T): T {
  takeTheFolder(dir, holder);
  try {
    return use();
  } finally {
    letTheFolderGo(dir);
  }
}

/** The command that makes the local database the first time and applies its migrations. */
const MAKES_IT = 'npx tsx --conditions=midnight-accounts-source scripts/serve-with-wallets.ts';

/** Whether the local database in `dir` has been made: a start before that makes it. */
export const theFolderIsMade = (dir: string): boolean => existsSync(join(dir, 'PG_VERSION'));

/** The local database's URL, and the stop of the server this call started, which lets the folder go. */
export interface LocalDatabase {
  /** The service login's url; the tables' owner's for a holder that empties them. */
  readonly url: string;
  readonly stop: () => Promise<void>;
}

/** Thrown before anything starts when the folder was never made and the holder does not open it to write. */
export class NoLocalDatabase extends Error {}

/**
 * Starts the database kept in `dir` for `holder`: made the first time, and migrated, only by a holder that writes;
 * one that reads is refused while a migration is pending.
 * @throws NoLocalDatabase when the folder was never made and `holder` does not write; else each start step's refusal.
 */
export async function startTheLocalDatabase(
  dir: string,
  holder: Holder,
  env: Readonly<Record<string, string | undefined>>,
  say: (line: string) => void
): Promise<LocalDatabase> {
  const { opensTo } = HOLDERS[holder];
  if (opensTo === 'copy') throw new Error('the folder is only copied here, so its server is never started.');
  if (opensTo !== 'write' && !theFolderIsMade(dir)) {
    throw new NoLocalDatabase(
      `there is no local database in ${dir}: nothing has made it yet. Run ${MAKES_IT} once to make it.`
    );
  }
  say(`the companies are kept in the local database in ${dir}`);
  const chosen = localDatabasePortFrom(env);
  if ('refusal' in chosen) throw new Error(chosen.refusal);
  takeTheFolder(dir, holder);
  let server: StartedServer | null = null;
  try {
    const started = await startedIn(dir, chosen.port, say);
    server = started.server;
    if (opensTo === 'write') await migrated(started.url, say);
    if (opensTo === 'read' || opensTo === 'clear') await refusedWhilePending(started.url);
    return {
      url: opensTo === 'clear' ? started.url : await provisioned(dir, started.url, chosen.port),
      stop: async () => {
        await started.server.stop();
        letTheFolderGo(dir);
      }
    };
  } catch (e) {
    /* A refusal stops only the server this call started, then lets the folder go. */
    if (server !== null) await server.stop();
    letTheFolderGo(dir);
    throw e;
  }
}

/** What work on the local database answered, and why it did not stop cleanly (null when it did). */
export interface DoneOnTheLocalDatabase<T> {
  readonly answer: T;
  readonly notStopped: string | null;
}

/**
 * Runs `use` on `network`'s local database as `holder`, refused unless its store is this network's (an empty, unstamped
 * one is stamped by a holder that writes and left as it is by any other), then closes it and always stops its server.
 * @throws what the start, the stamp or `use` refuses; a failure to stop after `use` succeeds is answered, never thrown.
 */
export async function withTheLocalDatabase<T>(
  network: NetworkName,
  holder: Holder,
  say: (line: string) => void,
  use: (sql: Sql) => Promise<T>,
  at: { readonly dir: string; readonly env: Readonly<Record<string, string | undefined>> } = {
    dir: localDatabaseDir(network),
    env: process.env
  }
): Promise<DoneOnTheLocalDatabase<T>> {
  const local = await startTheLocalDatabase(at.dir, holder, at.env, say);
  const sql = postgres(local.url, { onnotice: () => undefined });
  const done = await refuseAStoreNotFor(network, holder, sql)
    .then(() => use(sql))
    .then(
      (answer) => ({ answer }),
      (thrown: unknown) => ({ thrown })
    );
  const failed: string[] = [];
  await sql.end().catch((e: unknown) => failed.push(messageOf(e)));
  await local.stop().catch((e: unknown) => failed.push(messageOf(e)));
  const notStopped = failed.length === 0 ? null : `the local database did not stop cleanly: ${failed.join('; ')}`;
  if ('thrown' in done) {
    if (notStopped !== null) say(notStopped);
    throw done.thrown;
  }
  return { answer: done.answer, notStopped };
}

/** Throws the service's own refusal unless the store at `sql` is `network`'s; only a holder that writes stamps an empty one. */
async function refuseAStoreNotFor(network: NetworkName, holder: Holder, sql: Sql): Promise<void> {
  const writes = HOLDERS[holder].opensTo === 'write';
  const seen = writes ? await stampedFor(sql, network) : await storeSeen(sql);
  if (!writes && seen.stamped === null && !seen.unstampedWithRecords) return;
  const refusal = refuseAStoreOfAnotherNetwork(seen, network);
  if (refusal !== null) throw new Error(refusal);
}

/** The folder's server started on `port`, and its URL: a left one of this folder stopped first, a taken port refused, made the first time. */
async function startedIn(
  dir: string,
  port: number,
  say: (line: string) => void
): Promise<{ server: StartedServer; url: string }> {
  const steps = stepsForTheFolder({
    initialised: theFolderIsMade(dir),
    leftRunning: serverLeftIn(dir, port) !== null
  });
  const passwordFile = passwordFileFor(dir);
  const password = passwordStep({ dir, initialised: !steps.initialise, kept: existsSync(passwordFile) });
  if (typeof password === 'object') throw new Error(password.refusal);
  if (steps.stopFirst) {
    say('stopping the local database an earlier run left running; its data is kept');
    await stopTheServerLeftIn(dir, port);
  }
  const taken = refuseATakenDatabasePort(port, await answersOn(port));
  if (taken !== null) throw new Error(taken);
  if (steps.initialise) {
    say('making the local database, the first time only');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const secret = passwordIn(passwordFile, password === 'make');
  const server = await startedServer(
    {
      dir,
      port,
      user: SERVER_USER,
      password: secret,
      keepsItsFolder: true,
      listensOn: LOOPBACK,
      portSetting: LOCAL_DATABASE_PORT_SETTING
    },
    steps.initialise
  );
  return { server, url: urlOf({ host: LOOPBACK, port, user: SERVER_USER, password: secret }, 'postgres') };
}

/** Makes or updates the service and backup logins as the server's superuser, and answers the service login's url. */
async function provisioned(dir: string, ownerUrl: string, port: number): Promise<string> {
  const login = (name: keyof typeof LOCAL_LOGINS) => {
    const file = passwordFileFor(dir, name);
    return { user: LOCAL_LOGINS[name], password: passwordIn(file, !existsSync(file)) };
  };
  const logins: Logins = { service: login('service'), backup: login('backup') };
  const owner = postgres(ownerUrl, { max: 1, onnotice: () => undefined });
  try {
    await provisionLogins(owner, logins);
  } finally {
    await owner.end();
  }
  return urlOf({ host: LOOPBACK, port, ...logins.service }, 'postgres');
}

/** The service's own refusal while a migration is pending on the database at `url`, thrown; it applies nothing. */
async function refusedWhilePending(url: string): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    const outOfDate = await refuseWhileMigrationsPending(
      sql,
      MIGRATIONS_DIR,
      DATABASE_WAKE,
      `Run ${MAKES_IT} once on this network, which applies them, then start again.`
    );
    if (outOfDate !== null) throw new Error(outOfDate);
  } finally {
    await sql.end();
  }
}

/** Every migration applied to the database at `url`. */
async function migrated(url: string, say: (line: string) => void): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await migrate(sql, { log: say });
  } finally {
    await sql.end();
  }
}
