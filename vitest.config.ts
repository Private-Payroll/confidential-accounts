import { fileURLToPath } from 'node:url';

import { globSync } from 'tinyglobby';
import type { PluginOption } from 'vite';
import { defineConfig } from 'vitest/config';

import { SERVED_TO_THE_WALLET } from './apps/wallet/this-builds-account-keys.js';

/**
 * Payroll resolves `midnight-identity` through its `exports` map at the emitted build, as an outside consumer does (a
 * test pins a key derivation against that build); the wallet, built from this repository, reaches its source.
 */
const WALLET = fileURLToPath(new URL('./apps/wallet/', import.meta.url));
const LIB = fileURLToPath(new URL('./packages/identity/src/', import.meta.url));

/** These spellings mirror the library's `exports` map, so a published subpath is written the same way in both products. */
const EXACT: Record<string, string> = {
  'midnight-identity': LIB + 'index.ts',
  'midnight-identity/browser': LIB + 'browser/index.ts',
  'midnight-identity/network': LIB + 'wallet/network.ts'
};

export const walletLibraryResolver = (source: string, importer: string | undefined): string | null => {
  if (importer === undefined || !importer.startsWith(WALLET)) return null;
  const exact = EXACT[source];
  if (exact !== undefined) return exact;
  if (source.startsWith('midnight-identity/')) return LIB + source.slice('midnight-identity/'.length);
  return null;
};

/**
 * Every test this runner collects, split by projectOf into named projects CI runs apart (`--project=<name>`); every
 * path has one answer, so a file never runs twice or not at all, and with no --project the whole suite runs once.
 */
const SUITE = [
  'src/**/*.test.{ts,tsx}',
  'contracts/test/**/*.test.ts',
  'scripts/**/*.test.ts',
  // Both products' tests run here, so a change to the shared library goes red in whichever product it broke.
  'packages/identity/src/**/*.test.{ts,tsx}',
  'apps/wallet/**/*.test.{ts,tsx}',
  // The web application and its component kit, so their first test is collected.
  'apps/web/**/*.test.{ts,tsx}',
  'packages/ui/**/*.test.{ts,tsx}',
  // The browser code both web applications share.
  'packages/web-shared/src/**/*.test.{ts,tsx}'
];

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/** The project a test file runs in, read from its path. One answer for every path. */
export const projectOf = (rel: string): string => {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  if (rel.startsWith('apps/wallet/')) {
    // each wallet action reads the chain once, measured under growing data
    if (/^every-(action|first-opening)-reads-once/.test(name)) {
      if (/runs-and-payments-grow|of-a-run|one-off/.test(name)) return 'wallet-actions-reads-runs';
      if (/change-of-role|read-granted|reissued/.test(name)) return 'wallet-actions-reads-roles';
      if (/removal|recovery|retired-vault/.test(name)) return 'wallet-actions-reads-removals';
      if (/set-up-first|first-size|^every-action-reads-once\.test|first-opening/.test(name))
        return 'wallet-actions-reads-setup';
      if (/upkeep/.test(name)) return 'wallet-actions-reads-upkeep';
      return 'wallet-actions-reads-scale';
    }
    return 'wallet-actions-and-chain';
  }
  if (rel.startsWith('apps/web/')) {
    // each web panel and screen reads once, measured under growing data
    if (/^every-panel-reads-once/.test(name)) {
      return /runs-and-payments-grow|of-a-run/.test(name) ? 'web-panels-reads-runs' : 'web-panels-reads-setup';
    }
    if (/^every-screen-reads-once.*runs-and-payments-grow/.test(name)) return 'web-screens-reads-runs';
    if (/^every-screen-reads-once-past-256/.test(name)) return 'web-screens-reads-past-256';
    if (/^every-(screen|first-opening)-reads-once/.test(name)) return 'web-screens-reads-seats';
    return 'web-screens';
  }
  if (rel.startsWith('src/server/')) {
    if (/^(a-(seat|person|company-seats)|two-devices)/.test(name)) return 'service-seating';
    if (/^a-signer/.test(name)) return 'service-signers';
    if (/one-off|vendor|run|leg|payroll|paid/.test(name)) return 'service-payments';
    return 'service-records';
  }
  if (rel.startsWith('src/') || rel.startsWith('scripts/')) return 'service-core-and-scripts';
  if (rel.startsWith('packages/')) return 'packages';
  if (rel.startsWith('contracts/')) return 'contracts-logic';
  throw new Error(`${rel} is collected by the suite but has no project: give it one in projectOf.`);
};

