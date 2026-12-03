/**
 * A server test sees only what its own file named, and only its own server answers it: held live with stray origins,
 * and by reading every test file for a bare port or a direct import of the entry point.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { bodyString } from './answer-body.js';
import { aDatabaseForTheWholeFile } from './fresh-store.js';
import { portOf } from './port-of.js';
import { importTheServer, LOOPBACK, useOnlyTheseSettings } from './server-under-test.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));

/* ------------------------------------------------------------ §1 stray settings */

const FROM_THE_ENVIRONMENT = 'https://stray-in-the-environment.example';
const FROM_A_DOTENV = 'https://stray-in-a-dotenv.example';

const started = process.cwd();
const running = mkdtempSync(join(tmpdir(), 'stray-dotenv-'));
writeFileSync(join(running, '.env'), `APP_ORIGIN=${FROM_A_DOTENV}\n`);
process.env.APP_ORIGIN = FROM_THE_ENVIRONMENT;
process.env.NODE_ENV = 'production';
process.chdir(running);

useOnlyTheseSettings({
  DATABASE_URL: (await aDatabaseForTheWholeFile()).url,
  SERVE: '0'
});

/* The ledger is a double, as in every file that drives the routes in process. */
const { SimulatedLedger, SimulatedProofSystem, SimulatedCommitments } = await import('../core/ledger.js');
const { handInWiring } = await import('../wiring/handed-in.js');
handInWiring({
  name: 'simulated',
  commitments: SimulatedCommitments,
  createLedger: () => new SimulatedLedger(SimulatedCommitments),
  createProofSystem: () => new SimulatedProofSystem()
});

const { app } = await importTheServer();
const afterImport = process.cwd();
process.chdir(started);

