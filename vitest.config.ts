import { fileURLToPath } from 'node:url';

import { globSync } from 'tinyglobby';
import { WALLET_SOURCE } from 'vaults-wallet/bundler-aliases';
import { SERVED_TO_THE_WALLET } from 'vaults-wallet/this-builds-account-keys';
import type { PluginOption } from 'vite';
import { defineConfig } from 'vitest/config';

import { SOURCE_CONDITION } from './scripts/package-exports.ts';
import { PROJECTS } from './vitest.projects.ts';

/**
 * Every test this runner collects, split by projectOf into the named projects of vitest.projects.ts; every
 * path has one answer, so a file never runs twice or not at all, and with no --project the whole suite runs once.
 */
const SUITE = [
  // Keep both extensions: narrowing to `.ts` silently stops collecting every screen test.
  'src/**/*.test.{ts,tsx}',
  // The contract tests run the compiled circuits, so `npm run compact:fast` must have produced contracts/managed first.
  'contracts/test/**/*.test.ts',
  'scripts/**/*.test.ts',
  // Both products' tests run here, so a change to the shared library goes red in whichever product it broke.
  'packages/identity/src/**/*.test.{ts,tsx}',
  'apps/wallet/**/*.test.{ts,tsx}',
  // The web application and its component kit, so their first test is collected.
  'apps/web/**/*.test.{ts,tsx}',
  'packages/ui/**/*.test.{ts,tsx}',
  // The token converter's page.
  'apps/converter/**/*.test.{ts,tsx}',
  // The browser code both web applications share.
  'packages/web-shared/src/**/*.test.{ts,tsx}',
  // The rules and chain code the service and both web applications share.
  'packages/core/src/**/*.test.{ts,tsx}'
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
  if (rel.startsWith('apps/converter/')) return 'converter-page';
  if (rel.startsWith('src/server/')) {
    if (/^(a-(seat|person|company-seats)|two-devices)/.test(name)) return 'service-seating';
    if (/^a-signer/.test(name)) return 'service-signers';
    if (/one-off|vendor|run|leg|payroll|paid/.test(name)) return 'service-payments';
    return 'service-records';
  }
  if (rel.startsWith('src/') || rel.startsWith('scripts/') || rel.startsWith('packages/core/'))
    return 'service-core-and-scripts';
  if (rel.startsWith('packages/')) return 'packages';
  if (rel.startsWith('contracts/')) return 'contracts-logic';
  throw new Error(`${rel} is collected by the suite but has no project: give it one in projectOf.`);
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
  SERVED_TO_THE_WALLET.plugin(fileURLToPath(new URL('.', import.meta.url)))
];

/** The workspace's packages are tested from their source; Node, outside a test, loads their built files. */
const FROM_SOURCE = [SOURCE_CONDITION];

const RESOLVE = {
  conditions: FROM_SOURCE,
  alias: [WALLET_SOURCE]
};

const SSR = { resolve: { conditions: FROM_SOURCE } };

const SHARED_TEST = {
  // Absolute, so a run started from a subdirectory still points at the repository.
  root: fileURLToPath(new URL('.', import.meta.url)),
  testTimeout: 120_000,
  // Node by default (a screen test says `// @vitest-environment jsdom`); the second file sets the testing library's wait budget.
  setupFiles: ['./src/test-setup.ts', './packages/identity/src/test-setup.ts'],
  // Refusals the suite causes go to their own report; a server test's origin is set by its own file, never here.
  env: {
    REFUSAL_LOG: './logs/REPORT-REFUSALS-FROM-TESTS.txt'
  }
};

/** The contract tests' own gate: a run without this build's keys is refused, unless it declares it has none. */
const KEYED = { globalSetup: ['./contracts/test/keys-on-disk.globalSetup.ts'] };

/** The company's page opens its store as it starts, so each test of it has one, over a browser of its own. */
const PAGE_STORE = './apps/web/src/adapters/page-store.test-support.ts';

export default defineConfig({
  plugins: PLUGINS,
  resolve: RESOLVE,
  ssr: SSR,
  environments: { __vitest__: SSR },
  test: {
    ...SHARED_TEST,
    // Read by tools that look for what the runner collects. With projects set, the projects below decide what runs.
    include: SUITE,
    // Once, before any test, whichever projects run (a project is not given these): refuses a compiled contract or a built
    // library older than its source, or a contract ledger wider than its layout allows.
    globalSetup: [
      './scripts/artifact-freshness.globalSetup.ts',
      './scripts/ledger-limit.globalSetup.ts',
      './scripts/built-lib-fresh.globalSetup.ts',
      // The run's PostgreSQL server, started once and stopped at the end; each test clones its own database from it.
      './src/testing/test-database.globalSetup.ts'
    ],
    // No `extends`: a project that extends the root adds its include to the root's and would run the whole suite.
    projects: Object.keys(PROJECTS).map((name) => ({
      plugins: PLUGINS,
      resolve: RESOLVE,
      ssr: SSR,
      test: {
        ...SHARED_TEST,
        name,
        include: FILES[name],
        ...(name === 'contracts-logic' ? KEYED : {}),
        ...(name.startsWith('web-') ? { setupFiles: [...SHARED_TEST.setupFiles, PAGE_STORE] } : {})
      }
    }))
  }
});