/** The projects, each with one line on what it tests, in the order CI lists them. */
export const PROJECTS: Record<string, string> = {
  'service-records': "the service's records, rosters, anchors and read grants",
  'service-signers': 'signer invitations, removals, threshold and key changes',
  'service-seating': 'seating people and signers; two devices on one proposal',
  'service-payments': 'payroll runs, one-off payments, vendors and legs',
  'service-core-and-scripts': "the service's chain and core code, and the build scripts",
  'wallet-actions-reads-runs': 'each wallet action reads the chain once as runs and payments grow',
  'wallet-actions-reads-scale': 'the same past 256 records, with more seats and batches',
  'wallet-actions-reads-setup': 'the same when a company is set up first',
  'wallet-actions-reads-removals': 'the same around removals, recovery and retired vaults',
  'wallet-actions-reads-roles': 'the same around role changes, read grants and invitations',
  'wallet-actions-reads-upkeep': 'the same around upkeep as the company grows',
  'wallet-actions-and-chain': "the other wallet actions, the wallet's chain code and its screens",
  'web-panels-reads-runs': 'each web panel reads once as runs and payments grow',
  'web-panels-reads-setup': 'each web panel reads once at the start',
  'web-screens-reads-runs': 'each web screen reads once as runs and payments grow',
  'web-screens-reads-past-256': 'each web screen reads once past 256 records',
  'web-screens-reads-seats': 'each web screen reads once at the start, with more seats and batches',
  'web-screens': 'the other web screens and components',
  packages: 'the shared libraries',
  'contracts-logic': "the contracts' rules, checked without real proofs"
};

const FILES: Record<string, string[]> = Object.fromEntries(Object.keys(PROJECTS).map((p) => [p, [] as string[]]));
for (const rel of globSync(SUITE, { cwd: ROOT, ignore: ['**/node_modules/**', '**/.git/**'] })) {
  const project = projectOf(rel);
  const files = FILES[project];
  if (files === undefined) throw new Error(`projectOf put ${rel} in ${project}, which is not in PROJECTS.`);
  files.push(rel);
}

/** Given to the root and to every project alike: a project inherits nothing it is not given. */
const PLUGINS: PluginOption[] = [
  /* The company account's key digests the wallet checks a creation against, served to its tests as to its bundle. */
  SERVED_TO_THE_WALLET.plugin(fileURLToPath(new URL('.', import.meta.url))),
  {
    name: 'wallet-reaches-the-library-from-source',
    enforce: 'pre' as const,
    /**
     * `this.resolve` finishes the resolution: the mapping gives a path with no extension, and a `pre` plugin's answer is
     * final, so returning it would name a file that is not there.
     */
    async resolveId(source: string, importer: string | undefined) {
      const mapped = walletLibraryResolver(source, importer);
      if (mapped === null) return null;
      const finished = await this.resolve(mapped, importer, { skipSelf: true });
      return finished ?? mapped;
    }
  }
];

const RESOLVE = {
  alias: [
    // The wallet's own `@/`: a string find matches only `@` or `@/...`, never a scoped package.
    { find: '@', replacement: WALLET + 'src' }
  ]
};

const SHARED_TEST = {
  /**
   * contracts/ runs the compiled circuits, so `npm run compact:fast` must have produced contracts/managed first.
   * Keep both extensions: narrowing to `.ts` silently stops collecting every screen test.
   */
  // Absolute, so a run started from a subdirectory still points at the repository.
  root: fileURLToPath(new URL('.', import.meta.url)),
  testTimeout: 120_000,
  /**
   * No environment here: almost every test is a node test, and a screen test says `// @vitest-environment jsdom`.
   * The second setup file sets the testing library's own wait budget, which `testTimeout` does not reach.
   */
  setupFiles: ['./src/test-setup.ts', './packages/identity/src/test-setup.ts'],
  /** The suite's own refusals go to their own report, not the one a person reads after trying the product. */
  /**
   * The origin a server test signs against is set by each test file through `src/testing/server-under-test.ts`, not
   * here; the one name below is the suite's own.
   */
  env: {
    REFUSAL_LOG: './logs/REPORT-REFUSALS-FROM-TESTS.txt'
  }
};

export default defineConfig({
  plugins: PLUGINS,
  resolve: RESOLVE,
  test: {
    ...SHARED_TEST,
    // Read by tools that look for what the runner collects. With projects set, the projects below decide what runs.
    include: SUITE,
    /**
     * Refused before any test runs, once in the main process: a compiled contract older than its source, a contract ledger
     * wider than its layout allows, an identity library older than its source.
     */
    // Once for the whole run, whichever projects are selected; a project is given everything else but this.
    globalSetup: [
      './scripts/artifact-freshness.globalSetup.ts',
      './scripts/ledger-limit.globalSetup.ts',
      './scripts/identity-lib-fresh.globalSetup.ts',
      // The run's PostgreSQL server, started once and stopped at the end; each test clones its own database from it.
      './src/testing/test-database.globalSetup.ts'
    ],
    // No `extends`: a project that extends the root adds its include to the root's and would run the whole suite.
    projects: Object.keys(PROJECTS).map((name) => ({
      plugins: PLUGINS,
      resolve: RESOLVE,
      test: { ...SHARED_TEST, name, include: FILES[name] }
    }))
  }
});
