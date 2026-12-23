#!/usr/bin/env node
/** Builds the package it is run in, by its tsconfig.build.json, and leaves in `lib/` only what that build wrote, so a module
 * renamed or deleted cannot go on loading by name. A build that fails leaves `lib/` as it was. */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { join, sep } from 'node:path';

const EMITTED = 'TSFILE: ';
const { error, status, stdout } = spawnSync(
  'tsc',
  ['-p', 'tsconfig.build.json', '--noEmitOnError', '--listEmittedFiles'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
);
if (error)
  throw new Error('the TypeScript compiler did not start; run this through `npm run build`.', { cause: error });
const lines = stdout.split('\n').filter((line) => line !== '');
for (const line of lines) if (!line.startsWith(EMITTED)) console.error(line);
if (status !== 0) process.exit(status ?? 1);

const wrote = new Set(lines.filter((l) => l.startsWith(EMITTED)).map((l) => realpathSync(l.slice(EMITTED.length))));
const lib = existsSync('lib') ? realpathSync('lib') : null;
if (lib === null || ![...wrote].some((file) => file.startsWith(lib + sep))) {
  throw new Error(
    'the build wrote nothing into lib/, so lib/ was left as it was; tsconfig.build.json must build into it.'
  );
}
for (const entry of readdirSync(lib, { recursive: true, withFileTypes: true })) {
  const path = join(entry.parentPath, entry.name);
  if (entry.isFile() && !entry.name.startsWith('.') && !wrote.has(path)) unlinkSync(path);
}
