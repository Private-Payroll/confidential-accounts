// The service-reach list judged over a made-up tree, each refusal alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { workspaceFiles } from '../../lint/workspace-files.mjs';
import { added, entriesIntoTheRoot, faults, reader } from './harness-reaches.mjs';
import { read } from './suppressions-fall.mjs';

const TEST = 'packages/a/src/x.test.ts';
const OTHER = 'packages/a/src/y.test.ts';
const SERVICE = 'src/server/start.ts';
const HARNESS = 'src/testing/harness.ts';
const BRIDGE = 'contracts/test/sim.ts';
const CLEAN = 'contracts/test/clean.ts';
const TYPED = 'src/testing/typed.ts';
const TOOL = 'scripts/tool.ts';
const SETTING = 'src/setting.ts';
const runs = (name, form = 'module') => ({ name, form, types: false });
const types = (name) => ({ name, form: 'module', types: true });
const TREE = {
  [TEST]: [runs('../../../src/testing/harness.js'), runs('../../../contracts/test/sim.js')],
  [OTHER]: [runs('./z.js')],
  [SERVICE]: [],
  [HARNESS]: [runs('../server/start.js')],
  [BRIDGE]: [runs('b-package/through.js')],
  'packages/b/src/through.ts': [runs('../../../src/testing/harness.js')],
  [CLEAN]: [],
  [TYPED]: [types('../server/start.js')],
  [TOOL]: [],
  [SETTING]: []
};
const MEMBERS = [
  { dir: 'packages/a', name: 'a-package', manifest: { exports: { './*': './src/*' } } },
  { dir: 'packages/b', name: 'b-package', manifest: { exports: { './*': './src/*' } } },
  { dir: 'contracts', name: 'contracts', manifest: { exports: { './test/sim': './test/sim.ts' } } }
];
const isFileOf = (tree) => (path) => path in tree;
const over = (tree) =>
  reader(workspaceFiles({ root: '.', members: MEMBERS, isFile: isFileOf(tree) }), (path) => tree[path] ?? []);
const HELD = [BRIDGE, HARNESS];
const list = (tests, harness = HELD) => ({ harness, tests });
const judged = (tests, tree = TREE, harness = HELD) => faults(list(tests, harness), isFileOf(tree), over(tree));
/** The faults of a test that also holds `name`. */
const alsoHolding = (name, listed = HELD) => judged({ [TEST]: listed }, { ...TREE, [TEST]: [...TREE[TEST], name] });

test('a list that describes the tree passes, a module that leads to the service through a package counted as harness', () => {
  // RED WHEN a package's name is not followed: the module between would be refused as starting no service.
  assert.deepEqual(judged({ [TEST]: HELD }), []);
});

test('each way the list can stop describing the tree is refused by name', () => {
  assert.deepEqual(judged({ [TEST]: HELD, 'packages/a/src/gone.test.ts': HELD }), [
    'packages/a/src/gone.test.ts: listed, and no file is there'
  ]);
  assert.deepEqual(judged({ [TEST]: HELD, [OTHER]: [] }), [`${OTHER}: listed, and starts no harness module`]);
  assert.deepEqual(judged({ [TEST]: [HARNESS] }), [`${TEST}: reaches ${BRIDGE}, which is not listed`]);
  assert.deepEqual(judged({ [TEST]: [...HELD, CLEAN] }), [`${TEST}: lists ${CLEAN}, which it no longer reaches`]);
  assert.deepEqual(judged({ [TEST]: HELD }, TREE, [HARNESS]), [`${BRIDGE}: a harness module not listed`]);
  assert.deepEqual(judged({ [TEST]: HELD }, TREE, [BRIDGE, CLEAN, HARNESS]), [
    `${CLEAN}: listed as a harness module, and none is`
  ]);
});

test('a harness module starts the service when it runs: no tool, no setting and nothing that takes its types alone', () => {
  for (const [name, file] of [
    ['../../../contracts/test/clean.js', CLEAN],
    ['../../../scripts/tool.js', TOOL],
    ['../../../src/setting.js', SETTING],
    ['../../../src/testing/typed.js', TYPED]
  ])
    assert.deepEqual(
      alsoHolding(runs(name)),
      [`${TEST}: reaches ${file}, which starts no service: import it by its package's name`],
      file
    );
  // RED WHEN a test that only takes types from the harness is listed as starting it.
  const typed = { ...TREE, [TEST]: [types('../../../src/testing/harness.js')] };
  assert.deepEqual(judged({ [TEST]: [HARNESS] }, typed, [HARNESS]), [`${TEST}: listed, and starts no harness module`]);
});

