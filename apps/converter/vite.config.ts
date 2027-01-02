/** The converter page's build: Tailwind, the first-download budget, the token list it serves, and who may frame it. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { ASSERT_IN_A_BROWSER } from 'vaults-wallet/bundler-aliases';
import { packageFolder, REFUSED } from 'vaults-web-shared/dev-server-files';
import { firstDownloadBudget } from 'vaults-web-shared/first-download-budget';
import { sharedPackageNotBuilt } from 'vaults-web-shared/shared-package-not-built';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';
import wasm from 'vite-plugin-wasm';

import { laceSetting } from './lace-offered.js';
import { listFileOf, shownNetwork } from './network-setting.js';

/* Asked for here and not at the top, where a library not built yet stops the configuration with no word on why. */
const { framingHeadersFor } = await import('midnight-identity/profile/origin').catch(sharedPackageNotBuilt);

const { NETWORK } = await import('midnight-identity/network').catch(sharedPackageNotBuilt);

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/* The repository's address, read from the one package manifest that states it. */
const manifest = readFileSync(join(packageFolder('midnight-identity', ROOT), 'package.json'), 'utf8');
const { repository }: { repository: { url: string } } = JSON.parse(manifest);
const SOURCE_URL = repository.url.replace(/^git\+/u, '').replace(/\.git$/u, '');

/* The network's one list file, which the page reads and serves as it stands. */
const TOKEN_LIST = listFileOf(NETWORK);
const SHOWN = shownNetwork(NETWORK);
interface Served {
  use(
    path: string,
    handle: (request: unknown, response: { setHeader(n: string, v: string): void; end(body: unknown): void }) => void
  ): unknown;
}

/** In development, serves the token list exactly as a build would. */
export function serveList(served: Served): void {
  const { listPath } = SHOWN;
  if (TOKEN_LIST === null || listPath === null) return;
  served.use(listPath, (_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(readFileSync(TOKEN_LIST));
  });
}

const tokenList = (): Plugin => ({
  name: 'token-list',
  configureServer(server) {
    serveList(server.middlewares);
  },
  generateBundle() {
    const { listPath } = SHOWN;
    if (TOKEN_LIST === null || listPath === null) return;
    this.emitFile({ type: 'asset', fileName: listPath.slice(1), source: readFileSync(TOKEN_LIST, 'utf8') });
  }
});

/** The most bytes the first download may be. The first-download test holds it within a kilobyte. */
export const FIRST_DOWNLOAD_BUDGET = 659_500;

/** What only naming a token or making a payment needs, so it is fetched then and never with the page. */
export const KEPT_OUT = [
  'native-token-converter',
  '@midnightntwrk/ledger-v9',
  '@midnightntwrk/midnight-js-contracts',
  '@apollo/client',
  'effect'
];

/*
 * No page may frame this one: it frames the wallet. The wallet reads which page asked from the referrer where the browser
 * names no ancestor, so the origin is always sent, and nothing of the path or the query.
 */
export const HEADERS: Readonly<Record<string, string>> = {
  ...framingHeadersFor(null),
  'Referrer-Policy': 'origin'
};

/*
 * Folders the development server may serve by path: the page's own, the font package, which the interface kit
 * declares, and the ledger's WebAssembly, which Lace's code loads.
 */
export const SERVED_FROM = [
  ROOT.replace(/\/$/, ''),
  packageFolder('@fontsource-variable/inter', packageFolder('vaults-ui', ROOT)),
  packageFolder('@midnightntwrk/ledger-v9', ROOT),
  packageFolder('@midnightntwrk/onchain-runtime-v4', ROOT)
];

export default defineConfig({
  root: ROOT,
  plugins: [
    tailwindcss(),
    wasm(),
    tokenList(),
    firstDownloadBudget({ budget: FIRST_DOWNLOAD_BUDGET, keptOut: KEPT_OUT })
  ],
  /* The workspace's packages are bundled from their source, as they are typechecked. */
  resolve: {
    conditions: ['midnight-accounts-source', ...defaultClientConditions],
    alias: [ASSERT_IN_A_BROWSER]
  },
  define: {
    __SOURCE_URL__: JSON.stringify(SOURCE_URL),
    __SHOWN_NETWORK__: JSON.stringify(SHOWN),
    ...laceSetting(NETWORK)
  },
  server: { host: 'localhost', fs: { allow: SERVED_FROM, deny: REFUSED }, headers: { ...HEADERS } },
  preview: { headers: { ...HEADERS } },
  build: {
    outDir: '../../dist/apps-converter',
    emptyOutDir: true,
    target: 'esnext',
    /* The two largest libraries in files of their own, so no file passes the bundler's limit. */
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
            { name: 'effect', test: /node_modules[\\/]effect[\\/]/ }
          ]
        }
      }
    }
  }
});
