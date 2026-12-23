// Which files never ship: the tests, and what builds, checks or starts the product. A devDependency is enough for them.
import { matchesGlob } from 'node:path';

/** Tests, what they are built with, and the data they read. */
export const TESTS = [
  '**/*.test.{ts,tsx}',
  '**/*.test-support.{ts,tsx}',
  '**/test-setup.ts',
  '**/*.fixtures.{ts,tsx}',
  '**/testing/**',
  'contracts/test/**',
  'contracts/fixtures/**'
];

/** Tests, scripts, and what stands beside an application's build configuration. */
export const NOT_SHIPPED = [...TESTS, '**/scripts/**', 'apps/*/*.ts', '**/{vite,vitest}.config.ts'];

/** Whether a path from the root is a test, or a file only tests use. */
export const isTest = (path) => TESTS.some((glob) => matchesGlob(path, glob));

/** Whether a path from the root is a file that ships. */
export const ships = (path) => !NOT_SHIPPED.some((glob) => matchesGlob(path, glob));
