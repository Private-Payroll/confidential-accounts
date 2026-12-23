/** Every test file of the tree is run by something: the suite's folders, or `npm run test:checks`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { globSync } from 'tinyglobby';
import { describe, expect, it } from 'vitest';

import config from '../vitest.config.ts';

const ROOT = join(import.meta.dirname, '..');
const TEST_FILES = '*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
const FOLDERS = '{.github,apps,contracts,db,lint,packages,scripts,src}';
const found = (patterns: string[]): string[] =>
  globSync(patterns, { cwd: ROOT, dot: true, ignore: ['**/node_modules/**', '**/.git/**', '**/_to_delete/**'] });

const unrun = (all: readonly string[], run: readonly string[]): string[] => all.filter((file) => !run.includes(file));

describe('the test files of the tree', () => {
  it('are each run by the suite or by the checks', () => {
    const { scripts }: { scripts: Record<string, string> } = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8')
    );
    const checks = /node --test "([^"]+)"/u.exec(scripts['test:checks'] ?? '')?.[1] ?? '';
    const all = found([TEST_FILES, `${FOLDERS}/**/${TEST_FILES}`]);
    const suite = [config.test?.include ?? []].flat();
    expect(all.length).toBeGreaterThan(500);
    /* RED WHEN: a test is written where neither runner looks, so it can never fail. */
    expect(unrun(all, found([...suite, checks]))).toEqual([]);
  });

  it('names the one nothing runs', () => {
    expect(unrun(['a.test.ts', 'contracts/src/b.test.ts'], ['a.test.ts'])).toEqual(['contracts/src/b.test.ts']);
  });
});
