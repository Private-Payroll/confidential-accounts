/**
 * Checks no module on the product path names a simulated implementation in code, so `wiring()` stays the one place that chooses.
 * It reads the source, comments and strings blanked, because where a decision is taken is a fact no bundle can answer.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/* Imported so the last tests assert on the object the product is handed, not on the text that built it. */
import { MidnightCommitments } from '../midnight/commitments.js';
import { wiring } from './selection.js';

/** The item at a place in a list; an item that is not there fails the test here rather than being read through. */
const itemAt = <T>(xs: readonly T[], i: number): T => {
  const x = xs[i];
  if (x === undefined) throw new Error(`expected an item at place ${i}, and the list holds ${xs.length}`);
  return x;
};

const SRC = fileURLToPath(new URL('..', import.meta.url));
/* The browser code both web applications share is a package of its own, and ships like `src/`. */
const SHARED = fileURLToPath(new URL('../../packages/web-shared/src', import.meta.url));

const NAMES = /Simulated(Ledger|ProofSystem|Commitments)/;

/** The seam a test hands the entry point its own boundary through; only the file that defines it may name it. */
const THE_SEAM = /handInWiring/;

const SEAM_DEFINER = 'wiring/handed-in.ts';

/** The files allowed to name a simulated implementation: the ones that define them. */
const ALLOWED = new Set(['core/commitment-scheme.ts', 'core/ledger.ts', 'core/proof-system.ts']);

/**
 * Blanks block comments, line comments, then quoted strings, keeping every newline so a reported file:line stays true.
 * No string pass may cross a newline, or one prose apostrophe or stray backtick hides the code up to the next one.
 */
const blank = (m: string): string => m.replace(/[^\n]/g, ' ');

