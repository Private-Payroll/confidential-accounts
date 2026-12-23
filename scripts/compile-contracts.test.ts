/** A quick compile leaves a build with keys as it is, and compiles one whose code has changed. */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COMPACT_LANGUAGE_VERSION, COMPACTC_REPORTS, installDir } from '../.github/checks/toolchain.mjs';

const ROOT = join(import.meta.dirname, '..');

/* A compiler that writes the files the scripts read: a module that pins a key only when it built one. */
const COMPILER = `#!/usr/bin/env bash
if [ "$1" = --version ]; then echo "${COMPACTC_REPORTS}"; exit 0; fi
if [ "$1" = --language-version ]; then echo "${COMPACT_LANGUAGE_VERSION}"; exit 0; fi
pins="'put': 'ab'"
if [ "$1" = --skip-zk ]; then pins=""; shift; fi
mkdir -p "$2/contract" "$2/compiler"
echo "export const expectedVk = {$pins};" > "$2/contract/index.js"
printf '{"version":3,"sources":["../../src/PrivateRegistry.compact"],"mappings":""}' > "$2/contract/index.js.map"
echo '{"contract":{}}' > "$2/compiler/contract-manifest.json"
if [ -n "$pins" ]; then mkdir -p "$2/keys"; echo key > "$2/keys/put.prover"; echo key > "$2/keys/put.verifier"; fi
`;

let root = '';
const source = () => join(root, 'contracts/src/PrivateRegistry.compact');
const keys = (file = '') => join(root, 'contracts/managed-registry/keys', file);
const module = () => join(root, 'contracts/managed-registry/contract/index.js');
const built = () => readFileSync(module(), 'utf8');

const compile = (...args: string[]) => {
  const run = spawnSync('bash', [join(root, 'scripts/compile-contracts.sh'), ...args, 'registry'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: root, COMPACT_HOME: root }
  });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout;
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'compile-contracts-'));
  for (const path of [
    'scripts/compile-contracts.sh',
    'scripts/find-compactc.sh',
    'scripts/contract-version.mjs',
    'scripts/contract-source-map.mjs',
    '.github/checks/toolchain.mjs',
    'contracts/contract-sources.mjs',
    'contracts/contract-table.json',
    'contracts/package.json',
    'contracts/src'
  ]) {
    cpSync(join(ROOT, path), join(root, path), { recursive: true });
  }
  mkdirSync(join(root, 'node_modules'));
  for (const name of ['source-map-js', '@midnightntwrk']) {
    symlinkSync(join(ROOT, 'node_modules', name), join(root, 'node_modules', name));
  }
  symlinkSync(join(root, 'contracts'), join(root, 'node_modules/vaults-contracts'));
  writeFileSync(join(root, 'compactc'), COMPILER);
  chmodSync(join(root, 'compactc'), 0o755);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('a quick compile over a build with keys', () => {
  it('keeps the module that pins them, and marks it as new as the source', () => {
    compile('--full');
    appendFileSync(source(), '\n// a comment changes no code\n');
    const said = compile();
    /* RED WHEN: a quick compile writes a module that pins no key over one whose keys are on disk. */
    expect(built()).toContain("'put': 'ab'");
    expect(said).toContain('kept');
    /* RED WHEN: the kept module is older than its source, which the suite refuses as stale. */
    expect(statSync(module()).mtimeMs).toBeGreaterThanOrEqual(statSync(source()).mtimeMs);
  });

  it('sets aside a build with a key missing, never keeping it as whole', () => {
    compile('--full');
    renameSync(keys('put.prover'), join(root, 'put.prover.aside'));
    const said = compile();
    /* RED WHEN: a build cut off part way through its keys is read as whole and left in place. */
    expect(said).toContain('set aside');
    expect(built()).toContain('expectedVk = {};');
    expect(existsSync(keys())).toBe(false);
  });

  it('compiles when the code has changed', () => {
    compile('--full');
    appendFileSync(source(), '\nexport circuit added(): [] {}\n');
    compile();
    /* RED WHEN: a module built from other code is kept, or keys stay beside a module that pins none. */
    expect(built()).toContain('expectedVk = {};');
    expect(existsSync(keys())).toBe(false);
  });
});

describe('the compiler that is found', () => {
  it('is the pinned release, with a newer one installed beside it', () => {
    const home = join(root, 'home');
    const place = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'compactc'), COMPILER, { mode: 0o755 });
      return join(dir, 'compactc');
    };
    const pinned = place(installDir(home, process.platform, process.arch));
    place(join(home, '.compact/versions', [999, 0, 0].join('.'), 'any'));
    const found = spawnSync('bash', [join(root, 'scripts/find-compactc.sh')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home }
    });
    /* RED WHEN: the newest installed compiler is taken over the pinned one, which the compile then refuses. */
    expect(found.stdout.trim()).toBe(pinned);
  });
});
