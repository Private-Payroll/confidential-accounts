// @vitest-environment node
/** Only the files listed here import from this folder. It says nothing of what this folder takes from the wallet. */
import { globSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const WALLET = join(HERE, '..', '..');

/**
 * Which files may import from this folder, and what each may import: the list of actions, the worker's asks, and the
 * worker, which loads the act when it is asked for.
 */
const NAMED_BY = [
  'actions/registry.ts names convert',
  'chain/wallet-asks.ts names conversion-asked',
  'chain/wallet-worker.ts names conversion-paid'
];

/** A file of this folder named from outside it. */
const NAMES_IT = /['"][./]+(?:actions\/)?converter\/([\w-]+)\.js['"]/gu;

it('is imported by the list of actions, by the worker’s asks and by the worker, and by no other file', () => {
  const outside = globSync('**/*.{ts,tsx}', { cwd: WALLET }).filter((file) =>
    relative(HERE, join(WALLET, file)).startsWith('..')
  );
  const named = outside.flatMap((file) =>
    [...readFileSync(join(WALLET, file), 'utf8').matchAll(NAMES_IT)].map(([, name]) => `${file} names ${name}`)
  );
  /* RED WHEN: another part of the wallet leans on the conversions, which then cannot leave it. */
  expect(named.sort()).toEqual(NAMED_BY);
});
