/** Reading `.env` with no dependency; `DATABASE_URL` carries a password, so nothing here prints it whole. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The file the schema owner's and the backup's urls are kept in: never `.env`, which the service loads. */
export const migrationEnvFile = (): string => join(process.cwd(), '.env.migration');

/** Fills `process.env` from a `.env` file. Real environment always wins. */
export function loadEnvFile(path = join(process.cwd(), '.env')): void {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    // A value already set in the environment beats the file, so a setting given on the command line wins.
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** A connection string with the password removed, safe to print in a report. */
export function redact(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '(unparseable connection string)';
  }
}

/** Host, port and database, never the user or password: enough to tell two databases apart in a log. */
export function describeDb(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port === '' ? '' : `:${u.port}`}${u.pathname}`;
  } catch {
    return '(unparseable connection string)';
  }
}
