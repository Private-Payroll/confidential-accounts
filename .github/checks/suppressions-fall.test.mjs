import assert from 'node:assert/strict';
import { test } from 'node:test';

import { enabledRules, PROMISE_ENTRIES_ALLOWED, rises } from './suppressions-fall.mjs';

const ANY = '@typescript-eslint/no-explicit-any';
const AWAIT = '@typescript-eslint/await-thenable';
const one = (count) => ({ count });

test('a record that fell or stayed the same may land', () => {
  assert.deepEqual(rises({ 'a.ts': { [ANY]: one(3) } }, { 'a.ts': { [ANY]: one(2) } }), []);
  assert.deepEqual(rises({ 'a.ts': { [ANY]: one(3) } }, { 'a.ts': { [ANY]: one(3) } }), []);
});

test('a file that records more of a rule is refused', () => {
  // RED WHEN a file's own count may rise while another file's falls: a fix in one file would pay for a new violation in another.
  assert.equal(
    rises(
      { 'a.ts': { [ANY]: one(3) }, 'b.ts': { [ANY]: one(3) } },
      { 'a.ts': { [ANY]: one(4) }, 'b.ts': { [ANY]: one(1) } }
    ).length,
    1
  );
});

test('a rule whose total rose is refused', () => {
  // RED WHEN only files already recorded are compared: a new file would bring new violations in unrecorded.
  assert.equal(
    rises({ 'a.ts': { [ANY]: one(1) } }, { 'a.ts': { [ANY]: one(1) }, 'c.ts': { [ANY]: one(1) } })[0],
    `${ANY}: 2 recorded, 1 before`
  );
});

test('a file split in two keeps its count across the new files', () => {
  // RED WHEN a new path may not take a count: every split or rename of a file with violations would be refused.
  assert.deepEqual(
    rises({ 'a.ts': { [ANY]: one(4) } }, { 'a1.ts': { [ANY]: one(2) }, 'a2.ts': { [ANY]: one(2) } }),
    []
  );
});

test('a new path may not take what a kept file gave up', () => {
  // RED WHEN a new path may take any count while the rule's total holds: violations would move into new files.
  assert.equal(
    rises({ 'a.ts': { [ANY]: one(2) } }, { 'a.ts': { [ANY]: one(0) }, 'new.ts': { [ANY]: one(2) } }).length,
    1
  );
});

test('a file that stays may not take a rule it never recorded', () => {
  // RED WHEN a kept file may take a new rule's count from a rule another file gave up.
  assert.equal(
    rises(
      { 'a.ts': { [ANY]: one(1) }, 'b.ts': { [ANY]: one(1) } },
      { 'a.ts': { [ANY]: one(1) }, 'b.ts': { [ANY]: one(0), '@typescript-eslint/no-shadow': one(1) } }
    ).length,
    2
  );
});

test('a promise violation is recorded only where it is listed', () => {
  // RED WHEN a promise rule may be recorded anywhere: an unawaited payment step could be recorded instead of fixed.
  assert.equal(rises({ 'x.ts': { [AWAIT]: one(1) } }, { 'x.ts': { [AWAIT]: one(1) } }).length, 1);
  // RED WHEN an exception is listed again: every file the list named has been fixed.
  assert.equal(PROMISE_ENTRIES_ALLOWED.size, 0);
});

test('a rule turned on by this change may record what the code already held, and no other may', () => {
  // RED WHEN a new rule's first record is refused, or the allowance reaches a rule the base already had on.
  const NEW = 'code/no-version-literal';
  const head = { 'a.ts': { [ANY]: one(1), [NEW]: one(5) }, 'new.ts': { [NEW]: one(2) } };
  assert.deepEqual(rises({ 'a.ts': { [ANY]: one(1) } }, head, new Set([NEW])), []);
  assert.ok(rises({ 'a.ts': { [ANY]: one(1) } }, head).length > 0);
  assert.ok(rises({ 'a.ts': { [ANY]: one(0) } }, { 'a.ts': { [ANY]: one(1) } }, new Set([NEW])).length > 0);
});

test('a promise rule is held to its list even when it is turned on here', () => {
  // RED WHEN turning a promise rule on lets its violations be recorded anywhere.
  assert.equal(rises({}, { 'x.ts': { [AWAIT]: one(1) } }, new Set([AWAIT])).length > 0, true);
});

test('the rules a configuration turns on are read from every block, and a rule turned off is not one', () => {
  // RED WHEN a rule set as off, as 0 or as ['off'] counts as on, or a block's rules after the first are missed.
  const on = enabledRules([
    { rules: { a: 'error', b: 'off' } },
    { files: ['x'] },
    { rules: { c: ['warn', {}], d: 0, e: ['off'] } }
  ]);
  assert.deepEqual([...on].sort(), ['a', 'c']);
});
