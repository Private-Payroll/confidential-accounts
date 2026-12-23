/** What is decided about the local database before it starts: the port, the process holding it, its password and the folder. */
import { basename } from 'node:path';

/** The setting that moves the local database's port. */
export const LOCAL_DATABASE_PORT_SETTING = 'LOCAL_DATABASE_PORT';

/** The local database's port when the setting names none: not the test run's 54329. */
export const LOCAL_DATABASE_PORT = 54330;

/** The port `setting` names, or `fallback` when it names none; a refusal when it names no port from 1024 to 65535. */
export function portFrom(
  env: Readonly<Record<string, string | undefined>>,
  setting: string,
  fallback: number
): { port: number } | { refusal: string } {
  const given = env[setting];
  if (given === undefined || given.trim() === '') return { port: fallback };
  const port = Number(given);
  if (Number.isInteger(port) && port >= 1024 && port <= 65535) return { port };
  return { refusal: `${setting} is "${given}", which is not a port from 1024 to 65535` };
}

/** The local database's port by `portFrom`; its refusal says the database was not started. */
export function localDatabasePortFrom(
  env: Readonly<Record<string, string | undefined>>
): { port: number } | { refusal: string } {
  const chosen = portFrom(env, LOCAL_DATABASE_PORT_SETTING, LOCAL_DATABASE_PORT);
  return 'refusal' in chosen
    ? {
        refusal: `${chosen.refusal}, so the local database was not started. Set it to such a port, or remove it to use ${LOCAL_DATABASE_PORT}.`
      }
    : chosen;
}

/** The file the process holding the folder names itself in, beside the folder. */
export const launcherFileFor = (dir: string): string => `${dir}.launcher`;

/** Each process that opens the local database: `write` makes it, migrates it and stamps an empty store; `read` is refused
 * while a migration is pending; `clear` opens it as it is; `copy` never starts its server. */
export const HOLDERS = {
  'RUN-WEB': { doing: 'serving from', opensTo: 'write' },
  'RESET-DATA': { doing: 'emptying', opensTo: 'clear' },
  'CREATE-COMPANY': { doing: 'founding a company in', opensTo: 'write' },
  'CREATE-MY-COMPANY': { doing: 'reading who is signed in from', opensTo: 'read' },
  'READ-THE-CHAIN': { doing: 'reading the stored contracts from', opensTo: 'read' },
  'BACKUP-KEYS': { doing: 'copying', opensTo: 'copy' }
} as const;

/** A process that opens the local database. */
export type Holder = keyof typeof HOLDERS;

const isHolder = (named: string): named is Holder => Object.hasOwn(HOLDERS, named);

/** The process that took the folder: its id, which holder it is, the script it runs and when it started (ms since the epoch). */
export interface Taker {
  readonly pid: number;
  readonly holder: Holder;
  readonly script: string;
  readonly startedAt: number;
}

/** The launcher file's text: the taker's id, holder, script and start time, a line each. */
export const launcherText = (taker: Taker): string =>
  `${taker.pid}\n${taker.holder}\n${taker.script}\n${taker.startedAt}\n`;

/** The taker a launcher file's text names; null when it does not name one whole. */
export function launcherNamed(text: string): Taker | null {
  const [pidLine = '', holderLine = '', script = '', startedLine = ''] = text.split('\n');
  const pid = Number(pidLine.trim());
  const holder = holderLine.trim();
  const startedAt = Number(startedLine.trim());
  if (!Number.isInteger(pid) || pid <= 0 || !isHolder(holder) || script.trim() === '') return null;
  if (!Number.isInteger(startedAt) || startedAt <= 0) return null;
  return { pid, holder, script: script.trim(), startedAt };
}

/** The refusal of a take that another process won between this one's look and its own create. */
export const takenThisMoment = (dir: string): string =>
  `another process took ${dir} at the same moment. Nothing was started and nothing was stopped. ` +
  'Stop the other process, or start again once it has finished.';

/**
 * Taken unless the file names a live taker: another process, running the script the file names, that started no later
 * than the file says (a later one only reuses its id). That taker's server is never stopped.
 */
