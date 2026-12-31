import { describe, expect, it } from 'vitest';

import { type BuiltFile, firstDownloadOf, isWorkers, overBudget } from './first-download-budget.js';

/* What a browser loads before any page is opened, counted and held to its limits on a build made by hand. */
const chunk = (
  fileName: string,
  bytes: number,
  imports: string[] = [],
  over: { isEntry?: boolean; css?: string[] } = {}
): BuiltFile => ({
  type: 'chunk',
  fileName,
  code: 'x'.repeat(bytes),
  isEntry: over.isEntry ?? false,
  imports,
  viteMetadata: { importedCss: new Set(over.css ?? []) }
});
const asset = (fileName: string, bytes: number): BuiltFile => ({
  type: 'asset',
  fileName,
  source: new Uint8Array(bytes)
});
const BUNDLE: Record<string, BuiltFile> = Object.fromEntries(
  [
    chunk('index.js', 100, ['shared.js'], { isEntry: true, css: ['index.css'] }),
    chunk('shared.js', 40, ['deep.js']),
    chunk('deep.js', 5),
    /* Loaded when a page is opened: the entry imports it by import(), so it is in no list of static imports. */
    chunk('home.js', 70, ['shared.js'], { css: ['home.css'] }),
    asset('index.css', 30),
    asset('home.css', 9),
    asset('inter.woff2', 900),
    asset('index.html', 1)
  ].map((f) => [f.fileName, f])
);

describe('the first download', () => {
  /* RED WHEN: the entry, a script it imports without waiting (however deep) or their stylesheet is left out; or a page loaded
   * when it is opened, its stylesheet or a font is counted. */
  it('is the entry, what it imports without waiting, and their stylesheets', () => {
    expect(firstDownloadOf(BUNDLE)).toEqual({ files: ['deep.js', 'index.css', 'index.js', 'shared.js'], bytes: 175 });
  });

  /* RED WHEN: a first download over its budget, or any file over the bundler's warning, is let through; or a font is held to the file limit. */
  it("stops the build over its budget, or with a file over the bundler's warning", () => {
    expect(overBudget(BUNDLE, { budget: 175, fileLimit: 100 })).toEqual([]);
    expect(overBudget(BUNDLE, { budget: 174, fileLimit: 100 })).toEqual([
      'the first download is 175 bytes, over its budget of 174: deep.js, index.css, index.js, shared.js'
    ]);
    expect(overBudget(BUNDLE, { budget: 175, fileLimit: 99 })).toEqual([
      'index.js is 100 bytes, over the limit of 99 for one file'
    ]);
    expect(overBudget({ ...BUNDLE, 'page.js': chunk('page.js', 101) }, { budget: 175, fileLimit: 100 })).toEqual([
      'page.js is 101 bytes, over the limit of 100 for one file'
    ]);
  });

  /* RED WHEN: a worker's script or WebAssembly, loaded when it starts, is held to the file limit and stops the build; or a page's
   * script, a stylesheet or a picture is let past the limit as if it were a worker's. */
  it("holds a worker's files to no file limit, and nothing else", () => {
    const worker = {
      'w.js': asset('assets/vault-worker-entry-x.js', 101),
      'w.wasm': asset('assets/ledger-x.wasm', 101),
      'w.mjs': asset('assets/y.mjs', 101)
    };
    expect(Object.values(worker).map(isWorkers)).toEqual([true, true, true]);
    expect(overBudget({ ...BUNDLE, ...worker }, { budget: 175, fileLimit: 100 })).toEqual([]);
    expect([chunk('page.js', 1), asset('x.css', 1), asset('x.png', 1), asset('x.svg', 1)].map(isWorkers)).toEqual([
      false,
      false,
      false,
      false
    ]);
    expect(overBudget({ ...BUNDLE, 'x.css': asset('x.css', 101) }, { budget: 175, fileLimit: 100 })).toEqual([
      'x.css is 101 bytes, over the limit of 100 for one file'
    ]);
  });

  /* RED WHEN: a package that belongs in a worker comes with the page, by itself or under a script the entry imports, and the build goes on; or one that a page loads when it is opened stops it. */
  it('stops the build when it holds a package kept out of it', () => {
    const holding = (fileName: string, ...moduleIds: string[]) => ({
      ...BUNDLE,
      [fileName]: { ...BUNDLE[fileName]!, moduleIds }
    });
    const limits = { budget: 175, keptOut: ['@midnightntwrk/ledger-v9', '@midnightntwrk/wallet-sdk-facade'] };
    const ledger = '/repo/node_modules/@midnightntwrk/ledger-v9/snippets/index.js';
    const wallet = '/repo/node_modules/@midnightntwrk/wallet-sdk-facade/dist/index.js';
    const says = (name: string) =>
      `the first download holds ${name}, which is loaded in a worker or when it is asked for`;
    expect(overBudget(holding('deep.js', '/repo/src/a.ts', ledger), limits)).toEqual([
      says('@midnightntwrk/ledger-v9')
    ]);
    expect(overBudget(holding('index.js', wallet), limits)).toEqual([says('@midnightntwrk/wallet-sdk-facade')]);
    expect(overBudget(holding('home.js', ledger, wallet), limits)).toEqual([]);
    expect(overBudget(holding('index.js', '/repo/node_modules/@midnightntwrk/ledger-v9-types/a.js'), limits)).toEqual(
      []
    );
  });
});
