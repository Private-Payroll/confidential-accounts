import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/** The `exports` map is the package's public contract: every entry point loads on a plain Node loader, which a test runner
 * that compiles TypeScript never asks. Packing and importing it is the consumer check's job. */

/** The condition this repository's own packages ask for, which no installed copy's user sets. */
const SOURCE = 'midnight-accounts-source';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg: {
  exports: Record<string, Record<string, string>>;
  files: string[];
  sideEffects: string[];
} = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const allTargets = Object.entries(pkg.exports).flatMap(([subpath, target]) =>
  Object.entries(target).map(([condition, t]) => ({ subpath, condition, target: t }))
);
/** The entries kept to this repository: the one list of them, which the consumer check reads too. */
const internal: string[] = JSON.parse(readFileSync(join(root, 'scripts', 'internal-entries.json'), 'utf8'));
/** What an installed copy resolves: every entry the list does not name. */
const published = Object.entries(pkg.exports).filter(([subpath]) => !internal.includes(subpath));

describe('the exports map', () => {
  it('declares at least one entry point', () => {
    expect(Object.keys(pkg.exports).length).toBeGreaterThan(0);
  });

  /* RED WHEN: an entry point's runtime file is a `.ts` one, which loads here and fails for everybody else. */
  it('points at raw TypeScript only for whoever asks for the source', () => {
    const raw = allTargets.filter(({ condition, target }) => condition !== SOURCE && /(?<!\.d)\.tsx?$/u.test(target));
    expect(raw).toEqual([]);
  });

  it('gives every published entry point its source, a type declaration and a runtime file, in that order', () => {
    /* RED WHEN: a public entry loses its declarations or its built file, and is taken for an internal one. */
    for (const [subpath, target] of published) {
      /* RED WHEN: the source comes after a condition that matches first, so this workspace loads the built copy and the source at once. */
      expect(Object.keys(target), subpath).toEqual([SOURCE, 'types', 'default']);
      expect(target.types, `${subpath} declares no types`).toMatch(/\.d\.ts$/);
      expect(target.default, `${subpath} declares no runtime file`).toMatch(/\.js$/);
      expect(target[SOURCE]).toBe(target.default?.replace('./lib/', './src/').replace(/\.js$/, '.ts'));
    }
  });

  it('keeps the key derivation, the passkey check and the recovery pieces to this repository', () => {
    /* RED WHEN: an internal entry gains a file an installed copy resolves, so it becomes public by accident. */
    expect(internal).toEqual(expect.arrayContaining(['./keys/derivation', './passkey/verify', './recovery/pieces']));
    for (const subpath of internal) expect(Object.keys(pkg.exports[subpath] ?? {}), subpath).toEqual([SOURCE]);
  });

  /* RED WHEN: the map points into a folder the published package does not carry. */
  it('only names directories the package actually ships', () => {
    const shipped = new Set(pkg.files);
    for (const { subpath, target } of allTargets) {
      const top = target.replace(/^\.\//, '').split('/')[0];
      expect(shipped.has(top!), `${subpath} -> ${target}: "${top}" is not in package.json files`).toBe(true);
    }
  });

  /* RED WHEN: the browser shim's path is not where the build puts it, so a bundler drops the shim. */
  it('names side-effecting files that exist in the shipped layout', () => {
    for (const entry of pkg.sideEffects) {
      const top = entry.replace(/^\.\//, '').split('/')[0];
      expect(pkg.files, `sideEffects ${entry} is outside files`).toContain(top);
      expect(entry.endsWith('.ts'), `sideEffects ${entry} names TypeScript`).toBe(false);
    }
  });

  /* Skipped, and said to be, on a checkout whose library is not built. */
  it.skipIf(!existsSync(join(root, 'lib')))(
    'resolves to files on disk once the library has been built [needs packages/identity/lib; `npm run build -w midnight-identity` builds it]',
    () => {
      const missing = allTargets.filter(({ target }) => !existsSync(join(root, target)));
      expect(missing).toEqual([]);
    }
  );
});
