import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { productFiles, productRoots } from './product-files.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const treeOf = (files: readonly string[]): string => {
  const root = mkdtempSync(join(tmpdir(), 'product-files-'));
  made.push(root);
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), file === 'package.json' ? '{"workspaces":["contracts","packages/one"]}' : '');
  }
  return root;
};
const EACH = ['src', 'scripts', 'contracts/src', 'packages/one/src', 'contracts/scripts'].map((d) => `${d}/a.ts`);
const WHOLE = [...EACH, 'contracts/contract-sources.mjs', 'package.json'];

describe('the folders the product code lives in', () => {
  // RED WHEN: a member of the workspace, or a folder beside the members, is left out of what every census reads.
  it('are the service, the scripts, every member and what sits beside the contracts', () => {
    expect(productFiles(treeOf(WHOLE))).toEqual([...EACH, 'contracts/contract-sources.mjs'].sort());
    expect(productRoots(ROOT)).toEqual(
      expect.arrayContaining(['apps/web/src', 'apps/wallet/src', 'packages/core/src', 'packages/identity/src'])
    );
  });

  // RED WHEN: a folder that moved, or holds no code, is read as one with nothing to find.
  it('are refused by name when one is gone or holds no code', () => {
    for (const gone of EACH) {
      const dir = dirname(gone);
      const without = WHOLE.filter((f) => f !== gone);
      expect(() => productFiles(treeOf(without)), dir).toThrow(`${dir} gave no file to read`);
      expect(() => productFiles(treeOf([...without, `${dir}/notes.md`])), dir).toThrow(`${dir} gave no file to read`);
    }
    expect(() => productFiles(treeOf(EACH.concat('package.json')))).toThrow('contracts/contract-sources.mjs gave no');
  });

  // RED WHEN: a source folder called lib is passed over, or what a build wrote is read as source.
  it('are read whole but for what a build wrote beside a package.json and what was installed', () => {
    const root = treeOf([
      ...WHOLE,
      'packages/one/package.json',
      'packages/one/lib/a.js',
      'packages/one/src/lib/kept.ts',
      'packages/one/node_modules/x/index.js'
    ]);
    expect(productFiles(root, ['packages'])).toEqual(['packages/one/src/a.ts', 'packages/one/src/lib/kept.ts']);
  });
});
