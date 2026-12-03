/**
 * The web console sink's own report, grepped: the real service is spawned, the route is posted what an error message
 * carries, and the file that comes out holds none of the secrets nor anything shaped like one.
 */
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { theNetwork } from '../midnight/network.js';
import { aDatabaseForTheWholeFile } from '../testing/fresh-store.js';
import { deploymentRecordPath, storeDir } from '../wiring/deployment.js';
import {
  aProjectTokenSettingForTheNetwork,
  startInItsOwnGroup,
  stopEverythingStarted,
  stopTheWholeGroup
} from './a-started-server.test-support.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const TSX = join(REPO, 'node_modules', '.bin', 'tsx');
const ENTRY = join(REPO, 'src', 'server', 'index.ts');
/** The address of the database the service is given: this file's own, from the test server, every migration applied. */
const database = (await aDatabaseForTheWholeFile()).url;

/* ------------------------------------------------------- the secrets put in */

/** Real shapes an error message carries: the seed line quoted from a real report, the address a funded deploy wallet's. */
const PLANTED = {
  seedHex: '39aebaeb0a2f4c1d8e7b6a5940312233445566778899aabbccddeeff00112233',
  phrase:
    'abandon ability able about above absent absorb abstract absurd abuse ' +
    'access accident account accuse achieve acid',
  address: 'mn_addr_stagenet1ku4g25nwe6reyqqpqxk9lz7ryd0d7lz9wq2mm4ku8x0k',
  bearer: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJrYyJ9.Zm9vYmFyYmF6cXV1eGZvb2Jhcg',
  password: 'correct-horse-battery-staple',
  authKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
};

/** What the page would post, with each of the above buried in it somewhere. */
const HOSTILE = [
  { level: 'console.error', message: `INFO (18260): Your wallet seed is: ${PLANTED.seedHex}` },
  { level: 'error', message: `restore failed for: ${PLANTED.phrase}` },
  { level: 'rejection', message: `no funds at ${PLANTED.address}` },
  { level: 'fetch', message: `401 /api/me — Authorization: Bearer ${PLANTED.bearer}` },
  {
    level: 'console.error',
    message: `sign-in rejected {"email":"a@b.c","password":"${PLANTED.password}"}`
  },
  {
    level: 'error',
    message: 'PUT /api/me/keys failed',
    stack: `Error: stale\n    at seal (/packages/web-shared/src/keyring.ts:434:9)\n    authKey=${PLANTED.authKey}`
  }
];

/* ------------------------------------------------- an independent detector */

/** Written here, not imported: a search with the redactor's own patterns would pass by construction. */
const SHAPES: readonly (readonly [string, RegExp])[] = [
  ['thirty-two hex characters or more', /[0-9a-fA-F]{32,}/],
  ['twelve or more lowercase words in a row', /(?:\b[a-z]{3,8} ){11,}[a-z]{3,8}\b/],
  ['a Midnight bech32 string', /mn_[a-z0-9_-]*1[a-z0-9]{16,}/i],
  ['a long unbroken token', /[A-Za-z0-9+_=-]{40,}/]
];

/* ------------------------------------------------------------- the process */

const children: ChildProcess[] = [];
/* The service runs under tsx as a process of its own: each case stops the whole group and checks nothing is left. */
afterEach(async () => {
  const left: number[] = [];
  for (const c of children.splice(0)) left.push(...(await stopTheWholeGroup(c)));
  /* And anything started that the list above did not name. */
  left.push(...(await stopEverythingStarted()));
  expect(left, `still running after this case was stopped: ${left.join(', ')}`).toEqual([]);
}, 30_000);

/* A port below the system's ephemeral range, since the child binds it later and every other server asks for port 0. */
const BELOW_THE_EPHEMERAL_RANGE = { from: 20_000, to: 32_000 };
const isFree = async (port: number): Promise<boolean> =>
  await new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
const freePort = async (): Promise<number> => {
  const { from, to } = BELOW_THE_EPHEMERAL_RANGE;
  const start = from + Math.floor(Math.random() * (to - from));
  for (let i = 0; i < to - from; i += 1) {
    const port = from + ((start - from + i) % (to - from));
    if (await isFree(port)) return port;
  }
  throw new Error(`no free port on 127.0.0.1 between ${from} and ${to}`);
};

type Running = { port: number; report: string; out: string };

