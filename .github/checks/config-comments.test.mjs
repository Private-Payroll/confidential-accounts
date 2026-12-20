// The configuration comment check refuses what the code rules refuse, in the files it names.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isChecked, problems } from './config-comments.mjs';

test('the files read are the configuration and shell scripts that take comments', () => {
  // RED WHEN a workflow, an ignore file, a script or a TypeScript configuration is passed over, or plain JSON is read.
  for (const f of [
    '.github/workflows/ci.yml',
    '.gitignore',
    'a/.prettierignore',
    'scripts/x.sh',
    'apps/tsconfig.web.json'
  ])
    assert.ok(isChecked(f), f);
  for (const f of ['package.json', 'a.ts', 'README.md']) assert.ok(!isChecked(f), f);
});

test('a comment block of three lines is refused, and two pass', () => {
  // RED WHEN lines next to each other are not one block, a blank line does not end one, or a script's first line counts.
  assert.deepEqual(problems('a.yml', '# one\n# two\nkey: 1\n'), []);
  assert.equal(problems('a.yml', '# one\n#\n# two\n  # three\nkey: 1\n').length, 1);
  assert.deepEqual(problems('a.sh', '#!/bin/sh\n# one\n# two\n\n# three\n'), []);
  assert.deepEqual(problems('.gitignore', '# one\n# two\nnode_modules/\n# three\n'), []);
});

test("a TypeScript configuration's comments are read by TypeScript's own scanner", () => {
  // RED WHEN a block comment's lines are not counted, line comments do not join, or a // in a string is read as one.
  assert.equal(problems('tsconfig.json', '{\n  /* one\n   * two\n   * three */\n  "a": 1\n}\n').length, 1);
  assert.equal(problems('tsconfig.json', '{\n  // one\n  // two\n  // three\n  "a": 1\n}\n').length, 1);
  assert.deepEqual(problems('tsconfig.json', '{ "a": "https://x//y//z" }\n'), []);
});

test('a comment carrying a date, a work id or a ruling is refused', () => {
  // RED WHEN the code rules' patterns are not the ones applied here, or a directive counts as a line, or a ; comment is missed.
  for (const said of ['written 26 Nov', 'finding F12', 'as ruled'])
    assert.equal(problems('a.yml', `# ${said}\n`).length, 1);
  assert.equal(problems('tsconfig.json', '{ // as of 2026\n}\n').length, 1);
  assert.deepEqual(problems('a.sh', '# shellcheck source=lib.sh\n# one\n# two\n'), []);
  assert.deepEqual(problems('a.yml', '# prettier-ignore\n# one\n# two\n'), []);
  assert.equal(problems('.editorconfig', '; one\n; two\n; three\n').length, 1);
});

test("a contract's comments are read by TypeScript's scanner and held to the same rules", () => {
  // RED WHEN a .compact file is passed over, a // in a contract's string is read as a comment, or a contract's block is not counted.
  assert.ok(isChecked('contracts/src/modules/Seats.compact'));
  assert.deepEqual(problems('a.compact', 'circuit f(): [] {\n  // one\n  // two\n  return pad(32, "a//b:");\n}\n'), []);
  assert.equal(problems('a.compact', '// one\n// two\n// three\nexport circuit f(): [] {}\n').length, 1);
  assert.equal(problems('a.compact', '/* one\n * two\n * three */\nledger x: Counter;\n').length, 1);
  assert.equal(problems('a.compact', '// finding F12\nledger x: Counter;\n').length, 1);
});

test("a contract's licence header is exempt, and quotes of either kind hold no comment", () => {
  // RED WHEN a file's opening licence block is counted, or a comment opener inside a quoted string is read as a comment.
  const header =
    '// Copyright Example Ltd.\n// SPDX-License-Identifier: Apache-2.0\n// Licensed under the Apache License.\n';
  assert.deepEqual(problems('a.compact', `${header}ledger x: Counter;\n`), []);
  assert.equal(problems('a.compact', `// the count\nledger x: Counter;\n${header}`).length, 1);
  assert.deepEqual(
    problems('a.compact', 'circuit f(): [] {\n  const s = "/*";\n  const t = \'a//b\';\n}\n// one\n'),
    []
  );
});
