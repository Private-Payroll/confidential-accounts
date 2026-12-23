/** Loading `.env`, and naming a database without its password, which `DATABASE_URL` carries. */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/** The file the schema owner's and the backup's urls are kept in: never `.env`, which the service loads. */
export const migrationEnvFile = (): string => join(process.cwd(), '.env.migration');

/** Why a line's value would be read as another one than was written, or null; it never says the value. */
const misreadValue = (value: string): string | null => {
  const quote = /^["'`]/u.exec(value)?.[0];
  if (quote === undefined)
    return value.includes('#') ? 'holds a # outside quotes, and everything from there on would be dropped' : null;
  const end = value.indexOf(quote, 1);
  if (end === -1) return 'opens with a quote and does not close it on its line';
  if (quote === '"' && value.slice(1, end).includes('\\n'))
    return 'holds \\n inside double quotes, which would become a new line';
  const after = value.slice(end + 1).trim();
  return after === '' || after.startsWith('#')
    ? null
    : 'goes on after its closing quote, and that part would be dropped';
};

/** Why an environment file's `text` could give a setting a value nobody wrote, each setting by name; null when it cannot. */
export function envFileRefusal(text: string, file: string): string | null {
  const wrong: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r\n|\r|\n/u)) {
    const [, name, value] = /^\s*(?:export\s+)?([^\s#=][^=]*?)\s*=(.*)$/u.exec(line) ?? [];
    if (name === undefined || value === undefined) continue;
    if (seen.has(name)) wrong.push(`${name} is set more than once`);
    seen.add(name);
    const why = misreadValue(value.trim());
    if (why !== null) wrong.push(`${name} ${why}`);
  }
  if (wrong.length === 0) return null;
  return (
    `${file} was not read, because a setting in it could be taken for something else:\n\n` +
    [...new Set(wrong)].map((w) => `  ${w}.\n`).join('') +
    '\n  Keep one line for each name and put a value that holds a # or a quote inside quotes, then start again.'
  );
}

/**
 * Loads a `.env` file, when there is one, into this process's environment; a name already set there keeps its value.
 * @throws when a line could be read as another value than was written, naming the setting and never its value
 */
export function loadEnvFile(path = join(process.cwd(), '.env')): void {
  if (!existsSync(path)) return;
  const refusal = envFileRefusal(readFileSync(path, 'utf8'), basename(path));
  if (refusal !== null) throw new Error(refusal);
  process.loadEnvFile(path);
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
