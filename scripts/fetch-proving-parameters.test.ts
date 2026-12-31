/** Midnight's public parameters are in place for every compiled circuit, or the fetch fails and says which are not. */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fetchParameters } from './fetch-proving-parameters.js';

const ROOT = join(import.meta.dirname, '..');

describe('the fetch of the public parameters', () => {
  const asked: string[] = [];
  const host = createServer((req, res) => {
    asked.push(req.url ?? '');
    res.end('some other file');
  });
  let source = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
    const at = host.address();
    if (at === null || typeof at === 'string') throw new Error('the stand-in host listens on no port');
    source = `http://127.0.0.1:${at.port}`;
  });
  afterAll(() => host.close());

  const fetched = async (needs: ReadonlyMap<number, readonly string[]>, unread: readonly string[] = []) => {
    asked.length = 0;
    const into = mkdtempSync(join(tmpdir(), 'parameters-'));
    const lines: string[] = [];
    const ok = await fetchParameters({ needs, unread }, { into, source, log: (line) => lines.push(line) });
    return { ok, said: lines.join('\n'), kept: readdirSync(into) };
  };

  it('fails on a file that is not the published one, keeps nothing of it, and names it', async () => {
    const got = await fetched(new Map([[9, ['depositUnshielded (vault)']]]));
    /* RED WHEN: a proving test is handed parameters nobody checked, or the run passes without them. */
    expect(asked.some((path) => path.endsWith('bls_midnight_2p9'))).toBe(true);
    expect(got.ok).toBe(false);
    expect(got.kept).toEqual([]);
    expect(got.said).toContain('bls_midnight_2p9');
  });

  it('fails when a compiled circuit could not be read, or when there is none at all', async () => {
    /* RED WHEN: a circuit whose parameters were never looked for is passed over, and its proof stands down green. */
    const unread = await fetched(new Map(), ['deposit (vault): its compiled circuit is not here']);
    expect(unread.ok).toBe(false);
    expect(unread.said).toContain('deposit (vault): its compiled circuit is not here');
    expect((await fetched(new Map())).ok).toBe(false);
  });
});

describe('the fetch is part of the keys check, ahead of the tests that need it', () => {
  /* RED WHEN: CI's keys job does not fetch the parameters before its tests, or the step can be skipped or can fail unseen. */
  it('the keys job runs the fetch as a plain step between the vault build and the tests', () => {
    const lines = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8').split('\n');
    const keys = lines.findIndex((l) => /^ {2}keys:/.test(l));
    const after = lines.findIndex((l, i) => i > keys && /^ {2}\S/.test(l));
    const end = after === -1 ? lines.length : after;
    const job = lines.slice(keys, end);
    const build = job.findIndex((l) => l.includes('npm run compact:vault -- --full'));
    const fetchAt = job.findIndex((l) => l.includes('run: npm run fetch:parameters'));
    const tests = job.findIndex((l) => /run: npm run test:run --/.test(l));
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(scripts['fetch:parameters']).toBe(
      'tsx --conditions=midnight-accounts-source scripts/fetch-proving-parameters.ts'
    );
    expect(build).toBeGreaterThan(-1);
    expect(fetchAt).toBeGreaterThan(build);
    expect(tests).toBeGreaterThan(fetchAt);
    const first = job
      .slice(0, fetchAt)
      .map((l, i) => (/^ {6}- /.test(l) ? i : -1))
      .filter((i) => i >= 0)
      .pop()!;
    const step = job.slice(first, fetchAt + 1).join('\n');
    expect(step).not.toMatch(/\bif:|continue-on-error/);
    expect(job[first]).toMatch(/^ {6}- name: \S/);
    /* RED WHEN: a hung source stops the job on its own timeout, with no step named. */
    expect(step).toMatch(/^ {8}timeout-minutes: 10$/m);
    expect(job[fetchAt]).toMatch(/^ {8}run: npm run fetch:parameters$/m);
  });

  /* RED WHEN: a step added to the keys job or to `setup:keys` is missed by the other. */
  it('the keys job runs what `setup:keys` runs, in its order', () => {
    const text = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const job = /^ {2}keys:\n([\s\S]*?)^ {2}\S/m.exec(text)![1]!;
    const run = [...job.matchAll(/^ +(?:- )?run: (npm run (?!test:run).+)$/gm)].map((m) => m[1]);
    const { scripts }: { scripts: Record<string, string> } = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8')
    );
    expect(run).toEqual((scripts['setup:keys'] ?? '').split(' && '));
  });
});