export function launcherStep(found: {
  readonly dir: string;
  readonly named: Taker | null;
  readonly self: number;
  readonly seen: { readonly command: string; readonly startedAt: number } | null;
}): 'take' | { readonly refusal: string } {
  const { named, seen } = found;
  if (named === null || named.pid === found.self || seen === null) return 'take';
  if (!seen.command.includes(basename(named.script)) || seen.startedAt > named.startedAt) return 'take';
  return {
    refusal:
      `${basename(named.script)} is already ${HOLDERS[named.holder].doing} ${found.dir} (process ${named.pid}). Nothing was started and nothing was stopped. ` +
      'Stop that process, then start again.'
  };
}

/** Whether `command` is a PostgreSQL server given `-D dir`: the program it runs is `postgres` and that is its data folder. */
export function isTheServerOf(command: string, dir: string): boolean {
  const given = ` -D ${dir}`;
  const at = command.indexOf(given);
  if (at <= 0) return false;
  const after = command.charAt(at + given.length);
  return (after === '' || after === ' ') && basename(command.slice(0, at)) === 'postgres';
}

/** The process a postmaster.pid's text names when its data-directory line is `dir` and its port line `port` (when given); null for a stale one, never signalled. */
export function leftIn(text: string, dir: string, port?: number): number | null {
  const [pidLine, dataDir, , portLine] = text.split('\n');
  const pid = Number(pidLine);
  if (!Number.isInteger(pid) || pid <= 0 || dataDir !== dir) return null;
  return port === undefined || Number(portLine) === port ? pid : null;
}

/** What the folder needs before the server starts: made only the first time, never cleared, and a server left in it stopped first. */
export function stepsForTheFolder(found: { readonly initialised: boolean; readonly leftRunning: boolean }): {
  readonly stopFirst: boolean;
  readonly initialise: boolean;
} {
  return { stopFirst: found.leftRunning, initialise: !found.initialised };
}

/** The superuser every embedded server, local or under test, is made with. */
export const SERVER_USER = 'postgres';

/** The url a login reaches a database on a server with. */
export const urlOf = (
  s: { readonly host: string; readonly port: number; readonly user: string; readonly password: string },
  database: string
): string => `postgres://${s.user}:${encodeURIComponent(s.password)}@${s.host}:${s.port}/${database}`;

/** The service and backup logins every local database is provisioned with. */
export const LOCAL_LOGINS = { service: 'payroll_service', backup: 'payroll_backup' } as const;

/** The file a login's password is kept in (the server's own by default): beside the data folder, which initialising requires to be empty. */
export const passwordFileFor = (dir: string, login?: keyof typeof LOCAL_LOGINS): string =>
  login === undefined ? `${dir}.password` : `${dir}.${login}.password`;

/** Made with the folder and read from its file on every later start; a refusal when a folder already made has no file. */
export function passwordStep(found: {
  readonly dir: string;
  readonly initialised: boolean;
  readonly kept: boolean;
}): 'make' | 'read' | { readonly refusal: string } {
  if (!found.initialised) return 'make';
  if (found.kept) return 'read';
  return {
    refusal:
      `the local database in ${found.dir} has no password file beside it (${passwordFileFor(found.dir)}), so it cannot be opened. ` +
      'Nothing was started and nothing was changed. Move that folder aside to start with a new, empty database.'
  };
}

/** A refusal when anyone but the file's owner may read or change it (its mode allows group or others); null when only the owner may. */
export function refuseAPasswordOthersCanRead(file: string, mode: number): string | null {
  if ((mode & 0o077) === 0) return null;
  return (
    `${file} can be read by other users of this machine (mode ${(mode & 0o777).toString(8)}), and it holds the local database's password. ` +
    `Nothing was started. Make it readable by you alone (chmod 600 "${file}"), then start again.`
  );
}

/** A refusal when something other than this folder's own server already answers on the port; null when it is free. */
export function refuseATakenDatabasePort(port: number, answers: boolean): string | null {
  if (!answers) return null;
  return (
    `something on this machine already answers on port ${port}, and it is not the local database these scripts keep. ` +
    `Nothing was started. Stop it, or set ${LOCAL_DATABASE_PORT_SETTING} to a free port.`
  );
}
