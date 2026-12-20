/**
 * Checks every read of a vault's public balance goes through the one reader, `publicHoldingsOf`, over the latest contract state.
 * It reads the source because a second way in (the indexer's balance query, or a new walk over a balance map) is not an import.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/* Every tree that ships code: the product, its operator doors, the wallet and the shared library. */
const WALKED = ['src', 'scripts', 'apps', 'packages'];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx|mts|js|mjs)$/u.test(name) && !/\.test\.(ts|tsx|mts|js|mjs)$/u.test(name)) out.push(path);
  }
  return out;
}

/** The code of a file without its comments, so a sentence about the old query is not read as a call to it. */
const codeOf = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '')
    .replace(/\s\/\/\s.*$/gmu, '');

const isTreeNode = (n: unknown): n is Record<string, unknown> => typeof n === 'object' && n !== null;

/**
 * A file with every string blanked to spaces of the same length, so a phrase key or a sentence is not read as a property read.
 * Kept: code inside a template's `${...}` and a string naming a property (`state['balance']`, `{ 'balance': b }`), each a read.
 */
function withoutStrings(file: string, text: string): string {
  const parsed = parseSync(file.replace(/\.(m?ts|mjs)$/u, '.ts'), text);
  if (parsed.errors.length > 0) throw new Error(`${file} did not parse: ${parsed.errors[0]!.message}`);
  const spans: [number, number][] = [];
  const visit = (n: unknown, parent: Record<string, unknown> | null): void => {
    if (Array.isArray(n)) {
      n.forEach((x) => visit(x, parent));
      return;
    }
    if (!isTreeNode(n)) return;
    const node = n;
    const namesAProperty =
      (parent?.type === 'MemberExpression' && parent.property === node) ||
      (parent?.type === 'Property' && parent.key === node);
    if (typeof node.start === 'number' && typeof node.end === 'number') {
      if (node.type === 'Literal' && typeof node.value === 'string' && !namesAProperty)
        spans.push([node.start, node.end]);
      if (node.type === 'TemplateElement') spans.push([node.start, node.end]);
    }
    for (const [k, v] of Object.entries(node))
      if (k !== 'type' && v !== null && typeof v === 'object') visit(v, typeof node.type === 'string' ? node : parent);
  };
  visit(parsed.program, null);
  let out = text;
  /* Each UTF-16 unit, not each character, becomes a space, so a character outside the basic plane keeps its length. */
  for (const [a, b] of spans) out = out.slice(0, a) + out.slice(a, b).replace(/[^\n]/g, ' ') + out.slice(b);
  return out;
}

const FILES = WALKED.flatMap((d) => sourceFiles(join(ROOT, d))).map((path) => {
  const file = relative(ROOT, path).split('\\').join('/');
  return { file, code: codeOf(withoutStrings(file, readFileSync(path, 'utf8'))) };
});

/** The indexer's balance query, by name. */
const BALANCE_QUERY = /\bqueryUnshieldedBalances\b/u;
/**
 * Any read of a property called `balance` that is not a call: dotted, optional, after `!`, by a quoted key or by destructuring.
 * Broad on purpose; what else it finds is listed below by file, each with its reason.
 */
