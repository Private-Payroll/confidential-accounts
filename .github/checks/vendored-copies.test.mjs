// The copy check finds a shipped file an install already holds, at any depth, and nothing else.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { copies } from './vendored-copies.mjs';

const top = mkdtempSync(join(tmpdir(), 'vendored-copies-'));
after(() => rmSync(top, { recursive: true }));
const put = (path, text) => {
  mkdirSync(dirname(join(top, path)), { recursive: true });
  writeFileSync(join(top, path), text);
};
put('node_modules/pkg/dist/index.js', 'export const a = 1;\n');
put('lint/node_modules/other/empty.js', '');
put('lint/node_modules/other/b.js', 'export const b = 2;\n');
put('src/same.js', 'export const a = 1;\n');
put('src/same-size.js', 'export const z = 1;\n');
put('src/empty.js', '');
put('tools/b.js', 'export const b = 2;\n');
put('tools/twin.js', 'export const z = 1;\n');

test('a shipped file the same as an installed one is refused, at any depth of any install', () => {
  // RED WHEN only the root install is read, or a file is matched by size alone.
  assert.deepEqual(copies(top, ['src/same.js', 'src/same-size.js', 'tools/b.js']).found.sort(), [
    ['src/same.js', 'node_modules/pkg/dist/index.js'],
    ['tools/b.js', 'lint/node_modules/other/b.js']
  ]);
});

test('an empty file, or two shipped files alike, is not a copy of a dependency', () => {
  // RED WHEN an empty file matches an empty installed one, or a file outside an install is counted or read as installed.
  assert.deepEqual(copies(top, ['src/empty.js', 'src/same-size.js', 'tools/twin.js']).found, []);
  assert.equal(copies(top, ['src/empty.js']).read, 3);
});
