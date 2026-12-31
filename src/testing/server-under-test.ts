/**
 * How a test starts this service in its own process, and the only way: with settings it names (`useOnlyTheseSettings`), imported
 * from a directory holding no `.env` or deployment record (`importTheServer`), listening on `LOOPBACK`, the address it dials.
 */
import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type * as TheServer from '../server/index.js';

/** The address a test server listens on and the address its requests dial. */
export const LOOPBACK = '127.0.0.1';

const CHECKOUT = fileURLToPath(new URL('../../', import.meta.url));

/** What node, the system and the test runner need to run; none is a setting of this service but the last, set by the suite's config. */
const PLATFORM = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'TZ',
  'TERM',
  'NODE_OPTIONS',
  'CI',
  'TEST',
  'FORCE_COLOR',
  'NO_COLOR',
  'SystemRoot',
  'REFUSAL_LOG'
]);
const PLATFORM_PREFIXES = ['VITEST', '__VITEST', 'LC_'];
const isPlatform = (name: string): boolean => PLATFORM.has(name) || PLATFORM_PREFIXES.some((p) => name.startsWith(p));

/** `NODE_ENV` is the test runner's, stated, not the shell's: the web framework under the routes reads it. */
const UNDER_TEST = { NODE_ENV: 'test' } as const;

let settled = false;

/** Makes `process.env` the platform's names plus `settings` and nothing else; call it before anything reads a setting. */
export function useOnlyTheseSettings(settings: Readonly<Record<string, string>>): void {
  for (const name of Object.keys(process.env)) {
    if (!isPlatform(name)) delete process.env[name];
  }
  Object.assign(process.env, UNDER_TEST, settings);
  settled = true;
}

/** A fresh directory to import the entry point from: links to the compiled contracts and the migrations, and nothing else. */
export const aDirectoryToImportFrom = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'server-under-test-'));
  mkdirSync(join(dir, 'contracts'));
  for (const built of ['managed', 'managed-vault']) {
    const there = join(CHECKOUT, 'contracts', built);
    if (existsSync(there)) symlinkSync(there, join(dir, 'contracts', built), 'dir');
  }
  mkdirSync(join(dir, 'db'));
  symlinkSync(join(CHECKOUT, 'db', 'migrations'), join(dir, 'db', 'migrations'), 'dir');
  return dir;
};

/**
 * Imports the entry point from `aDirectoryToImportFrom`, then puts the working directory back.
 * @throws when the settings were not settled first, since the import would read whatever the environment held.
 */
export async function importTheServer(): Promise<typeof TheServer> {
  if (!settled) {
    throw new Error(
      'the server was imported before its settings were: call useOnlyTheseSettings with every ' +
        'setting this file relies on first, so nothing it sees comes from the shell, the working ' +
        "tree's .env or another module."
    );
  }
  const here = process.cwd();
  process.chdir(aDirectoryToImportFrom());
  try {
    return await import('../server/index.js');
  } finally {
    process.chdir(here);
  }
}
