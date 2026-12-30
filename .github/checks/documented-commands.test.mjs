// The quick start and the install-scripts table are refused when they differ from package.json, and the page on
// running a proof server when it names another image than the pinned one.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { quickStart, quickStartProblems, tableProblems } from './documented-commands.mjs';
import { PROOF_SERVER_IMAGE } from './toolchain.mjs';

const page = (block) =>
  `# A page\n\n## Quick start\n\n\`\`\`bash\n${block}\`\`\`\n\n## Next\n\n\`\`\`bash\nnpm run other\n\`\`\`\n`;
const SCRIPTS = { setup: 'x', test: 'y' };

test('the quick start is the commands of its own block, comments out', () => {
  assert.deepEqual(quickStart(page('npm ci  # once\n# then\nnpm run setup\n')), ['npm ci', 'npm run setup']);
  assert.deepEqual(quickStartProblems(page('npm ci\nnpm run setup\nnpm test -- --maxWorkers=2\n'), SCRIPTS), []);
});

test('a block that names a missing script, and an empty one, are refused', () => {
  // RED WHEN a script is renamed or removed and the README still says to run it.
  assert.deepEqual(quickStartProblems(page('npm run gone\n'), SCRIPTS), [
    'README.md says to run "gone", and package.json has no such script'
  ]);
  assert.equal(quickStartProblems(page('npm test\n'), {}).length, 1);
  // RED WHEN an empty or missing block reads as one with nothing wrong in it.
  assert.equal(quickStartProblems(page('# nothing\n'), SCRIPTS).length, 1);
  assert.equal(quickStartProblems('# A page\n', SCRIPTS).length, 1);
});

const table = (rows) => `## Install scripts\n\n| package | runs | why |\n| --- | --- | --- |\n${rows}`;
const FIELD = { 'a@one': true, b: false };
const BOTH = '| `a@one` | yes | needs it |\n| `b` | no | works without |\n';

test('the table holds every entry of the field, the same way round, each with a reason', () => {
  assert.deepEqual(tableProblems(table(BOTH), FIELD), []);
  // RED WHEN a row is missing, extra, turned round or given no reason and the table still passes.
  for (const [rows, field] of [
    [BOTH, { ...FIELD, c: false }],
    [BOTH, { 'a@one': true }],
    [BOTH, { ...FIELD, b: true }],
    [BOTH.replace('works without', ''), FIELD],
    ['', FIELD]
  ]) {
    assert.notDeepEqual(tableProblems(table(rows), field), []);
  }
});

test('the page on running a proof server names the pinned image and no other', () => {
  const text = readFileSync(new URL('../../docs/run-your-own-proof-server.md', import.meta.url), 'utf8');
  const named = text.match(/midnightntwrk\/proof-server:[\w.-]+/g) ?? [];
  // RED WHEN: the pin moves and a company following the page starts a server its wallets do not match.
  assert.deepEqual([...new Set(named)], [PROOF_SERVER_IMAGE]);
});