/** Starts the service in its own directory and waits for the listening banner. */
const start = async (overrides: Record<string, string>): Promise<Running> => {
  const dir = mkdtempSync(join(tmpdir(), 'mn-sink-'));
  writeFileSync(join(dir, '.env'), `DATABASE_URL=${database}\n`);
  /* The folder of migrations is read from the directory the service is started in, which is this one. */
  mkdirSync(join(dir, 'db'));
  symlinkSync(join(REPO, 'db', 'migrations'), join(dir, 'db', 'migrations'));
  /* The entry point starts only with a deployment: a contract address and a proof server at a closed loopback port. */
  const network = theNetwork({});
  mkdirSync(storeDir(dir, network), { recursive: true });
  writeFileSync(deploymentRecordPath(dir, network), JSON.stringify({ network, contractAddress: '0200aabb' }));
  const port = await freePort();
  const report = join(dir, 'web-console-report');

  const child = startInItsOwnGroup(TSX, [ENTRY], {
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'development',
      PORT: String(port),
      WEB_CONSOLE_LOG: report,
      // not-a-secret: a port nothing listens on. Required with no default.
      MIDNIGHT_PROVER_URL: 'http://127.0.0.1:1',
      ...(await aProjectTokenSettingForTheNetwork()),
      ...overrides
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  children.push(child);

  const out = await new Promise<string>((resolve) => {
    let seen = '';
    let done = false;
    const timer = setTimeout(finish, 25_000);
    function finish(): void {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(seen);
      }
    }
    const read = (b: Buffer) => {
      seen += b.toString();
      if (seen.includes(`api        http://localhost:${port}`)) finish();
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', finish);
  });

  return { port, report, out };
};

const post = (port: number, body: unknown) =>
  fetch(`http://127.0.0.1:${port}/api/dev/web-console`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

/* ------------------------------------------------------------------ the cases */

describe('the report the browser error sink writes', () => {
  it(
    'THE ONE THIS FILE IS FOR: it walks its own report and finds no seed, key or token',
    { timeout: 60_000 },
    async () => {
      const run = await start({ ALLOW_WEB_CONSOLE_SINK: '1' });
      expect(run.out, run.out).toContain('ALLOW_WEB_CONSOLE_SINK=1');

      const res = await post(run.port, {
        page: `http://localhost:5173/?token=${PLANTED.bearer}`,
        entries: HOSTILE
      });
      expect(res.status).toBe(204);
      expect(existsSync(run.report), 'the report was never written').toBe(true);

      const written = readFileSync(run.report, 'utf8');

      // 1. Nothing that was put in survived, by name.
      for (const [what, secret] of Object.entries(PLANTED)) {
        expect(written, `the report still contains the ${what} put in`).not.toContain(secret);
      }

      // 2. And nothing merely SHAPED like a secret is in it either — which is
      //    the half that catches a secret nobody thought to plant.
      for (const [what, shape] of SHAPES) {
        const hit = shape.exec(written);
        expect(hit?.[0], `the report contains ${what}: ${hit?.[0]}`).toBeUndefined();
      }
    }
  );

  it('and it still says what the browser said, and which page said it', { timeout: 60_000 }, async () => {
    // The other half of the same claim. Without this, the case above passes
    // for a report that is empty, and an empty report is not a redacted one.
    const run = await start({ ALLOW_WEB_CONSOLE_SINK: '1' });
    await post(run.port, {
      page: 'http://localhost:5173/',
      entries: [
        { level: 'console.error', message: 'Warning: Each child in a list needs a key' },
        { level: 'error', message: 'TypeError: t is not a function', stack: 'at App (App.tsx:12:5)' }
      ]
    });
    const written = readFileSync(run.report, 'utf8');
    expect(written).toContain('http://localhost:5173/');
    expect(written).toContain('console.error');
    expect(written).toContain('Warning: Each child in a list needs a key');
    expect(written).toContain('TypeError: t is not a function');
    expect(written).toContain('App.tsx:12:5');
    // A timestamp, in the shape everything else in this project writes.
    expect(written).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it(
    'THE ONE THAT KEEPS IT OUT OF A DEPLOYMENT: without the relaxation the route is not there',
    { timeout: 60_000 },
    async () => {
      // 404 and not 403, deliberately: a refusal would confirm the route exists.
      const run = await start({});
      expect(run.out, run.out).not.toContain('ALLOW_WEB_CONSOLE_SINK=1');
      const res = await post(run.port, { page: 'http://localhost:5173/', entries: HOSTILE });
      expect(res.status).toBe(404);
      expect(existsSync(run.report), 'a report was written by a service that has no sink').toBe(false);
    }
  );

  it('a post with nothing in it writes nothing at all', { timeout: 60_000 }, async () => {
    const run = await start({ ALLOW_WEB_CONSOLE_SINK: '1' });
    const res = await post(run.port, { page: 'http://localhost:5173/', entries: [] });
    expect(res.status).toBe(204);
    expect(existsSync(run.report)).toBe(false);
  });
});
