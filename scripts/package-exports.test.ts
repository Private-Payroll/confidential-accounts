/** Holds every place that asks for the packages' own source to the one condition name, which nobody outside uses. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { globSync } from 'tinyglobby';
import { describe, expect, it } from 'vitest';

import { exportTarget, SOURCE_CONDITION } from './package-exports.js';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const found = (patterns: string[]): string[] =>
  globSync(patterns, { cwd: ROOT, ignore: ['**/node_modules/**', '**/lib/**', '**/dist/**'] }).sort();

/** Each file with the condition names one expression finds in it, for the files that name any. */
const asked = (patterns: string[], expression: RegExp): [string, string[]][] =>
  found(patterns).flatMap((path): [string, string[]][] => {
    const names = [...read(path).matchAll(expression)].map((m) => m[1]!);
    return names.length > 0 ? [[path, [...new Set(names)]]] : [];
  });

describe('the condition that gives a package from its source', () => {
  it('has a name another project would not choose for its own', () => {
    // RED WHEN: it is a common word, so a project with a condition of that name is given TypeScript it cannot load.
    expect(SOURCE_CONDITION).toMatch(/^midnight-accounts-/u);
  });

  it('is the one every typecheck, bundler, runner and script asks for', () => {
    const MEMBERS = '{contracts,packages/*,apps/*}';
    const places = [
      ...asked(['tsconfig*.json', `${MEMBERS}/tsconfig*.json`], /"customConditions":\s*\["([^"]+)"\]/gu),
      ...asked([`${MEMBERS}/vite.config.ts`], /\bconditions:\s*\['([^']+)'/gu),
      ...asked(['package.json', 'scripts/serve-rules.ts', `${MEMBERS}/package.json`], /--conditions=(\S+)/gu)
    ];
    expect(places.length).toBeGreaterThan(10);
    // RED WHEN: one of them asks for another name, and loads the built files beside the source the others load.
    expect(places.filter(([, names]) => names.join() !== SOURCE_CONDITION)).toEqual([]);
  });

  it('is the only one our packages export TypeScript under, where they also ship built files', () => {
    const maps = found(['packages/{core,identity}/package.json']).map((path) => {
      const { exports }: { exports: Record<string, Record<string, string>> } = JSON.parse(read(path));
      return exports;
    });
    expect(maps).toHaveLength(2);
    for (const [subpath, targets] of maps.flatMap((map) => Object.entries(map))) {
      expect(Object.keys(targets)[0], subpath).toBe(SOURCE_CONDITION);
      const others = Object.entries(targets).filter(([condition]) => condition !== SOURCE_CONDITION);
      // RED WHEN: another condition of an entry names a source file.
      expect(
        others.filter(([, target]) => !target.startsWith('./lib/')),
        subpath
      ).toEqual([]);
    }
  });

  it('is never what a consumer that asks for `source` is given', () => {
    const map = {
      './a': { [SOURCE_CONDITION]: './src/a.ts', default: './lib/a.js' },
      './b': { [SOURCE_CONDITION]: './b' }
    };
    expect(exportTarget(map, './a', ['source', 'import', 'default'])).toBe('./lib/a.js');
    expect(exportTarget(map, './b', ['source', 'import', 'default'])).toBeUndefined();
  });
});