const stripped = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, blank)
    .replace(/(?<![A-Za-z0-9_$)\]])(['"])(?:\\.|(?!\1)[^\n\\])*\1/g, blank)
    .replace(/`(?:\\.|[^`\\\n])*`/g, blank);

const sources = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      /* A folder named `testing` holds what tests build their worlds from, and no module the product runs reaches it. */
      if (name !== 'testing') out.push(...sources(full));
      continue;
    }
    if (!/\.tsx?$/.test(name)) continue;
    /* Tests and `testing/` are left out: a test names its own world, which is not a hidden second decision. */
    if (/\.test\.tsx?$/.test(name)) continue;
    out.push(full);
  }
  return out;
};

describe('one wiring point', () => {
  const files = [...sources(SRC), ...sources(SHARED)];

  it('read the tree it thinks it read', () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files.map((f) => relative(SRC, f))).toContain('wiring/selection.ts');
    /* RED WHEN the shared browser package drops out of the walk. */
    expect(files.map((f) => relative(SHARED, f))).toContain('vault-worker-entry.ts');
  });

  /** The positive control is on the detector: fixed text through the same `stripped` pass and pattern the walk uses. */
  it('the search can see a simulated implementation when there is one to see', () => {
    const written = [
      "import { SimulatedLedger } from '../core/ledger.js';",
      'const l = new SimulatedProofSystem();',
      'export const scheme = SimulatedCommitments;'
    ];
    for (const line of written) {
      expect(NAMES.test(stripped(line)), `the walk cannot see: ${line}`).toBe(true);
    }
    /* The negative half: a name in prose must not be reported, or the allow-list gets widened to silence it. */
    expect(NAMES.test(stripped('/* SimulatedLedger is the test double. */'))).toBe(false);
    expect(NAMES.test(stripped("const why = 'SimulatedLedger';"))).toBe(false);
  });

  /** RED WHEN the selector, held to the walk's rule like any other file, names a simulated implementation again. */
  it('the selector names no simulated implementation at all', () => {
    const code = stripped(readFileSync(join(SRC, 'wiring/selection.ts'), 'utf8'));
    expect(
      NAMES.test(code),
      'the selector reaches a simulated implementation again; the product selects the chain ' +
        'and the simulated set is a test double'
    ).toBe(false);
  });

  /** A control that costs something: the cascade on a fixture, on the real tree, and proof the fix did not just blank less. */
  it('a prose apostrophe does not blind the search, on a fixture and on the tree', () => {
    /* RED WHEN two prose apostrophes in JSX open and close a string that blanks the code between them. */
    const fixture = [
      "      <p>Your company's payroll is ready.</p>", // opens, under the old pattern
      '      <span>Nothing here should disappear.</span>',
      '      {rows.map(r => (',
      '        <Row key={r.id} />',
      '      ))}',
      '      const found = new SimulatedLedger(SimulatedCommitments);',
      '      <span>Nor should this.</span>',
      '      {done ? <Ok /> : <Wait />}',
      "      <p>and it doesn't close until here.</p>" // closes, under the old pattern
    ].join('\n');
    const seen = stripped(fixture);

    /* The line the guard exists to find is READ, not blanked. */
    expect(seen.split('\n')[5]).toContain('new SimulatedLedger(');
    expect(NAMES.test(itemAt(seen.split('\n'), 5))).toBe(true);

    /*
     * And `blank`'s promise still holds: same number of lines, same columns, so
     * the `file:line` this test would print names the line it means.
     */
    expect(seen.split('\n')).toHaveLength(fixture.split('\n').length);
    expect(seen).toHaveLength(fixture.length);

    /* The negative control: a name inside a genuine literal is a mention and must stay blanked. */
    const literals = [
      "const label = 'SimulatedLedger';",
      'const other = "SimulatedProofSystem";',
      'const tpl = `a template naming SimulatedCommitments`;',
      "const esc = 'it\\'s a SimulatedLedger by name only';",
      '/* a block comment naming SimulatedLedger */',
      '  // a line comment naming SimulatedProofSystem'
    ];
    for (const line of literals) {
      expect(NAMES.test(stripped(line)), `still blanked: ${line}`).toBe(false);
    }
    /* And the sanity of that loop: the same names ARE found when they are code. */
    expect(NAMES.test(stripped('const l = new SimulatedLedger(x);'))).toBe(true);

    /* RED WHEN a backtick in a string, in a trailing `//` comment, or alone opens a template that hides the code after it. */
    const cascades = [
      [
        "  const hint = 'press ` for the console';",
        '  const evil = new SimulatedLedger(SimulatedCommitments);',
        "  const tail = 'and ` again';"
      ],
      [
        '  const a = 1; // press ` to open',
        '  const evil = new SimulatedProofSystem();',
        '  const b = 2; // and ` again'
      ],
      ['  const a = 1; // a stray ` here', '  const evil = new SimulatedCommitments();', '  const c = 3;'],
      /* RED WHEN the quote pass may cross a newline; the space before the quote keeps the lookbehind out of this case. */
      [
        '  const label = <p>status: "open</p>;',
        '  const evil = new SimulatedLedger(SimulatedCommitments);',
        '  const other = <p>and "closed</p>;'
      ]
    ];
    for (const plant of cascades) {
      const middle = itemAt(stripped(plant.join('\n')).split('\n'), 1);
      expect(NAMES.test(middle), `a stray delimiter blinded the line after: ${plant[0]}`).toBe(true);
    }

    /* RED WHEN the quote pass's lookbehind goes: code between two prose apostrophes on one line is then hidden. */
    const oneLine = "      <p>the company's {new SimulatedLedger(x)} isn't ready</p>";
    expect(NAMES.test(stripped(oneLine)), 'a prose apostrophe blanked code on its own line').toBe(true);

    /* A multi-line template's interior is read as code, the fail-open direction, pinned so a change meets it as a choice. */
    const template = ['const q = `', '  SELECT * FROM t', '`;'].join('\n');
    expect(stripped(template).split('\n')[1]).toBe('  SELECT * FROM t');

    /* RED WHEN a quote may run across lines again: the share of quote-free code lines these files keep falls below .90. */
    for (const rel of ['core/assets.ts', 'db/company-store/sessions.ts', 'db/migrate.ts']) {
      const text = readFileSync(join(SRC, rel), 'utf8');
      const raw = text.split('\n');
      const seenLines = stripped(text).split('\n');
      let counted = 0;
      let kept = 0;
      raw.forEach((line, i) => {
        if (line.trim() === '') return;
        if (/['"`]/.test(line)) return;
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        counted += 1;
        if (seenLines[i] === line) kept += 1;
      });
      expect(counted, `${rel} has quoteless code lines to measure`).toBeGreaterThan(50);
      expect(
        kept / counted,
        `${rel}: the search can only read ${kept} of ${counted} quoteless code lines`
      ).toBeGreaterThan(0.9);
    }
  });

  /** The seam is searched by the same walk: a shipped module handing in its own boundary would bring the test double back. */
  it('no shipped module takes the seam that hands a test its own boundary', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).split('\\').join('/');
      if (rel === SEAM_DEFINER) continue;
      const code = stripped(readFileSync(file, 'utf8'));
      code.split('\n').forEach((line, i) => {
        if (THE_SEAM.test(line)) offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
      });
    }
    expect(
      offenders,
      `these hand the entry point a boundary implementation from the product path, which is ` +
        `the rehearsal coming back through a door marked for tests:\n${offenders.join('\n')}`
    ).toEqual([]);

    /* The control: the walk can see the name when a module speaks it. */
    expect(THE_SEAM.test(stripped('handInWiring(mySet);'))).toBe(true);
    /* And the definer is in the walk, so the exemption above is doing work. */
    expect(files.map((f) => relative(SRC, f).split('\\').join('/'))).toContain(SEAM_DEFINER);
  });

  it('no other file on the product path names a simulated implementation in code', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).split('\\').join('/');
      if (ALLOWED.has(rel)) continue;
      const code = stripped(readFileSync(file, 'utf8'));
      code.split('\n').forEach((line, i) => {
        if (NAMES.test(line)) offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
      });
    }
    /* The message names a second selection, not a banned word: the fix is to take what it needs from `wiring()`. */
    expect(
      offenders,
      `these reach a simulated implementation directly instead of through wiring():\n${offenders.join('\n')}`
    ).toEqual([]);
  });

  /** Import and export specifiers read from the raw source, since `stripped` blanks every import path. */
  const specifiers = (text: string): string[] =>
    [...text.matchAll(/^\s*(?:import|export)[\s\S]*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]!);

  it('the selector does not import these named modules, and the build is what covers the ' + 'rest', () => {
    /*
     * RED WHEN the selector imports a module that builds a chain ledger, which puts `node:fs` and the contract runtime in the page.
     * It reads import and export specifiers only: a side-effect, dynamic or re-exported import is not seen.
     */
    const found = specifiers(readFileSync(join(SRC, 'wiring/selection.ts'), 'utf8'));
    const banned = found.filter(
      (spec) =>
        spec === './chain.js' || spec === './product.js' || spec === './deployment.js' || spec.startsWith('node:')
    );
    expect(
      banned,
      `the module the page loads imports ${banned.join(', ')}, and anything that carries a ` +
        'ledger puts a filesystem and the contract runtime into a browser bundle'
    ).toEqual([]);

    /* The control: the specifiers read include the selector's own scheme import, so the check above is reading imports. */
    expect(
      found,
      'the selector no longer takes its scheme from the contract, so the check above is ' +
        'reading a file whose imports it cannot see'
    ).toContain('../midnight/commitments.js');

    /* And the pattern refuses a banned specifier when there is one to refuse. */
    expect(specifiers("import { chainWiring } from './chain.js';\n")).toEqual(['./chain.js']);
  });

  /** The object the product is handed is the chain selection with the contract's scheme; a text check cannot see a rebinding. */
  it("the OBJECT the product is handed is the chain selection and the contract's scheme", () => {
    const chosen = wiring();
    /* One object, not a fresh one per call - otherwise identity means nothing. */
    expect(wiring()).toBe(chosen);
    expect(chosen.name).toBe('chain');
    /* Identity, not equality: a copy that answers the same today is a second definition. */
    expect(chosen.commitments).toBe(MidnightCommitments);
  });

  /** The page's selector holds no deployment, so asking it for a ledger refuses with words that name what is missing. */
  it('asking the selector for a ledger refuses, and names what is missing', () => {
    const chosen = wiring();
    expect(() => chosen.createLedger()).toThrow(/has not resolved a deployment/);
    expect(() => chosen.createProofSystem()).toThrow(/has not resolved a deployment/);
    for (const fact of ['contract', 'indexer', 'node', 'proof server']) {
      expect(() => chosen.createLedger()).toThrow(new RegExp(fact));
    }
  });
});