test('a listed test reaches nothing unlisted by a pattern, a worker or the path of a file', () => {
  for (const form of ['worker', 'file'])
    assert.deepEqual(alsoHolding(runs('../../../src/server/start.ts', form)), [
      `${TEST}: reaches ${SERVICE}, which is not listed`,
      `${SERVICE}: a harness module not listed`
    ]);
  // A pattern is matched on disk, so it is asked of this repository's own files.
  const [service] = workspaceFiles({
    root: new URL('../..', import.meta.url).pathname,
    members: MEMBERS,
    isFile: () => true
  }).meant(TEST, runs('../../../src/server/index.t*', 'glob'));
  assert.equal(service, 'src/server/index.ts');
});

test('a published entry that leads to the root project is refused, by a type as well, and a test behind a pattern is no entry', () => {
  const entries = (tree) =>
    entriesIntoTheRoot(
      MEMBERS,
      (path) => Object.keys(tree).filter((f) => (path.includes('*') ? f.startsWith(path.split('*')[0]) : f === path)),
      over(tree)
    );
  const clean = { [CLEAN]: [], [BRIDGE]: [runs('./clean.js')], [TEST]: TREE[TEST], [HARNESS]: [] };
  assert.deepEqual(entries(clean), []);
  // RED WHEN a contracts test reaches the service and passes.
  assert.deepEqual(entries(TREE), [
    `packages/b/package.json exports packages/b/src/through.ts, which leads to ${HARNESS}`,
    `contracts/package.json exports ${BRIDGE}, which leads to ${HARNESS}`
  ]);
  assert.deepEqual(entries({ ...clean, [BRIDGE]: [types('../../src/testing/harness.js')] }), [
    `contracts/package.json exports ${BRIDGE}, which leads to ${HARNESS}`
  ]);
});

/** What joins the list between two of them, with the files that are on disk now. */
const joins = (base, head, ...onDisk) => added(base, head, (path) => onDisk.includes(path));

test('against the base branch a test or a reach may leave the list and none may join it', () => {
  const base = list({ [TEST]: [HARNESS] });
  assert.deepEqual(joins(base, list({}), TEST), []);
  assert.deepEqual(joins(base, list({ [TEST]: [] }), TEST), []);
  assert.deepEqual(joins(base, list({ [TEST]: HELD }), TEST, ...HELD), [`${TEST}: the reach ${BRIDGE} is added`]);
  // RED WHEN only reaches of listed tests are compared: a whole new test would join unseen.
  const more = list({ [TEST]: [HARNESS], [OTHER]: [HARNESS] });
  assert.deepEqual(joins(base, more, TEST, OTHER, HARNESS), [`${OTHER}: added to the list`]);
  // RED WHEN a test that only left the list makes room for another: it is still there, so nothing was renamed.
  assert.deepEqual(joins(base, list({ [OTHER]: [HARNESS] }), TEST, OTHER, HARNESS), [`${OTHER}: added to the list`]);
});

const A = 'src/testing/a.ts';
const B = 'src/testing/b.ts';

test('a listed test renamed or split takes the reaches the old one held, and no other', () => {
  const base = list({ [TEST]: [HARNESS] });
  const split = { 'packages/a/src/x-1.test.ts': [HARNESS], 'packages/a/src/x-2.test.ts': [HARNESS] };
  assert.deepEqual(joins(base, list({ [OTHER]: [HARNESS] }), OTHER, HARNESS), []);
  assert.deepEqual(joins(base, list(split), ...Object.keys(split), HARNESS), []);
  assert.deepEqual(joins(base, list({ [OTHER]: HELD }), OTHER, ...HELD), [`${OTHER}: the reach ${BRIDGE} is added`]);
});

test('a harness module renamed or split is followed, and a reach of another that was there is not', () => {
  const base = list({ [TEST]: [HARNESS], [OTHER]: [BRIDGE] });
  const now = (reaches) => list({ [TEST]: reaches, [OTHER]: [BRIDGE] }, [A, B, BRIDGE]);
  assert.deepEqual(joins(base, now([A]), TEST, OTHER, A, BRIDGE), []);
  assert.deepEqual(joins(base, now([A, B]), TEST, OTHER, A, B, BRIDGE), []);
  // RED WHEN the old module is still there: the new one is then a second reach.
  assert.deepEqual(joins(base, now([A]), TEST, OTHER, A, BRIDGE, HARNESS), [`${TEST}: the reach ${A} is added`]);
  assert.deepEqual(joins(base, now([BRIDGE]), TEST, OTHER, BRIDGE), [`${TEST}: the reach ${BRIDGE} is added`]);
});

test('a base branch with no list takes the first one, and an empty list there does not', () => {
  assert.deepEqual(joins(read('no-such-file.json'), list({ [TEST]: HELD }), TEST), []);
  assert.deepEqual(joins(list({}), list({ [TEST]: HELD }), TEST), [`${TEST}: added to the list`]);
});
