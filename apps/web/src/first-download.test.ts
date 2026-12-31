import { fileURLToPath } from 'node:url';

import { type BuiltFile, firstDownloadOf, isWorkers, overBudget } from 'vaults-web-shared/first-download-budget';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

import config, { FIRST_DOWNLOAD_BUDGET, WORKERS } from '../vite.config.js';

/* What a browser loads before any page is opened, held to a number that can only fall. */
const CONFIG = fileURLToPath(new URL('../vite.config.ts', import.meta.url));

/** Every file of the application as it is built to be served: the test runner's own setting builds React's development copy. */
async function applicationBuilt(): Promise<BuiltFile[]> {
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

describe('the first download', () => {
  /* RED WHEN: the application's build does not carry the budget. */
  it("is held by the application's build", () => {
    const names = (config.plugins ?? []).flat().map((p) => (p instanceof Object && 'name' in p ? p.name : ''));
    expect(names).toContain('first-download-budget');
  });

  /* RED WHEN: the first download grows past its budget, a file reaches the bundler's warning, or the download falls by a
   * kilobyte and the budget is not lowered with it. */
  it('is within a kilobyte under its budget, as the application is built', async () => {
    const outputs = await applicationBuilt();
    const bundle = Object.fromEntries(outputs.map((f) => [f.fileName, f]));
    const first = firstDownloadOf(bundle);
    expect(first.files.some((f) => /^assets\/index-.*\.js$/.test(f))).toBe(true);
    expect(first.files.some((f) => /\.css$/.test(f))).toBe(true);
    expect(overBudget(bundle, { budget: FIRST_DOWNLOAD_BUDGET, fileLimit: 500_000 })).toEqual([]);
    expect(FIRST_DOWNLOAD_BUDGET - first.bytes).toBeLessThan(1000);
    /* RED WHEN: a worker the build names is not built, or a worker's file is in the first download. */
    const workers = outputs.filter(isWorkers).map((f) => f.fileName);
    for (const entry of Object.keys(WORKERS)) {
      const name = entry.split('/').pop()!.replace(/\.ts$/, '');
      expect(
        workers.some((w) => w.startsWith(`assets/${name}-`)),
        entry
      ).toBe(true);
    }
    expect(first.files.filter((f) => workers.includes(f))).toEqual([]);
  }, 60_000);
});
