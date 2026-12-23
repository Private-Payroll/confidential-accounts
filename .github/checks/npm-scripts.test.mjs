// What an `npm run` in the checks is read as starting.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { spelledOut } from './npm-scripts.mjs';

const SCRIPTS = {
  'test:run': 'vitest run',
  narrowed: 'vitest run --project=packages',
  build: 'npm run one && tsx two.ts',
  one: './one.sh',
  forgiving: './one.sh || true'
};

test("a script that is one tool is followed by that tool's command, its own flags kept", () => {
  assert.equal(spelledOut('npm run test:run -- a.test.ts b.test.ts', SCRIPTS)[1], 'npx vitest run a.test.ts b.test.ts');
  // RED WHEN a flag written into the script is lost, so a filtered run reads as a whole one.
  assert.equal(spelledOut('npm run narrowed', SCRIPTS)[1], 'npx vitest run --project=packages');
});

test('a chained script is read down to every command it starts, in order', () => {
  assert.deepEqual(spelledOut('npm run build', SCRIPTS), [
    'npm run build',
    'npm run one',
    './one.sh',
    'npx tsx two.ts'
  ]);
  // RED WHEN a script that forgives a failure is credited with what it runs.
  assert.deepEqual(spelledOut('npm run forgiving', SCRIPTS), ['npm run forgiving']);
});
