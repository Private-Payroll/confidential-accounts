/** The web application's build: Tailwind and the first-download budget for the page, WebAssembly alone for the workers. */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { packageFolder, REFUSED, REFUSED_NAMES } from 'vaults-web-shared/dev-server-files';
import { firstDownloadBudget } from 'vaults-web-shared/first-download-budget';
import { sharedPackageNotBuilt } from 'vaults-web-shared/shared-package-not-built';
import { defaultClientConditions, defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';

/* Asked for here and not at the top, where a library not built yet stops the configuration with no word on why. */
const { framingHeadersFor } = await import('midnight-identity/profile/origin').catch(sharedPackageNotBuilt);
const { ANSWERED_BY_THE_SERVICE, SERVICE_PORT } = await import('vaults-core/core/service-address.js').catch(
  sharedPackageNotBuilt
);

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/*
 * The most bytes the first download may be: the entry's script, what it imports without waiting, and their
 * stylesheets, fonts excluded. The first-download test holds it within a kilobyte, so lower it when the download falls.
 */
export const FIRST_DOWNLOAD_BUDGET = 694_000;

/**
 * The workers this application starts, by entry path, each with why: loaded when it starts, outside the first
 * download; the ledger they carry exceeds the bundler's file warning, so they are held to no file limit.
 */
export const WORKERS: Readonly<Record<string, string>> = {
  '../../packages/web-shared/src/vault-worker-entry.ts':
    "reads the company's account and vaults on the chain, with the ledger, which is WebAssembly"
};

/**
 * Packages whose loader starts its WebAssembly as the file is read; dependency pre-bundling rewrites
 * that loader and the worker then fails, so they are excluded from it.
 */
export const WASM_PACKAGES = ['@midnightntwrk/ledger-v9', '@midnightntwrk/onchain-runtime-v4'] as const;

/*
 * Folders the development server may serve by path: each worker's entry folder, the WebAssembly packages,
 * and the font package, which the interface kit declares.
 */
export const SERVED_FROM = [
  ROOT.replace(/\/$/, ''),
  ...new Set(Object.keys(WORKERS).map((entry) => dirname(fileURLToPath(new URL(entry, import.meta.url))))),
  packageFolder('@fontsource-variable/inter', packageFolder('vaults-ui', ROOT)),
  ...WASM_PACKAGES.map((name) => packageFolder(name, ROOT))
];

export { REFUSED_NAMES };

export default defineConfig({
  root: ROOT,
  plugins: [tailwindcss(), firstDownloadBudget({ budget: FIRST_DOWNLOAD_BUDGET })],
  /* The shared package is bundled from its source, as it is typechecked. */
  resolve: { conditions: ['midnight-accounts-source', ...defaultClientConditions] },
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
    proxy: Object.fromEntries(ANSWERED_BY_THE_SERVICE.map((path) => [path, `http://localhost:${SERVICE_PORT}`])),
    headers: { ...framingHeadersFor(null) }
  },
  preview: { headers: { ...framingHeadersFor(null) } },
  build: { outDir: '../../dist/apps-web', emptyOutDir: true }
});
