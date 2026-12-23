// The linter started with no files, as `npm run lint` starts it, finds the files itself and begins to lint them.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

test(
  'started with no files, the linter finds every file and begins on the first group',
  { timeout: 120_000 },
  async () => {
    // A group of its own, so the linter it starts is stopped with it.
    const run = spawn(process.execPath, ['lint/run.mjs'], {
      cwd: root,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const closed = once(run, 'close');
    let said = '';
    let refused = '';
    run.stderr.setEncoding('utf8').on('data', (text) => (refused += text));
    const began = new Promise((resolve) => {
      run.stdout.setEncoding('utf8').on('data', (text) => {
        said += text;
        if (/^ {2}untyped: [1-9]\d* files /mu.test(said)) resolve('began');
      });
    });
    const ended = closed.then(([code]) => `ended with code ${code}`);
    try {
      // RED WHEN eslint.config.mjs imports run.mjs, which is waiting for that configuration: Node ends it with code 13.
      assert.equal(await Promise.race([began, ended]), 'began', refused);
    } finally {
      if (run.exitCode === null && run.signalCode === null) process.kill(-run.pid, 'SIGKILL');
      await closed;
    }
  }
);
