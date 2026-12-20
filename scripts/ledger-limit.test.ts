/** The guard reads real compiled fixtures, flat and nested, and is watched refusing what it must refuse. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  assertLedgerLimit,
  LEDGER_LIMIT_TARGETS,
  type LedgerLimitTarget,
  limitRefusals,
  limitRefusalText,
  readPaths
} from './ledger-limit.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = 'contracts/fixtures/ledger-limit';
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/** Runs `check` over a throwaway tree holding one compiled contract made of the texts given. */
const inATree = (info: string, index: string, check: (tree: string, target: LedgerLimitTarget) => void): void => {
  const tree = mkdtempSync(join(tmpdir(), 'ledger-limit-'));
  try {
    const managed = 'contracts/managed-fixture';
    mkdirSync(join(tree, managed, 'compiler'), { recursive: true });
    mkdirSync(join(tree, managed, 'contract'), { recursive: true });
    writeFileSync(join(tree, managed, 'compiler/contract-info.json'), info);
    writeFileSync(join(tree, managed, 'contract/index.js'), index);
    check(tree, { label: 'fixture', managed, door: 'npm run compile:fixture' });
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
};
const compilerOf = (rel: string): unknown => {
  const info: unknown = JSON.parse(read(rel));
  return typeof info === 'object' && info !== null && 'compiler-version' in info ? info['compiler-version'] : undefined;
};
const fixture = (n: string) =>
  [read(`${FIXTURES}/${n}/contract-info.json`), read(`${FIXTURES}/${n}/index.js`)] as const;
const pathsOf = (n: string): readonly (readonly number[])[] => {
  let out: readonly (readonly number[])[] = [];
  inATree(...fixture(n), (tree, t) => {
    out = readPaths(tree, t.managed).map((f) => f.path);
  });
  return out;
};

describe('THE COMPILER NESTS THE TOP LEVEL PAST FIFTEEN FIELDS', () => {
  it('fifteen fields lie flat', () => {
    // RED WHEN: the compiler stops laying fifteen fields flat, which moves every reader's path.
    expect(pathsOf('fifteen')).toEqual(Array.from({ length: 15 }, (_, i) => [i]));
  });

  it('sixteen fields nest, field 0 included', () => {
    // RED WHEN: the compiler batches the top level another way.
    expect(pathsOf('sixteen')).toEqual([[0, 0], ...Array.from({ length: 15 }, (_, i) => [1, i])]);
  });

  it('twenty-four fields nest as nine and fifteen, and pass', () => {
    const want = [...Array.from({ length: 9 }, (_, i) => [0, i]), ...Array.from({ length: 15 }, (_, i) => [1, i])];
    // RED WHEN: the guard refuses a nested ledger, or reads a nested path short of a step.
    expect(pathsOf('twenty-four')).toEqual(want);
    inATree(...fixture('twenty-four'), (tree, t) => expect(limitRefusals(tree, [t])).toEqual([]));
  });
});

describe('THE GUARD REFUSES A PATH ITS TWO INSTRUMENTS PLACE APART', () => {
  it('refuses a field whose stated path is not the path its accessor reads', () => {
    const [info, index] = fixture('twenty-four');
    const moved = info.replace(/("name": "f12",\s*"index": \[)\s*1,\s*3\s*\]/u, '$11, 4]');
    expect(moved).not.toBe(info);
    inATree(moved, index, (tree, t) => {
      const refusals = limitRefusals(tree, [t]);
      // RED WHEN: a field one instrument places apart from the other passes the guard.
      expect(refusals.map((r) => r.kind)).toEqual(['instruments-disagree']);
      expect(refusals[0]?.detail).toContain('f12: contract-info says [1, 4], ledger() reads [1, 3]');
      expect(limitRefusalText(refusals)).toContain('NO DOOR RESOLVES THIS');
    });
  });

  it('refuses a flat statement over a nested artifact, and the reverse', () => {
    // RED WHEN: two artifacts of different shapes are read as one.
    inATree(read(`${FIXTURES}/fifteen/contract-info.json`), read(`${FIXTURES}/sixteen/index.js`), (tree, t) => {
      expect(() => readPaths(tree, t.managed)).toThrow(/two instruments disagree/u);
      expect(limitRefusals(tree, [t]).map((r) => r.kind)).toEqual(['instruments-disagree']);
    });
    inATree(read(`${FIXTURES}/sixteen/contract-info.json`), read(`${FIXTURES}/fifteen/index.js`), (tree, t) => {
      expect(() => readPaths(tree, t.managed)).toThrow(/two instruments disagree/u);
    });
  });

  it('names the compiler door when an artifact has simply not been built', () => {
    const refusals = limitRefusals(ROOT, [
      { label: 'Nowhere', managed: 'contracts/not-compiled-here', door: 'npm run compile:nowhere' }
    ]);
    // RED WHEN: a missing artifact is passed, or its refusal names no door.
    expect(refusals[0]?.kind).toBe('missing');
    expect(limitRefusalText(refusals)).toContain('Run npm run compile:nowhere');
  });

  it('cannot be disarmed by being given nothing to check', () => {
    // RED WHEN: an empty target list reads as a pass.
    expect(() => limitRefusals(ROOT, [])).toThrow(/ZERO artifacts/u);
  });

  it('THE FIXTURES WERE BUILT BY THE COMPILER THAT IS INSTALLED', () => {
    const installed = compilerOf('contracts/managed/compiler/contract-info.json');
    expect(typeof installed).toBe('string');
    for (const n of ['fifteen', 'sixteen', 'twenty-four']) {
      const built = compilerOf(`${FIXTURES}/${n}/contract-info.json`);
      // RED WHEN: the compiler moves and a fixture still measures the old one.
      expect({ n, built }).toEqual({ n, built: installed });
    }
  });
});

describe('the guard is WIRED IN, and every contract is under it', () => {
  it('vitest.config.ts really HOLDS the globalSetup value — read, not grepped', async () => {
    const wired = (await import('../vitest.config.ts')).default.test?.globalSetup;
    // RED WHEN: the guard is unwired from the suite.
    expect(Array.isArray(wired) ? wired : [wired]).toContain('./scripts/ledger-limit.globalSetup.ts');
  });

  it('THE WIRED MODULE ITSELF REFUSES — its default export, called, over a tree with no artifacts', async () => {
    const mod = await import('./ledger-limit.globalSetup.js');
    expect(typeof mod.default).toBe('function');
    // RED WHEN: the wired function no longer runs the guard.
    expect(() => mod.default(undefined, join(ROOT, 'scripts'))).toThrow(/THE BUILD DID NOT RUN/u);
  });

  it('every contract in the table is checked, each with the door that rebuilds it', () => {
    /* RED WHEN: a contract is dropped from the guard's targets, or a target names a folder no compile writes. */
    expect(LEDGER_LIMIT_TARGETS.map((t) => [t.label, t.managed, t.door])).toEqual([
      ['ConfidentialAccount', 'contracts/managed', 'npm run compact:fast'],
      ['Vault', 'contracts/managed-vault', 'npm run compact:fast'],
      ['PrivateRegistry', 'contracts/managed-registry', 'npm run compact:fast']
    ]);
    const pkg: unknown = JSON.parse(read('package.json'));
    const scripts = new Map(
      typeof pkg === 'object' &&
        pkg !== null &&
        'scripts' in pkg &&
        typeof pkg.scripts === 'object' &&
        pkg.scripts !== null
        ? Object.entries(pkg.scripts)
        : []
    );
    for (const t of LEDGER_LIMIT_TARGETS) {
      const named = /^npm run ([A-Za-z0-9:_-]+)$/u.exec(t.door)?.[1];
      // RED WHEN: a door names a command package.json does not define.
      expect({ door: t.door, defined: named !== undefined && typeof scripts.get(named) === 'string' }).toEqual({
        door: t.door,
        defined: true
      });
    }
  });

  it("THE REAL CONTRACTS' PATHS AGREE — the live default, no arguments", () => {
    // RED WHEN: a contract this repository compiles states a field's path two ways.
    expect(() => assertLedgerLimit(ROOT)).not.toThrow();
  });
});
