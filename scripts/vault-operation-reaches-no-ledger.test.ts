/**
 * The page's vault operations never load the note index or a ledger package, since the page carries no ledger: every
 * run-time import from them is parsed, by the page's own build parser, and followed.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

import { exportTarget, SOURCE_CONDITION } from './package-exports.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const NOTE_INDEX = 'packages/core/src/midnight/note-index.ts';
const LEDGER_PACKAGES = /^@midnightntwrk\/ledger-v\d+$/u;
const PROTOCOL = '@midnightntwrk/midnight-js-protocol';
/** The files that create a vault and move money in and out of it from the page. */
const VAULT_OPERATIONS = [
  'vault-step-reads',
  'vault-fundable-here',
  'vault-created-and-started',
  'vault-private-deposit',
  'vault-public-deposit',
  'vault-payment-in-flight',
  'vault-payment-settled',
  'vault-notes-here',
  'vault-pay-privately-and-merge',
  'vault-public-payout',
  'check-what-this-browser-sent'
].map((f) => `packages/web-shared/src/${f}.ts`);

/** Every specifier a file loads at run time: static imports, re-exports, side-effect imports and dynamic imports. */
const loadedSpecifiers = (text: string, name = 'source.ts'): string[] => {
  const { module } = parseSync(name, text);
  const found: string[] = [];
  for (const i of module.staticImports) {
    /* An import whose every name is a type is erased; one with no names at all loads the file. */
    if (i.entries.length === 0 || i.entries.some((e) => !e.isType)) found.push(i.moduleRequest.value);
  }
  for (const x of module.staticExports) {
    for (const e of x.entries) if (e.moduleRequest !== null && !e.isType) found.push(e.moduleRequest.value);
  }
  for (const d of module.dynamicImports) {
    const literal = /^(['"`])([^'"`$]*)\1$/u.exec(text.slice(d.moduleRequest.start, d.moduleRequest.end));
    if (literal !== null) found.push(literal[2]!);
  }
  return found;
};

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

interface Sources {
  isFile(path: string): boolean;
  read(path: string): string;
}
const onDisk: Sources = {
  isFile: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => readFileSync(path, 'utf8')
};

const resolveRelative = (sources: Sources, from: string, specifier: string): string | null => {
  const base = resolve(dirname(from), specifier);
  const stem = base.replace(/\.(?:js|mjs|jsx)$/u, '');
  return (
    [`${stem}.ts`, `${stem}.tsx`, base, `${base}.ts`, join(base, 'index.ts')].find((p) => sources.isFile(p)) ?? null
  );
};

/** The workspace packages whose files the walk goes into, as it goes into a relative import. */
const SHARED_PACKAGES = /^(vaults-core|vaults-contracts|vaults-wallet)\/(.+)$/u;

/**
 * The file a shared package's name means, read off that package's `exports` and the condition that gives its source.
 * `null` for any other package.
 */
const resolveShared = (sources: Sources, specifier: string): string | null => {
  const [, name, subpath] = SHARED_PACKAGES.exec(specifier) ?? [];
  if (name === undefined || subpath === undefined) return null;
  const root = join(REPO, 'node_modules', name);
  const { exports }: { exports?: unknown } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const target = exportTarget(exports, `./${subpath}`, [SOURCE_CONDITION, 'import', 'default']);
  const found =
    target === undefined ? null : resolveRelative(sources, join(realpathSync(root), 'package.json'), target);
  if (found !== null) return found;
  throw new Error(`${specifier} names no file of ${name}, so the walk cannot follow it`);
};

/** Every file and every package reached from `entry`, following only what loads at run time. */
const reachedFrom = (entry: string, root = REPO, sources = onDisk): { files: Set<string>; packages: Set<string> } => {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [resolve(root, entry)];
  while (queue.length > 0) {
    const file = queue.pop()!;
    const name = relative(root, file).replace(/\\/gu, '/');
    if (files.has(name)) continue;
    files.add(name);
    if (!/\.(?:ts|tsx|js|mjs)$/u.test(file) || name.includes('node_modules/')) continue;
    for (const specifier of loadedSpecifiers(sources.read(file), file)) {
      const shared = resolveShared(sources, specifier);
      if (shared === null && !specifier.startsWith('.')) {
        packages.add(specifier);
        continue;
      }
      const next = shared ?? resolveRelative(sources, file, specifier);
      if (next !== null) queue.push(next);
    }
  }
  return { files, packages };
};

/** Each entry of the installed protocol package whose own files load a ledger package, read off its exports and dist. */
const protocolEntriesLoadingALedger = (): Set<string> => {
  const root = join(REPO, 'node_modules', PROTOCOL);
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const entries = isRecord(manifest) && isRecord(manifest.exports) ? manifest.exports : {};
  const found = new Set<string>();
  for (const [subpath, target] of Object.entries(entries)) {
    const file = typeof target === 'string' ? target : isRecord(target) ? (target.import ?? target.default) : undefined;
    if (typeof file !== 'string' || !file.endsWith('.js')) continue;
    if (![...reachedFrom(file, root).packages].some((p) => LEDGER_PACKAGES.test(p))) continue;
    found.add(subpath === '.' ? PROTOCOL : `${PROTOCOL}/${subpath.slice(2)}`);
  }
  return found;
};
const LEDGER_ENTRIES = protocolEntriesLoadingALedger();

/** Whether loading `specifier` loads a ledger: a ledger package, or an entry of the protocol package that loads one. */
const loadsALedger = (specifier: string): boolean => LEDGER_PACKAGES.test(specifier) || LEDGER_ENTRIES.has(specifier);

describe("the page's vault operations and the ledger", () => {
  it.each(VAULT_OPERATIONS)(
    'NOTHING %s LOADS, DIRECTLY OR THROUGH ANOTHER FILE, IS THE NOTE INDEX OR A LEDGER PACKAGE',
    (entry) => {
      const { files, packages } = reachedFrom(entry);
      expect(files.has(entry)).toBe(true);
      expect(
        [...files].filter((f) => f === NOTE_INDEX),
        'the note index loads the ledger, which the page does not carry: ask the vault worker instead'
      ).toEqual([]);
      expect([...packages].filter(loadsALedger)).toEqual([]);
    }
  );

  it('THE SAME WALK FROM THE VAULT WORKER DOES REACH THE NOTE INDEX AND A LEDGER PACKAGE, so the walk is not blind', () => {
    const { files, packages } = reachedFrom('packages/web-shared/src/vault-worker-entry.ts');
    expect(files.has(NOTE_INDEX)).toBe(true);
    expect([...packages].some(loadsALedger)).toBe(true);
    // RED WHEN the protocol package is read blind: each entry below loads a ledger, and its errors entry loads none.
    const entries = ['', '/prove', '/transaction', '/v8', '/v8/engine', '/v9'].map((e) => `${PROTOCOL}${e}`);
    expect([...entries, '@midnightntwrk/ledger-v9'].filter((p) => !loadsALedger(p))).toEqual([]);
    expect(loadsALedger(`${PROTOCOL}/errors`)).toBe(false);
  });

  // The dynamic-import keyword is spelt in two halves below, so the repository's own import walker does not read
  // these sample lines as imports of files that do not exist.
  const DYN = 'imp' + 'ort';

  it('follows a route through other files, and not one that is only a type', () => {
    const tree: Record<string, string> = {
      '/t/a.ts': "import { b } from './b.js';\nimport type { Erased } from './erased.js';",
      '/t/b.ts': "export * from './c/index.js';",
      '/t/c/index.ts': `export async function later() { return ${DYN}('../target.js'); }`,
      '/t/target.ts': '',
      '/t/erased.ts': "import './only-through-a-type.js';",
      '/t/only-through-a-type.ts': ''
    };
    const inMemory: Sources = { isFile: (p) => p in tree, read: (p) => tree[p]! };
    const { files } = reachedFrom('a.ts', '/t', inMemory);
    expect([...files].sort()).toEqual(['a.ts', 'b.ts', 'c/index.ts', 'target.ts']);
  });

  it('reads each kind of import, and passes over an erased one, a comment and a string', () => {
    expect(
      loadedSpecifiers(
        [
          "import { a } from './static.js';",
          "import x, { y } from './default-and-named.js';",
          'import {',
          '  z,',
          "} from './multi-line.js';",
          "import type { B } from './erased.js';",
          "import { type Only } from './erased-inline.js';",
          "import { type T, v } from './mixed.js';",
          "export type { C } from './erased-too.js';",
          "export { c } from './re-exported.js';",
          "export * from './every-export.js';",
          "import './side-effect.js';",
          `const d = await ${DYN}('./dynamic.js');`,
          'const e = await import(`./template.js`);',
          `// served under /artefacts/vault/* and then ${DYN}('./in-a-line-comment.js')`,
          "const s = '/artefacts/vault/*'; const t = \"import('./in-a-string.js')\";",
          `/* ${DYN}('./in-a-block-comment.js') */`
        ].join('\n')
      ).sort()
    ).toEqual([
      './default-and-named.js',
      './dynamic.js',
      './every-export.js',
      './mixed.js',
      './multi-line.js',
      './re-exported.js',
      './side-effect.js',
      './static.js',
      './template.js'
    ]);
  });
});
