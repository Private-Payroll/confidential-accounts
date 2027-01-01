import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { REFUSED } from 'vaults-web-shared/dev-server-files';
import { type BuiltFile, firstDownloadOf, overBudget } from 'vaults-web-shared/first-download-budget';
import { build } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import config, { FIRST_DOWNLOAD_BUDGET, KEPT_OUT, SERVED_FROM, serveList } from '../vite.config.js';

/** How the page is served and built: who may frame it, what it tells of itself, and what a browser loads first. */

const CONFIG = fileURLToPath(new URL('../vite.config.ts', import.meta.url));
const LIST = new URL('../../../packages/core/src/core/converter-tokens.preprod.json', import.meta.url);

/** Every file of the page as it is built to be served. */
async function pageBuilt(): Promise<(BuiltFile & { source?: unknown })[]> {
  const was = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const out = await build({
    configFile: CONFIG,
    mode: 'production',
    logLevel: 'silent',
    build: { write: false }
  }).finally(() => {
    process.env.NODE_ENV = was;
  });
  return [out].flat().flatMap((built) => ('output' in built ? built.output : []));
}

describe('the page, served or previewed', () => {
  /* RED WHEN: a stranger's page may frame this one, which frames the wallet. */
  it('is framed by nobody', () => {
    for (const headers of [config.server?.headers, config.preview?.headers])
      expect(headers).toMatchObject({ 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' });
  });

  /* RED WHEN: the wallet is told nothing of which page asked, and takes it for another; or is told more than its origin. */
  it('tells the wallet its origin and nothing else of its address', () => {
    for (const headers of [config.server?.headers, config.preview?.headers])
      expect(headers).toMatchObject({ 'Referrer-Policy': 'origin' });
  });

  /* RED WHEN: the development server may serve a file that holds a secret. */
  it('refuses the names every page here refuses, and serves by path only what the page is made of', () => {
    expect(config.server?.fs?.deny).toBe(REFUSED);
    expect(config.server?.fs?.allow).toBe(SERVED_FROM);
  });
});

describe('the list, in development', () => {
  /* RED WHEN: the development server serves another list than the one that is built. */
  it('is the one list file', () => {
    let served = '';
    let at = '';
    serveList({
      use: (path, handle) => {
        at = path;
        handle(null, { setHeader: () => undefined, end: (body) => void (served = String(body)) });
      }
    });
    expect([at, served]).toEqual(['/tokens/preprod.json', readFileSync(LIST, 'utf8')]);
  });
});

describe('a build where money is real', () => {
  /* RED WHEN: the page's own build offers Lace there, or serves the test list. */
  it('offers no Lace and names no list', async () => {
    vi.resetModules();
    vi.doMock('midnight-identity/network', async (original) => ({
      ...(await original<object>()),
      NETWORK: 'mainnet'
    }));
    const real = (await import('../vite.config.js')).default;
    vi.doUnmock('midnight-identity/network');
    expect(real.define?.['__LACE_OFFERED__']).toBe('false');
    expect(JSON.parse(String(real.define?.['__SHOWN_NETWORK__']))).toMatchObject({ test: false, listPath: null });
  });
});

describe('the page, built', () => {
  /* RED WHEN: the first download grows past its budget or falls by a kilobyte and the budget is not lowered, the list is
   * not served as it is kept, or what only a payment needs is loaded before one. */
  it('is within a kilobyte under its budget, and serves the one token list', async () => {
    const outputs = await pageBuilt();
    const bundle = Object.fromEntries(outputs.map((f) => [f.fileName, f]));
    const first = firstDownloadOf(bundle);
    const limits = { budget: FIRST_DOWNLOAD_BUDGET, keptOut: KEPT_OUT, fileLimit: 500_000 };
    expect(overBudget(bundle, limits)).toEqual([]);
    expect(FIRST_DOWNLOAD_BUDGET - first.bytes).toBeLessThan(1000);
    expect(bundle['tokens/preprod.json']?.source).toBe(readFileSync(LIST, 'utf8'));
    /* Lace's own code is one of these files; `lace-here`, which only looks for the extension, is not it. */
    expect(first.files.filter((f) => /zkir|\.wasm$|\/lace-(?!here-)/.test(f))).toEqual([]);
  }, 120_000);
});
