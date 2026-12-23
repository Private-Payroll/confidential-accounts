// The steps of the workflow that run these checks give each what it reads.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const lines = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8').split('\n');
/** Each job's lines, comments out, by the job's name. */
const jobs = new Map();
for (const line of lines.slice(lines.indexOf('jobs:') + 1)) {
  const name = /^ {2}([\w-]+):$/u.exec(line)?.[1];
  if (name) jobs.set(name, []);
  else if (!/^\s*#/u.test(line)) [...jobs.values()].at(-1)?.push(line.trim());
}
const jobsRunning = (command) => [...jobs].filter(([, held]) => held.some((line) => line.includes(command)));

test('the job that runs these checks installs the packages first, as a contributor does', () => {
  const running = jobsRunning('npm run test:checks');
  assert.ok(running.length > 0);
  for (const [name, held] of running) {
    const install = held.findIndex((line) => line === 'run: npm ci' || line.includes('./.github/actions/build'));
    // RED WHEN the linter's own install is all the job has: every package a manifest declares then reads as unused.
    assert.ok(install >= 0, name);
    assert.ok(install < held.findIndex((line) => line.includes('npm run test:checks')), name);
  }
});

test("the base branch's lint configuration is loaded from the whole of that branch", () => {
  const steps = jobsRunning('--config-before').flatMap(([, held]) => held);
  const unpacked = steps.filter((line) => line.startsWith('git archive'));
  // RED WHEN the step names the files to unpack: the configuration loads one more, and the next change cannot land.
  assert.deepEqual(unpacked, ['git archive "$against" | tar -x -C "$RUNNER_TEMP/base"']);
});
