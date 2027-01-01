import { fileURLToPath } from 'node:url';

import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { firstDownloadBudget } from 'vaults-web-shared/first-download-budget';
import { sharedPackageNotBuilt } from 'vaults-web-shared/shared-package-not-built';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';
import wasm from 'vite-plugin-wasm';

import { WALLET_ALIASES } from './bundler-aliases.js';
import { keysServed } from './keys-served.js';
import { projectTokenSettings } from './project-token.js';
import { SERVED_TO_THE_WALLET } from './this-builds-account-keys.js';

/* Asked for here and not at the top, where a library not built yet stops the configuration with no word on why. */
const { NETWORK } = await import('midnight-identity/network').catch(sharedPackageNotBuilt);
const { listedApps } = await import('midnight-identity/profile/apps').catch(sharedPackageNotBuilt);
const { framingHeadersFor } = await import('midnight-identity/profile/origin').catch(sharedPackageNotBuilt);

const { WALLET_PORT } = await import('vaults-core/core/service-address.js').catch(sharedPackageNotBuilt);

/* `frame-ancestors` works only as a response header; made from the list the wallet reads for itself, so the pages that may
 * frame it and the pages it answers inside cannot disagree. An origin it would not trust stops the server here. */
const FRAMING_HEADERS = framingHeadersFor(listedApps().map(({ origin }) => origin));

/** The packages the wallet loads that carry WebAssembly: both ledgers its SDK reads, the on-chain runtime, and the provers
 * of the contracts' own circuits (zkir-v3) and the network's (zkir-v2). */
export const WASM_PACKAGES = [
  '@midnightntwrk/zkir-v3',
  '@midnightntwrk/zkir-v2',
  '@midnightntwrk/ledger-v9',
  '@midnightntwrk/ledger-v8',
  '@midnightntwrk/onchain-runtime-v4'
] as const;

/** The most bytes the wallet's first download may be, its stylesheets counted. Lower it when the download falls. */
export const FIRST_DOWNLOAD_BUDGET = 4_210_000;

/** What workers load and never the page, the library's wallets, the ledger before this one and the provers; what reads and draws
 * QR codes, which load with the camera and with the first code shown; and the converter's library, with the first conversion. */
const KEPT_OUT = [
  ...['facade', 'dust-wallet', 'shielded', 'unshielded-wallet', 'runtime', 'capabilities', 'prover-client'].map(
    (part) => `@midnightntwrk/wallet-sdk-${part}`
  ),
  '@midnightntwrk/wallet-sdk',
  '@midnightntwrk/ledger-v8',
  '@midnightntwrk/zkir-v2',
  '@midnightntwrk/zkir-v3',
  'jsqr',
  'qrcode',
  'native-token-converter'
] as const;

export default defineConfig(({ mode }) => ({
  // Absolute: Vite resolves a relative root against the working directory, which is the repository, not this folder.
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [
    react(),
    tailwind(),
    wasm(),
    keysServed(),
    // Serves the key digests the founding wallet checks a creation against, made from this build's keys.
    SERVED_TO_THE_WALLET.plugin(fileURLToPath(new URL('../..', import.meta.url))),
    /* A page behind the first download may be any size: the proving code and the company's circuits are large, and load late. */
    firstDownloadBudget({ budget: FIRST_DOWNLOAD_BUDGET, fileLimit: Number.POSITIVE_INFINITY, keptOut: KEPT_OUT })
  ],
  // The proving worker's WebAssembly arrives under a top-level await, which only the `es` format carries.
  worker: {
    format: 'es',
    plugins: () => [wasm()]
  },
  resolve: {
    // The workspace's packages from their source, so nothing here reads a stale build.
    conditions: ['midnight-accounts-source', ...defaultClientConditions],
    alias: [...WALLET_ALIASES]
  },
  // A passkey is bound to its origin, port included, so the port is fixed: a wallet made on another is out of reach.
  server: { port: WALLET_PORT, strictPort: true, host: true, headers: { ...FRAMING_HEADERS } },
  preview: { headers: { ...FRAMING_HEADERS } },
  // The public folder holds the proving keys alone, 1.5 GB that `keysServed` answers from where they lie.
  publicDir: false,
  // Outside node_modules: a node_modules folder holding only a cache confuses npm.
  cacheDir: '../../.vite-cache',
  build: {
    outDir: '../../dist/wallet',
    emptyOutDir: true,
    target: 'esnext',
    // The CSS minifier ships one native binary per platform, so an install from another machine could not build.
    cssMinify: false
  },
  // Left as shipped: the prover client starts a worker by a path relative to its own file, and each WebAssembly loader
  // starts as it is read; pre-bundling breaks both, and the first proof with them.
  optimizeDeps: {
    exclude: [...WASM_PACKAGES, '@midnightntwrk/wallet-sdk-prover-client']
  },
  // The built network's project token, where its record asks for one, from the build's environment or the `.env`.
  define: projectTokenSettings(
    NETWORK,
    (name) => loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), name)[name]
  )
}));
