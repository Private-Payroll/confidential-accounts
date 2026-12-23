// The test job runs one machine per test project, the list read from the config and typed nowhere else.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

import config from '../../vitest.config.ts';
import { PROJECTS } from '../../vitest.projects.ts';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test("the list written is the config's projects, every one", () => {
  const script = fileURLToPath(new URL('test-projects.mjs', import.meta.url));
  const out = execFileSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  // RED WHEN the script writes another list than the one the runner is configured with.
  assert.deepEqual(JSON.parse(out.replace(/^projects=/u, '')), Object.keys(PROJECTS));
  // RED WHEN the runner is configured with a project of its own, which no machine would then run.
  assert.deepEqual(
    config.test.projects.map((project) => project.test.name),
    Object.keys(PROJECTS)
  );
});

test('the test job takes its matrix from that list and types no project', () => {
  const { jobs } = parse(read('.github/workflows/ci.yml'));
  // RED WHEN the matrix is typed again, or read from a job that does not write it.
  assert.deepEqual(jobs.test.strategy.matrix, { project: '${{ fromJSON(needs.changes.outputs.projects) }}' });
  assert.equal(jobs.test.needs, 'changes');
  assert.equal(jobs.changes.outputs.projects, '${{ steps.projects.outputs.projects }}');
  const step = jobs.changes.steps.find((one) => one.id === 'projects');
  assert.equal(step.run, 'node .github/checks/test-projects.mjs');
});
