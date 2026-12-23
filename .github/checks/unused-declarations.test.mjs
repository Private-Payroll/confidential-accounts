import assert from 'node:assert/strict';
import { test } from 'node:test';

import { namesIn } from '../../lint/module-names.mjs';
import {
  commandsIn,
  faultsOf,
  LOADED_BY_ANOTHER,
  referencesIn,
  RUNS_THE_SERVICE,
  toolsOf,
  unusedEntries
} from './unused-declarations.mjs';

const BINS = { tsc: 'typescript', vite: 'vite', tsx: 'tsx' };
const INSTALLED = new Set(['vitest', 'vite', 'a', 'b', 'c']);
/** What is wrong with a manifest whose shipped files name `shipped` and whose tests and tools name `tests` besides. */
const faults = (manifest, { shipped = [], tests = [], types = [], elsewhere, commands } = {}) =>
  faultsOf({
    manifest,
    shipped: new Set(shipped),
    named: new Set([...shipped, ...tests]),
    types,
    elsewhere,
    commands,
    ownerOf: (command) => BINS[command],
    holds: (name) => INSTALLED.has(name)
  });

test('every way a file names a module is read, and a package written in plain text is not', () => {
  const text = `// @vitest-environment jsdom
import a from 'a'; import type { B } from 'b/sub'; export * from '@s/c/deep'; export { d } from 'd';
const e = () => import('e'); type F = import('f').F; const g = import.meta.resolve('g');
vi.mock('h', () => ({})); vi.importActual('i'); const j = 'not-a-module'; vi.stubEnv('NOT_ONE', 'x');
const k = import(\`k\`); const load = createRequire(import.meta.url); load('l'); other('no');
import.meta.glob(['m', 'n']); new URL('./o', import.meta.url); new Worker(new URL('./p', import.meta.url));`;
  const read = namesIn(text, 'x.ts');
  assert.equal(read.map((n) => n.name).join(' '), 'a b/sub @s/c/deep d e f g h i k l m n ./o ./p jsdom');
  const forms = Object.groupBy(read, (n) => n.form);
  assert.deepEqual(
    Object.entries(forms).map(([form, names]) => [form, names.length]),
    [
      ['module', 11],
      ['glob', 2],
      ['file', 1],
      ['worker', 1],
      ['environment', 1]
    ]
  );
});

test('a declaration nothing names is refused, in whichever section it sits', () => {
  const manifest = { dependencies: { a: '1', b: '1' }, devDependencies: { c: '1' }, peerDependencies: { d: '1' } };
  assert.deepEqual(
    faults(manifest, { shipped: ['a'] }).map((f) => f.split(',')[0]),
    ['declares b', 'declares c', 'declares d']
  );
});

test('types, a script, a tool kept elsewhere and the one package loaded for another each count', () => {
  const types = { '@types/a': '1', '@types/node': '1', '@types/z': '1' };
  assert.deepEqual(faults({ devDependencies: types }, { tests: ['a'], types: ['node'] }), [
    'declares @types/z, which nothing there names: take it out'
  ]);
  assert.equal(faults({ devDependencies: { a: '1' } }, { elsewhere: new Set(['a']) }).length, 0);
  assert.deepEqual([...LOADED_BY_ANOTHER], [['rollup', 'vite-plugin-top-level-await']]);
  assert.equal(faults({ devDependencies: { rollup: '1' } }).length, 1);
  const both = { devDependencies: { rollup: '1', 'vite-plugin-top-level-await': '1' } };
  assert.deepEqual(faults(both, { tests: ['vite-plugin-top-level-await'] }), []);
});

test('a dependency only tests and tools use is refused, and one the service is started with is required', () => {
  assert.match(faults({ dependencies: { a: '1' } }, { tests: ['a'] })[0], /only tests and tools use: move it/u);
  assert.deepEqual(faults({ dependencies: { a: '1' } }, { shipped: ['a'] }), []);
  const scripts = { [RUNS_THE_SERVICE[0]]: 'A=1 tsx --conditions=x src/server/index.ts' };
  assert.deepEqual(faults({ scripts, dependencies: { tsx: '1' } }), []);
  assert.deepEqual(faults({ scripts, devDependencies: { tsx: '1' } }), [
    'starts the service with tsx, so it belongs in dependencies'
  ]);
});

test('a tool a script runs and the types a typecheck asks for are declared where they are used', () => {
  const ran = ['tsx', 'tsx', 'node', 'cat'];
  assert.deepEqual(toolsOf('A=1 B=2 tsx x.ts && node --import tsx y.mjs | cat'), ran);
  const scripts = { typecheck: 'tsc --noEmit -p tsconfig.json' };
  assert.deepEqual(faults({ scripts }, { types: ['node', 'vite/client'] }), [
    'needs typescript for a script or a typecheck: add it to devDependencies',
    'needs @types/node for a script or a typecheck: add it to devDependencies',
    'needs vite for a script or a typecheck: add it to devDependencies'
  ]);
  const declared = { typescript: '1', '@types/node': '1', vite: '1' };
  assert.deepEqual(faults({ scripts, devDependencies: declared }, { types: ['node', 'vite/client'] }), []);
});

test('an entry nothing imports is refused, but for one the published package gives its readers', () => {
  const exports = { '.': './i.ts', './used': './u.ts', './left': './l.ts', './kit/*': './k/*', './gone/*': './g/*' };
  const imported = new Set(['a', 'a/used', 'a/kit/button', 'an-other/left']);
  const left = (manifest) => unusedEntries({ name: 'a', ...manifest }, imported).map((f) => f.split(',')[0]);
  assert.deepEqual(left({ private: true, exports }), ['exports ./left', 'exports ./gone/*']);
  const library = { './left': { x: './l.ts', default: './l.js' }, './inner': { x: './i.ts' } };
  assert.deepEqual(left({ exports: library }), ['exports ./inner']);
});

test('a shell script, a workflow, a declaration file and the older kinds of code file are read as well', () => {
  const step =
    '      - run: npx --yes vite build\n      # npx left-out\n      - run: "$ROOT"/node_modules/.bin/tsx x.ts\n';
  assert.deepEqual(commandsIn(`${step}lint/node_modules/.bin/eslint .\nnode --import tsx y.mjs`), [
    'vite',
    'tsx',
    'tsx'
  ]);
  // RED WHEN a tool only a workflow runs is called unused, or one it runs undeclared passes.
  assert.deepEqual(faults({ devDependencies: { vite: '1' } }, { commands: ['vite'] }), []);
  assert.deepEqual(faults({}, { commands: ['vite'] }), [
    'needs vite for a script or a typecheck: add it to devDependencies'
  ]);
  assert.deepEqual(referencesIn('/// <reference types="vite/client" />\nexport {};\n'), ['vite/client']);
  assert.deepEqual(
    namesIn("const a = require('a'); const b = <p />;", 'x.jsx').map((n) => n.name),
    ['a']
  );
  assert.deepEqual(
    namesIn("module.exports = require('b');", 'x.cjs').map((n) => n.name),
    ['b']
  );
});
