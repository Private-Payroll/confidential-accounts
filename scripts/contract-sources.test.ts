/** The contract's source list, every reader of it seeing an edit made only in a module, and the version built on it.
 * Fixtures are written to a temporary folder, never into contracts/. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONTRACT_TABLE,
  contractSources,
  contractSourceText,
  moduleStateOf,
  tableRefusals
} from 'vaults-contracts/contract-sources';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { COMPACTC_REPORTS } from '../.github/checks/toolchain.mjs';
import { codeHash, compilerPin, current, partHash, parts } from './contract-version.mjs';
import { scanSourceFile } from './disclose-scan.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAIN = 'contracts/src/Main.compact';
let root = '';
const put = (rel: string, text: string): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return 'no refusal';
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'contract-sources-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the list is read off the source, by the three statements the compiler takes a file from', () => {
  it("reads import and include by path, found from the importing file's folder, each file once, main first", () => {
    put(
      MAIN,
      'import CompactStandardLibrary;\n// import "modules/Gone";\nimport "modules/A";\ninclude "frag";\nimport\n  "modules/B";\n'
    );
    put('contracts/src/modules/A.compact', 'module A { import CompactStandardLibrary; import "B"; }\n');
    put('contracts/src/modules/B.compact', 'module B { import CompactStandardLibrary; }\n');
    put('contracts/src/frag.compact', 'circuit f(): [] {}\n');
    expect(contractSources(root, MAIN)).toEqual([
      MAIN,
      'contracts/src/modules/A.compact',
      'contracts/src/modules/B.compact',
      'contracts/src/frag.compact'
    ]);
  });

  it.each([
    ['a bare module name', 'import M;'],
    ['a selective import', 'import { f } from "modules/M";'],
    ['a prefixed import', 'import "modules/M" prefix P_;'],
    ['an include by name', 'include M;']
  ])('refuses %s at its file and line', (_what, stmt) => {
    put(MAIN, `import CompactStandardLibrary;\n${stmt}\n`);
    put('contracts/src/modules/M.compact', 'module M { }\n');
    put('contracts/src/M.compact', 'module M { }\n');
    expect(refusal(() => contractSources(root, MAIN))).toMatch(
      new RegExp(`^${MAIN}:2: .*write it as import "<path>";`)
    );
  });

  it('refuses an absolute path, a path leaving contracts/src, a missing file and a cycle, each by name', () => {
    put(MAIN, 'import "/tmp/M";\n');
    expect(refusal(() => contractSources(root, MAIN))).toMatch(/Main\.compact:1: .*absolute path/);
    put(MAIN, 'import "../M";\n');
    expect(refusal(() => contractSources(root, MAIN))).toMatch(
      /reaches contracts\/M\.compact, outside contracts\/src\//
    );
    put(MAIN, 'import "modules/Gone";\n');
    expect(refusal(() => contractSources(root, MAIN))).toMatch(
      /modules\/Gone\.compact is not on disk \(brought in by contracts\/src\/Main\.compact\)/
    );
    put(MAIN, 'import "modules/C";\n');
    put('contracts/src/modules/C.compact', 'module C { import "../Main"; }\n');
    expect(refusal(() => contractSources(root, MAIN))).toMatch(/break the cycle/);
  });

  it('the two contracts today: each main file, then its modules in import order', () => {
    const m = (n: string) => `contracts/src/modules/${n}.compact`;
    expect(contractSources(ROOT, 'contracts/src/ConfidentialAccount.compact')).toEqual([
      'contracts/src/ConfidentialAccount.compact',
      m('Seats'),
      m('Commitments'),
      m('Policy'),
      m('RunInterface'),
      m('SecretLinks'),
      m('Grants'),
      m('Notes')
    ]);
    expect(contractSources(ROOT, 'contracts/src/Vault.compact')).toEqual([
      'contracts/src/Vault.compact',
      m('RunInterface'),
      m('Notes'),
      m('Seats'),
      m('SecretCopies'),
      m('SecretLinks')
    ]);
  });
});

describe("an edit made only in a module is seen by every reader of the contract's source", () => {
  const MODULE = 'contracts/src/modules/Part.compact';
  const moduleWith = (body: string): string =>
    `module Part {\n  import CompactStandardLibrary;\n  export circuit part(x: Field): Field {\n    ${body}\n  }\n}\n`;
  beforeEach(() => {
    put(
      MAIN,
      'import CompactStandardLibrary;\nimport "modules/Part";\nexport circuit c(x: Field): Field {\n  return part(x);\n}\n'
    );
    put(MODULE, moduleWith('return x;'));
  });

  it('the version fingerprint changes', () => {
    const before = partHash(root, MAIN);
    put(MODULE, moduleWith('return x + 1;'));
    expect(partHash(root, MAIN)).not.toBe(before);
  });

  it('the disclose scan finds the site, in the module, and in the circuit that calls it', () => {
    expect(scanSourceFile(root, MAIN).find((c) => c.name === 'c')?.discloses).toEqual([]);
    put(MODULE, moduleWith('return disclose(x);'));
    const c = scanSourceFile(root, MAIN).find((b) => b.name === 'c');
    expect(c?.discloses).toEqual([{ file: MODULE, line: 4, text: 'x', via: ['part'] }]);
  });

  it('the text the source-reading tests search holds the module', () => {
    put(MODULE, moduleWith('return x + 7;'));
    expect(contractSourceText(root, MAIN)).toContain('return x + 7;');
  });
});

describe('a module stays a helper', () => {
  it('no file either contract brings in, past its main file, declares state or reaches the kernel', () => {
    for (const main of ['contracts/src/ConfidentialAccount.compact', 'contracts/src/Vault.compact']) {
      for (const f of contractSources(ROOT, main).slice(1))
        expect(moduleStateOf(readFileSync(join(ROOT, f), 'utf8'), f)).toEqual([]);
    }
  });

  it('names, at its line, a module that declares a ledger field or a witness, or reaches the kernel or money', () => {
    const text =
      'module M {\n  // ledger x: Field; witness w(): Field; in a comment is prose\n  export ledger hidden: Uint<64>;\n' +
      '  witness w(): Bytes<32>;\n  circuit k(): Bytes<32> { return kernel.self().bytes; }\n  circuit r(): [] { receiveUnshielded(t, 1); }\n}\n';
    expect(moduleStateOf(text, 'contracts/src/modules/M.compact')).toEqual([
      'contracts/src/modules/M.compact:3: declares a ledger field; keep it in the main file',
      'contracts/src/modules/M.compact:4: declares a witness; keep it in the main file',
      'contracts/src/modules/M.compact:5: reaches the kernel; keep it in the main file',
      'contracts/src/modules/M.compact:6: calls a circuit that moves money or reads the caller; keep it in the main file'
    ]);
  });

  it('names every call that moves money or reads the caller, and never a word inside a string', () => {
    const calls = [
      'receiveUnshielded',
      'sendUnshielded',
      'mintUnshieldedToken',
      'receiveShielded',
      'sendShielded',
      'sendImmediateShielded',
      'mintShieldedToken',
      'mergeCoin',
      'mergeCoinImmediate',
      'createZswapInput',
      'createZswapOutput',
      'ownPublicKey'
    ];
    for (const c of calls) {
      expect(moduleStateOf(`module M {\n  circuit x(): [] { ${c}(a); }\n}\n`, 'M.compact'), c).toHaveLength(1);
    }
    const quoted =
      'module M {\n  circuit x(): [] { assert(y, "no kernel. here, no ledger z, no witness w, no ownPublicKey(a)"); }\n}\n';
    expect(moduleStateOf(quoted, 'M.compact')).toEqual([]);
  });
});

describe('a contract that brings nothing in keeps the version it always had', () => {
  it('a one-file list fingerprints as that one file, so no recorded version changes', () => {
    put('contracts/src/Solo.compact', 'import CompactStandardLibrary;\nexport circuit s(): [] {}\n');
    expect(partHash(root, 'contracts/src/Solo.compact')).toBe(codeHash(join(root, 'contracts/src/Solo.compact')));
  });

  it('a contract that brings modules in fingerprints them all, not its main file alone', () => {
    for (const main of ['contracts/src/ConfidentialAccount.compact', 'contracts/src/Vault.compact']) {
      expect(contractSources(ROOT, main).length).toBeGreaterThan(1);
      expect(partHash(ROOT, main)).not.toBe(codeHash(join(ROOT, main)));
    }
  });
});

describe('the contract table refuses a row it cannot be read by', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    source: 'contracts/src/A.compact',
    compiled: 'contracts/managed-a',
    name: 'A',
    builtFrom: ['a'],
    links: {},
    ...over
  });

  it('accepts the table as it stands, and a sound table', () => {
    expect(tableRefusals(CONTRACT_TABLE)).toEqual([]);
    expect(
      tableRefusals({
        a: row(),
        b: row({
          source: 'contracts/src/B.compact',
          compiled: 'contracts/managed-b',
          name: 'B',
          builtFrom: ['b', 'a', 'witnesses'],
          links: { A: 'a' }
        })
      })
    ).toEqual([]);
  });

  it('names a missing field, a builtFrom without the row itself or naming no row, a link out of order, and a folder held twice', () => {
    /* RED WHEN: a malformed row is taken as it is, so a reader drops a part it does not know or compiles in the wrong order. */
    expect(tableRefusals({ a: row({ compiled: '' }) })).toEqual(['a: compiled is missing or empty']);
    expect(tableRefusals({ a: row({ builtFrom: ['witnesses'] }) })).toEqual([
      'a: builtFrom leaves out the contract itself'
    ]);
    expect(tableRefusals({ a: row({ builtFrom: ['a', 'acount'] }) })).toEqual([
      'a: builtFrom names acount, which is no row'
    ]);
    expect(
      tableRefusals({
        a: row({ links: { B: 'b' } }),
        b: row({ source: 'contracts/src/B.compact', compiled: 'contracts/managed-b', builtFrom: ['b'] })
      })
    ).toEqual(['a: links B to b, which is not a row compiled before it']);
    expect(tableRefusals({ a: row(), b: row({ source: 'contracts/src/B.compact', builtFrom: ['b'] }) })).toEqual([
      'compiled contracts/managed-a is held by two rows'
    ]);
    expect(tableRefusals({ a: row({ links: undefined }) })).toEqual(['a: links is missing']);
  });

  it('stops every reader at once when the table itself is malformed', async () => {
    /* RED WHEN: a malformed table loads, so each reader goes on with a row it cannot read. */
    const dir = mkdtempSync(join(tmpdir(), 'contract-table-'));
    try {
      copyFileSync(
        fileURLToPath(new URL('../contracts/contract-sources.mjs', import.meta.url)),
        join(dir, 'contract-sources.mjs')
      );
      const malformed = { ...CONTRACT_TABLE, registry: { ...CONTRACT_TABLE.registry, builtFrom: ['registri'] } };
      writeFileSync(join(dir, 'contract-table.json'), JSON.stringify(malformed));
      await expect(import(join(dir, 'contract-sources.mjs'))).rejects.toThrow(
        /contract table is malformed[\s\S]*registry: builtFrom/u
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the compiler part follows the pin', () => {
  const here = fileURLToPath(new URL('..', import.meta.url));
  const dir = CONTRACT_TABLE.registry.compiled;
  /** A copy of the contracts and the pin file, with the pin's compiler version rewritten as given. */
  const aCopy = (pin: (text: string) => string): string => {
    const copy = mkdtempSync(join(tmpdir(), 'contract-compiler-pin-'));
    for (const f of [
      ...new Set(Object.values(CONTRACT_TABLE).flatMap((c) => contractSources(here, c.source))),
      'contracts/src/witnesses.ts',
      '.github/checks/toolchain.mjs'
    ]) {
      mkdirSync(dirname(join(copy, f)), { recursive: true });
      const text = readFileSync(join(here, f), 'utf8');
      writeFileSync(join(copy, f), f.endsWith('toolchain.mjs') ? pin(text) : text);
    }
    mkdirSync(join(copy, dir), { recursive: true });
    return copy;
  };
  const pinned = (version: string) => (text: string) =>
    text.replace(/COMPACTC_VERSION = '[^']+'/u, `COMPACTC_VERSION = '${version}'`);

  it('gives two pins two compiler parts, so keys built by the other compiler are not current', () => {
    const other = COMPACTC_REPORTS.replace(/\d+$/u, (n) => String(Number(n) + 1));
    const [a, b] = [aCopy(pinned(COMPACTC_REPORTS)), aCopy(pinned(other))];
    try {
      // RED WHEN: the compiler part is read from anything but the pin, so every pin gives the same part.
      expect([compilerPin(a), compilerPin(b)]).toEqual([COMPACTC_REPORTS, other]);
      expect(parts(a).compiler).not.toBe(parts(b).compiler);
      execFileSync('node', [
        fileURLToPath(new URL('./contract-version.mjs', import.meta.url)),
        '--root',
        a,
        '--record',
        dir
      ]);
      writeFileSync(join(b, dir, '.keys-version'), readFileSync(join(a, dir, '.version')));
      expect(current(a, dir)).toBe(0);
      // RED WHEN: keys recorded under one compiler count as current under another.
      expect(current(b, dir, '.keys-version')).toBe(1);
    } finally {
      for (const r of [a, b]) rmSync(r, { recursive: true, force: true });
    }
  });

  it('refuses a copy whose pin file names no compiler', () => {
    const copy = aCopy((text) => text.replace(/export const COMPACTC_REPORTS\b/u, 'const COMPACTC_REPORTS'));
    try {
      // RED WHEN: a missing pin is read as some fixed value instead of refused.
      expect(() => parts(copy)).toThrow(/exports no COMPACTC_REPORTS/u);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