let server: Server;
let base: string;
beforeAll(async () => {
  server = await new Promise<Server>((resolveListening) => {
    const s = app.listen(0, LOOPBACK, () => resolveListening(s));
  });
  base = `http://${LOOPBACK}:${portOf(server)}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

describe('§1 - the server under test sees only the settings its file named', () => {
  it('A WALLET SIGN-IN IS REFUSED FOR WANT OF AN ORIGIN, THOUGH A STRAY ONE SAT IN THE ENVIRONMENT AND ANOTHER IN A .env', async () => {
    const r = await fetch(`${base}/api/auth/wallet/challenge`, { method: 'POST' });
    const body: unknown = await r.json();
    /* RED WHEN: a stray origin in the environment or the working directory's .env reaches the server. */
    expect(r.status, JSON.stringify(body)).toBe(503);
    expect(bodyString(body, 'error')).toMatch(
      /APP_ORIGIN must be the origin this deployment is served from, and it is not set\./u
    );
    expect(JSON.stringify(body)).not.toContain('stray');
  });

  it('AND A SHELL THAT SAYS production DOES NOT CHANGE WHAT THE ROUTES DO', () => {
    /* RED WHEN: useOnlyTheseSettings takes NODE_ENV from the environment it was started in, which the
     * web framework under the routes reads when the app is made. */
    expect(app.get('env')).toBe('test');
  });

  it('AND THE WORKING DIRECTORY IS PUT BACK AFTER THE IMPORT', () => {
    /* RED WHEN: importTheServer leaves the process in the empty directory it imported from. Both
     * sides resolved, because a temporary directory is reached through a link on macOS. */
    expect(realpathSync(afterImport)).toBe(realpathSync(running));
  });

  it('AN IMPORT BEFORE THE SETTINGS ARE SETTLED IS REFUSED, BY NAME', async () => {
    vi.resetModules();
    const fresh = await import('./server-under-test.js');
    /* RED WHEN: importTheServer stops refusing to run before useOnlyTheseSettings. */
    await expect(fresh.importTheServer()).rejects.toThrow(/imported before its settings were/u);
  });

  it('THE ADDRESS THE TEST DIALS IS ONE NO OTHER LISTENER CAN TAKE WHILE THE TEST HOLDS IT', async () => {
    const bound = server.address();
    if (bound === null || typeof bound === 'string') throw new Error('the server is not listening on a port');
    const { address, port } = bound;
    expect(address).toBe(LOOPBACK);
    const second = createServer();
    const outcome = await new Promise<string>((done) => {
      second.once('error', (e: NodeJS.ErrnoException) => done(String(e.code)));
      second.listen(port, LOOPBACK, () => {
        second.close();
        done('listening');
      });
    });
    /* RED WHEN: this file's server stops listening on loopback (on macOS, also when it listens on every address). */
    expect(outcome).toBe('EADDRINUSE');
  });

  const VERIFIER = join(REPO, 'contracts', 'managed-vault', 'keys', 'deposit.verifier');
  it('AND WHAT THE CHECKOUT HAS BUILT IS SERVED AS IT WOULD BE WITHOUT THIS HELPER: A COMPILED VERIFIER KEY, BYTE FOR BYTE', async () => {
    const r = await fetch(`${base}/artefacts/vault/keys/deposit.verifier`);
    const served = Buffer.from(await r.arrayBuffer());
    /* RED WHEN, with the vault's keys built: the server's directory has no links to the compiled contracts. */
    if (existsSync(VERIFIER)) {
      expect(r.status).toBe(200);
      expect(served.equals(readFileSync(VERIFIER))).toBe(true);
    } else {
      expect(r.status).toBe(404);
    }
  });
});

/* ------------------------------------------------------------ §2 walked */

/* Every test file the suite can collect, and every helper under a testing folder, where the next one would hide. */
const TREES = [
  'src',
  'scripts',
  join('contracts', 'test'),
  join('packages', 'identity', 'src'),
  join('packages', 'web-shared', 'src'),
  join('apps', 'wallet')
];
const SKIP = new Set(['node_modules', 'dist', 'public', 'managed', 'managed-vault']);
const scanned = (): string[] => {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.test\.tsx?$/u.test(name) || (p.includes(`${sep}testing${sep}`) && /\.tsx?$/u.test(name))) out.push(p);
    }
  };
  for (const t of TREES) {
    const root = join(REPO, t);
    if (existsSync(root)) walk(root);
  }
  return out;
};

/* A call to listen, spelled as a method or looked up by name, and what follows it up to the callback: it must name loopback. */
const LISTEN = /(?<!['"`][\w.]*)(?:\.listen|\[['"]listen['"]\])\(/gu;
const argumentsOf = (text: string, from: number): string => {
  const rest = text.slice(from, from + 200);
  const end = rest.search(/=>|\bfunction\b|;/u);
  return end === -1 ? rest : rest.slice(0, end);
};
const HELPER = join(REPO, 'src', 'testing', 'server-under-test.ts');
const ENTRY = join(REPO, 'src', 'server', 'index.ts');
/* Every way a module names another: `from`, a bare import, a dynamic import, and the runner's own. */
const SPECIFIERS = [
  /\bfrom\s+['"]([^'"]+)['"]/gu,
  /\bimport\s+['"]([^'"]+)['"]/gu,
  /\bimport\s*\(\s*['"`]([^'"`$]+)['"`]\s*\)/gu,
  /\bimportActual(?:<[^>]*>)?\(\s*['"`]([^'"`$]+)['"`]/gu
];
const isTheEntry = (file: string, spec: string): boolean => {
  if (!spec.startsWith('.')) return false;
  const target = resolve(dirname(file), spec);
  return [target, target.replace(/\.js$/u, '.ts'), `${target}.ts`, join(target, 'index.ts')].includes(ENTRY);
};

describe('§2 - every test file and test helper, read', () => {
  const files = scanned();

  it('EVERY TEST THAT SERVES OVER HTTP LISTENS ON THE ADDRESS IT DIALS, NEVER ON A PORT ALONE', () => {
    const offenders: string[] = [];
    const serving = new Set<string>();
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(LISTEN)) {
        serving.add(f);
        const args = argumentsOf(text, (m.index ?? 0) + m[0].length);
        if (!args.includes(`'${LOOPBACK}'`) && !/\bLOOPBACK\b/u.test(args)) {
          offenders.push(
            `${relative(REPO, f)}:${text.slice(0, m.index).split('\n').length} serves with (${args.trim()}`
          );
        }
      }
    }
    /* RED WHEN: a test file or test helper serves with a port alone, with no arguments, or with any
     * other call whose arguments do not name the loopback address. */
    expect(offenders, 'a test server listening on every address can be answered by another process').toEqual([]);
    /* RED WHEN: the walk stops finding the servers it is about - every file that starts the entry
     * point in process serves it, so each must be among the files seen serving. */
    const startsTheEntry = files.filter((f) => f !== HELPER && /\bimportTheServer\(\)/u.test(readFileSync(f, 'utf8')));
    expect(startsTheEntry.length).toBeGreaterThan(0);
    for (const f of startsTheEntry) expect([...serving], relative(REPO, f)).toContain(f);
  });

  it('NO TEST IMPORTS THE ENTRY POINT ITSELF: IT GOES THROUGH importTheServer, WHICH SETTLES FIRST', () => {
    const offenders: string[] = [];
    for (const f of files) {
      if (f === HELPER) continue;
      const text = readFileSync(f, 'utf8');
      for (const re of SPECIFIERS) {
        for (const m of text.matchAll(re)) {
          if (isTheEntry(f, m[1]!)) offenders.push(`${relative(REPO, f)}: ${m[1]}`);
        }
      }
    }
    /* RED WHEN: a test file imports the entry point directly, by any spelling, so its settings are the environment's. */
    expect(offenders).toEqual([]);
  });
});
