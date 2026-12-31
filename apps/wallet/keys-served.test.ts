// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createServer, loadConfigFromFile, preview } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { keysServed } from './keys-served.js';

/* The proving keys as both of the wallet's servers answer them, asked over a real connection from a folder made here. */

let home = '';
const servers: { close(): Promise<unknown> }[] = [];
const ports: Record<string, number> = {};
const portOf = (server: { address(): unknown } | null): number => {
  const at = server?.address();
  if (typeof at !== 'object' || at === null || !('port' in at) || typeof at.port !== 'number')
    throw new Error('no port');
  return at.port;
};

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'keys-served-'));
  const keys = join(home, 'wallet', 'public', 'keys');
  mkdirSync(join(keys, 'vault', 'keys'), { recursive: true });
  symlinkSync(join(keys, 'round'), join(keys, 'round'));
  mkdirSync(join(home, 'dist'));
  writeFileSync(join(keys, 'vault', 'keys', 'pay.prover'), 'a proving key');
  writeFileSync(join(keys, '.hidden'), 'not for the browser');
  writeFileSync(join(home, 'wallet', 'secret.txt'), 'not for the browser');
  for (const at of ['wallet', 'dist']) writeFileSync(join(home, at, 'index.html'), '<!doctype html><p>the wallet</p>');
  const shared = {
    root: join(home, 'wallet'),
    configFile: false as const,
    publicDir: false as const,
    logLevel: 'silent' as const,
    plugins: [keysServed(keys)]
  };
  const dev = await createServer({ ...shared, server: { host: '127.0.0.1', port: 0, ws: false, watch: null } });
  await dev.listen();
  const built = await preview({
    ...shared,
    build: { outDir: join(home, 'dist') },
    preview: { host: '127.0.0.1', port: 0 }
  });
  servers.push(dev, built);
  ports['development'] = portOf(dev.httpServer);
  ports['built'] = portOf(built.httpServer);
});
afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
  rmSync(home, { recursive: true, force: true });
});

/** One ask with its path sent as written: a browser's own `fetch` would resolve the dots away. */
const ask = (server: string, path: string, method = 'GET', headers: Record<string, string> = {}) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port: ports[server], path, method, headers }, (answer) => {
      let body = '';
      answer.setEncoding('utf8');
      answer.on('data', (part: string) => (body += part));
      answer.on('end', () => resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body }));
    });
    sent.on('error', reject);
    sent.end();
  });
/** The headers that say what a file is and how long it may be kept. */
const saysOf = ({ headers }: { headers: Record<string, unknown> }) =>
  ['etag', 'cache-control', 'content-length', 'content-type', 'last-modified'].map((name) => headers[name]);

describe.each(['development', 'built'])("the wallet's proving keys, from the %s server", (server) => {
  const KEY = '/keys/vault/keys/pay.prover';

  it('answers a key whole, to be asked for again each time and sent only when it changed', async () => {
    const got = await ask(server, KEY);
    expect([got.status, got.body]).toEqual([200, 'a proving key']);
    /* RED WHEN: a browser may use a key it kept without asking, and proves with one the contract no longer takes. */
    expect(got.headers['cache-control']).toBe('no-cache');
    const tag = String(got.headers['etag']);
    expect(tag).toMatch(/^(W\/)?".+"$/u);
    const again = await ask(server, KEY, 'GET', { 'if-none-match': tag });
    /* RED WHEN: every payment downloads its keys again though none changed. */
    expect([again.status, again.body]).toEqual([304, '']);
  });

  it.each([
    ['a key that is not there', '/keys/vault/keys/none.prover'],
    ['a folder', '/keys/vault/keys'],
    ['the folder of the keys itself', '/keys/'],
    ['a name that cannot be read', '/keys/%E0%A4%A'],
    ['a name no disk can hold', `/keys/${'x'.repeat(300)}`],
    ['a path that climbs out', '/keys/../../secret.txt'],
    ['a path that climbs out, written in code', '/keys/..%2f..%2fsecret.txt'],
    ['a hidden file that is there', '/keys/.hidden'],
    ['a file the disk fails to give', '/keys/round']
  ])('answers %s with a plain 404 that nothing keeps', async (_, path) => {
    for (const method of ['GET', 'HEAD']) {
      const got = await ask(server, path, method);
      /* RED WHEN: what is not there is told as refused or broken, or as the wallet's own page, and a payment goes on without its key; or a file outside the folder is given. */
      expect(got.status, `${method} ${path}`).toBe(404);
      expect(got.body).toBe(method === 'GET' ? 'This wallet has no such key.' : '');
      expect(String(got.headers['content-type'])).toMatch(/^text\/plain/u);
      /* RED WHEN: a browser remembers that a key is missing after it was put in place. */
      expect(got.headers['cache-control']).toBe('no-store');
    }
  });

  it.each([KEY, '/keys/none'])('answers HEAD for %s as it answers GET, without the file', async (path) => {
    const [got, head] = [await ask(server, path), await ask(server, path, 'HEAD')];
    /* RED WHEN: the look before a charge is told other than the download after it would be. */
    expect(head.status).toBe(got.status);
    expect(saysOf(head)).toEqual(saysOf(got));
    expect(head.body).toBe('');
  });

  it('answers nothing but the keys', async () => {
    const page = await ask(server, '/', 'GET', { accept: 'text/html' });
    expect(page.status).toBe(200);
    expect(page.body).toContain('the wallet');
  });
});

describe("the wallet's build", () => {
  it('has the servers answer the keys, and copies none of them', { timeout: 60_000 }, async () => {
    const file = fileURLToPath(new URL('./vite.config.ts', import.meta.url));
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, file, undefined, 'silent');
    /* RED WHEN: every build copies 1.5 GB of keys, or the built wallet is served without them. */
    expect(loaded!.config.publicDir).toBe(false);
    const names = (loaded!.config.plugins ?? []).flat().map((p) => (p instanceof Object && 'name' in p ? p.name : ''));
    expect(names).toContain('keys-served');
    /* RED WHEN: the wallet's first download may grow past its budget with nobody told. */
    expect(names).toContain('first-download-budget');
  });
});
