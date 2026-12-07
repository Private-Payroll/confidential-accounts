/** The web application's build: Tailwind and the first-download budget for the page, WebAssembly alone for the workers. */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import wasm from 'vite-plugin-wasm';

import { framingHeadersFor } from '../../packages/identity/src/profile/origin.js';
import { SERVICE_PROXY } from '../../scripts/serve-rules.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/*
 * The most bytes the first download may be: the entry's script, what it imports without waiting, and their
 * stylesheets, fonts excluded. The first-download test holds it within a kilobyte, so lower it when the download falls.
 */
export const FIRST_DOWNLOAD_BUDGET = 705_310;

/**
 * The workers this application starts, by entry path, each with why: loaded when it starts, outside the first
 * download; the ledger and prover they carry exceed the bundler's file warning, so they are held to no file limit.
 */
export const WORKERS: Readonly<Record<string, string>> = {
  '../../packages/web-shared/src/vault-worker-entry.ts':
    "builds and proves a vault's transactions, with the ledger and the prover, which are WebAssembly",
  '../../packages/web-shared/src/vault-proof-worker-entry.ts':
    'proves one part of a private deposit beside the others, started by the vault worker and never by the page; carries the prover, which is WebAssembly'
};

/**
 * Packages whose loader starts its WebAssembly as the file is read; dependency pre-bundling rewrites
 * that loader and the worker then fails, so they are excluded from it.
 */
export const WASM_PACKAGES = [
  '@midnightntwrk/zkir-v3',
  '@midnightntwrk/zkir-v2',
  '@midnightntwrk/ledger-v9',
  '@midnightntwrk/onchain-runtime-v4'
] as const;

/**
 * Where a package really is: the nearest modules folder above this one that holds it, with any link followed, so
 * that a modules folder shared or hoisted from elsewhere is listed by the place the files are served from.
 */
function packageFolder(name: string): string {
  for (let dir = ROOT; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir)
      throw new Error(
        `${name} is not installed, so the development server cannot be allowed to serve its WebAssembly. Install the packages.`
      );
  }
}

/*
 * Folders the development server may serve by path: each worker's entry folder, the WebAssembly packages,
 * and the font package, which sits above this folder.
 */
export const SERVED_FROM = [
  ROOT.replace(/\/$/, ''),
  ...new Set(Object.keys(WORKERS).map((entry) => dirname(fileURLToPath(new URL(entry, import.meta.url))))),
  fileURLToPath(new URL('../../node_modules/@fontsource-variable/inter', import.meta.url)),
  ...WASM_PACKAGES.map(packageFolder)
];

/*
 * Names the development server refuses as files and as folders, beyond its own list: secrets and
 * what is private to a machine (seeds, key backups, wallet state, logs, the local chain database).
 */
export const REFUSED_NAMES = [
  '.env',
  '.env.*',
  '*.seed',
  '.keys-backup',
  '.midnight',
  'logs',
  'SAFE',
  '.data',
  '.wallet-state',
  '.pre-reset-*',
  'midnight-level-db',
  'db',
  '.git'
];
export const REFUSED = ['**/*.{crt,pem}', ...REFUSED_NAMES.flatMap((name) => [`**/${name}`, `**/${name}/**`])];

/** One file of a build's output, as the bundler hands it to a plugin: a script, with what it imports, or anything else. */
export type BuiltFile =
  | {
      type: 'chunk';
      fileName: string;
      code: string;
      isEntry: boolean;
      imports: readonly string[];
      viteMetadata?: { importedCss?: ReadonlySet<string> };
    }
  | { type: 'asset'; fileName: string; source: string | Uint8Array };

const bytesOf = (f: BuiltFile): number =>
  f.type === 'chunk'
    ? Buffer.byteLength(f.code)
    : typeof f.source === 'string'
      ? Buffer.byteLength(f.source)
      : f.source.length;

/** The files of the first download, and their size in bytes. */
export function firstDownloadOf(bundle: Readonly<Record<string, BuiltFile>>): { files: string[]; bytes: number } {
  const files = new Set<string>();
  const take = (name: string): void => {
    const f = bundle[name];
    if (f === undefined || files.has(name)) return;
    files.add(name);
    if (f.type !== 'chunk') return;
    for (const css of f.viteMetadata?.importedCss ?? []) take(css);
    for (const i of f.imports) take(i);
  };
  for (const f of Object.values(bundle)) if (f.type === 'chunk' && f.isEntry) take(f.fileName);
  return { files: [...files].sort(), bytes: [...files].reduce((n, name) => n + bytesOf(bundle[name]!), 0) };
}

/**
 * Whether a build file is a worker's script or WebAssembly, which the bundler hands over as an asset
 * and which loads only when the worker starts.
 */
export const isWorkers = (f: BuiltFile): boolean => f.type === 'asset' && /\.(m?js|wasm)$/.test(f.fileName);

/** What stops the build: the first download over `budget`, and each file of the build over `fileLimit`, each in bytes; a font and a worker's files are held to no file limit. */
export function overBudget(bundle: Readonly<Record<string, BuiltFile>>, budget: number, fileLimit: number): string[] {
  const over: string[] = [];
  const first = firstDownloadOf(bundle);
  if (first.bytes > budget)
    over.push(`the first download is ${first.bytes} bytes, over its budget of ${budget}: ${first.files.join(', ')}`);
  for (const f of Object.values(bundle))
    if (bytesOf(f) > fileLimit && !/\.woff2?$/.test(f.fileName) && !isWorkers(f))
      over.push(`${f.fileName} is ${bytesOf(f)} bytes, over the bundler's warning at ${fileLimit}`);
  return over;
}

/** The plugin that stops a build over the budget. The file limit is the bundler's own warning, read from the config. */
export function firstDownloadBudget(budget = FIRST_DOWNLOAD_BUDGET): Plugin {
  let fileLimit = 0;
  return {
    name: 'first-download-budget',
    apply: 'build',
    configResolved(c) {
      fileLimit = c.build.chunkSizeWarningLimit * 1000;
    },
    generateBundle(_options, bundle) {
      const over = overBudget(bundle, budget, fileLimit);
      if (over.length > 0) this.error(over.join('\n'));
    }
  };
}

export default defineConfig({
  root: ROOT,
  plugins: [tailwindcss(), firstDownloadBudget()],
  /*
   * The server does not follow `new Worker(new URL(...))`, so a dependency only a worker imports
   * would be found late and reload the page; listing entries replaces the default, so the page is named too.
   */
  optimizeDeps: { entries: ['index.html', ...Object.keys(WORKERS)], exclude: [...WASM_PACKAGES] },
  /* A worker renders nothing, so it takes neither Tailwind nor the budget. */
  worker: { format: 'es', plugins: () => [wasm()] },
  /*
   * No page may frame this application: it frames the wallet, and a stranger's page
   * framing it would sit around both.
   */
  server: {
    host: 'localhost',
    /*
     * A reload on file change would lose a company's progress, which the page holds only
     * in memory; the person reloads by hand.
     */
    hmr: false,
    fs: { allow: SERVED_FROM, deny: REFUSED },
    /* The service is reached through this origin, so its sign-in cookie and the wallet's framing see one address. */
    proxy: { ...SERVICE_PROXY },
    headers: { ...framingHeadersFor(null) }
  },
  preview: { headers: { ...framingHeadersFor(null) } },
  build: { outDir: '../../dist/apps-web', emptyOutDir: true }
});