const BALANCE_READ = /\??\.\s*balance\b(?!\s*\()|\[\s*['"]balance['"]\s*\]|\{[^{}]*\bbalance\b[^{}]*\}\s*=(?!=)/gu;
/** A test's stand-in provider, which must name every member of the type and refuses each one it is not handed. */
const REFUSES_THE_QUERY = 'src/testing/account-providers-a-test-hands.ts';
/** The one reader, by name: a call, a reference, or an import under another name. */
const READER_NAMED = /\bpublicHoldingsOf\b/u;
/** A vault's public balances, as the page holds them. */
const SERVED_LIST = /\bpublicBalances\b/u;

const where = (pattern: RegExp) =>
  FILES.filter((f) => pattern.test(f.code))
    .map((f) => f.file)
    .sort();
const count = (pattern: RegExp) =>
  Object.fromEntries(
    FILES.map((f) => [f.file, (f.code.match(pattern) ?? []).length] as const)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1))
  );

/** What the broad read above finds that is not a walk over a contract state's balance, each with why. */
const NOT_A_CONTRACT_BALANCE: Record<string, { count: number; why: string }> = {
  'apps/wallet/src/actions/private-deposit.ts': {
    count: 2,
    why: "the wallet's own balance doors that open its wallet, not a contract state"
  },
  'src/core/proof-system.ts': { count: 1, why: "a proof's witness, not a contract state" },
  'src/midnight/public-balance.ts': { count: 1, why: 'the one reader' },
  'src/midnight/vault-circuits.ts': { count: 1, why: 'a deploy is refused unless its starting balance is empty' }
};

describe('the census can see what it looks for', () => {
  it('matches each way in, as code would spell it', () => {
    /* RED WHEN a pattern is loosened into one that finds nothing, which would pass every file below vacuously. */
    expect(BALANCE_QUERY.test('await provider.queryUnshieldedBalances(vault)')).toBe(true);
    const reads = (code: string) => (code.match(BALANCE_READ) ?? []).length;
    /* Each is read the way the files below are read: strings blanked, then comments. */
    for (const spelled of [
      'if (state.balance instanceof Map) {}',
      'const n = state.balance.get(key)',
      'state.balance?.get(k)',
      'for (const [k] of (state as any).balance) void k;',
      'const rows = [...state!.balance]',
      'const { balance } = state;',
      'const { data, balance: b } = state;',
      "state['balance'].get(k)",
      "const { 'balance': b } = state;",
      'for (const e of getState().balance) {}',
      'Object.fromEntries((await ask(v)).balance)'
    ])
      expect(reads(codeOf(withoutStrings('x.ts', spelled))), spelled).toBe(1);
    /* And a vault client's own balance call is not a read of a state's balance. */
    expect(reads('before = await ledger.balance(vault, colour);')).toBe(0);
    expect(READER_NAMED.test('return publicHoldingsOf(state)')).toBe(true);
    expect(READER_NAMED.test('import { publicHoldingsOf as read } from x')).toBe(true);
    expect(codeOf('/* publicHoldingsOf(state) */\n// queryUnshieldedBalances()\nconst a = 1;')).not.toMatch(
      /publicHoldingsOf|queryUnshieldedBalances/u
    );
    /* A phrase key or a sentence is not a read; a read inside a template's value still is. */
    const kept = withoutStrings(
      'x.tsx',
      't(\'kit.balance.public\'); say("the .balance"); `${state.balance} and .balance`;'
    );
    expect(reads(kept)).toBe(1);
    expect(kept).toContain('state.balance');
    /* And a character outside the basic plane in a string moves nothing after it. */
    expect(withoutStrings('x.ts', "const a = '\u{1F600}'; state.balance.get(k);")).toContain('state.balance.get(k);');
    /* And it walked the tree: the reader and its two callers are among what it read. */
    expect(FILES.map((f) => f.file)).toEqual(
      expect.arrayContaining([
        'src/midnight/public-balance.ts',
        'src/midnight/vault-chain-reads.ts',
        'src/server/vault-creation-and-deposit-routes.ts',
        'apps/wallet/src/chain/dust.ts'
      ])
    );
  });
});

describe("a vault's public balance has one way in", () => {
  it("nothing asks the indexer's balance query", () => {
    /* RED WHEN any product file, service route or operator door asks the indexer's balance query again. */
    expect(where(BALANCE_QUERY)).toEqual([REFUSES_THE_QUERY]);
    /* RED WHEN the test's stand-in provider names the query for anything but its refusal. */
    const standIn = FILES.find((f) => f.file === REFUSES_THE_QUERY)?.code ?? '';
    expect(standIn.split(BALANCE_QUERY)).toHaveLength(2);
    expect(standIn).toMatch(/\bqueryUnshieldedBalances: async \(\) => refused\(/u);
  });

  it("nothing but the reader reads a contract state's balance", () => {
    /* RED WHEN a new read of a `balance` property appears in any file, or a listed file gains one. */
    expect(count(BALANCE_READ)).toEqual(
      Object.fromEntries(Object.entries(NOT_A_CONTRACT_BALANCE).map(([file, { count: n }]) => [file, n]))
    );
  });

  it("the reader is named by the vault client, by the service's vault view and by the device's read of a vault, and by nothing else", () => {
    /* RED WHEN a caller reads the balance off a state itself instead of asking the one reader. */
    expect(where(READER_NAMED).filter((f) => f !== 'src/midnight/public-balance.ts')).toEqual([
      'packages/web-shared/src/vault-on-chain-here.ts',
      'src/midnight/vault-chain-reads.ts',
      'src/server/vault-creation-and-deposit-routes.ts'
    ]);
  });

  it("on the page, the device's read of a vault writes the list, it crosses from the worker, and only the vault holdings reader reads it", () => {
    /* RED WHEN a screen reads the list itself and so skips the refusal of a list it cannot read. */
    expect(where(SERVED_LIST).filter((f) => f.startsWith('apps/web/') || f.startsWith('packages/web-shared/'))).toEqual(
      [
        'apps/web/src/screens/company-harness.test-support.ts',
        'packages/web-shared/src/a-device-over-a-recording-service.test-support.ts',
        'packages/web-shared/src/device-vault-holdings.ts',
        'packages/web-shared/src/money-on-chain.ts',
        'packages/web-shared/src/vault-on-chain-here.ts',
        'packages/web-shared/src/vault-worker-wire.ts'
      ]
    );
  });
});
